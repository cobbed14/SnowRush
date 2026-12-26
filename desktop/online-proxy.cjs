'use strict';

// HexRush v7.6 桌面在线模式：主进程内的 REST 反向代理 + WebSocket 中继。
//
// 设计目标：
// - 渲染进程仍只访问 http://127.0.0.1:<本地端口>，页面代码无需感知后端地址与证书；
// - /api/* 白名单请求经 HTTPS 转发到房主/服务器的 Java 后端，严格校验 TLS 证书；
// - 联机建房/加入响应中的 wsUrl 改写为 ws://127.0.0.1:<本地端口>/ws，由本地中继转发到后端 WSS；
// - 本地中继逐帧透传，不解析/不伪造协议，鉴权与校验仍由后端完成。

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const MAX_PROXY_BODY_BYTES = 64 * 1024;
const MAX_UPSTREAM_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_WS_PAYLOAD = 256 * 1024;
const MAX_RELAY_CONNECTIONS = 64;
const DEFAULT_GATEWAY_PORT = 9443;
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/i;
const TLS_CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED',
]);

function normalizeOnlineConfig(input = {}) {
  const serverUrl = String(input.serverUrl || '').trim().replace(/\/+$/, '');
  const gatewayInput = String(input.gatewayUrl || '').trim();
  const caFile = String(input.caFile || '').trim();
  if (!serverUrl) throw new Error('缺少服务器地址');
  let base;
  try {
    base = new URL(serverUrl);
  } catch (e) {
    throw new Error('服务器地址格式不正确，例如 https://192.168.1.10:8443');
  }
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('服务器地址只支持 http:// 或 https://');
  if (base.username || base.password) throw new Error('服务器地址不应包含账号密码');
  if (base.search || base.hash) throw new Error('服务器地址不应包含查询参数或 #');
  if (base.pathname && base.pathname !== '/') throw new Error('服务器地址请填写到端口为止，不要带路径');

  let gatewayUrl;
  if (gatewayInput) {
    let gw;
    try {
      gw = new URL(gatewayInput);
    } catch (e) {
      throw new Error('网关地址格式不正确，例如 wss://192.168.1.10:9443/ws');
    }
    if (!['ws:', 'wss:'].includes(gw.protocol)) throw new Error('网关地址只支持 ws:// 或 wss://');
    if (gw.username || gw.password) throw new Error('网关地址不应包含账号密码');
    gatewayUrl = gw.toString();
  } else {
    const scheme = base.protocol === 'https:' ? 'wss:' : 'ws:';
    gatewayUrl = `${scheme}//${base.hostname}:${DEFAULT_GATEWAY_PORT}/ws`;
  }
  const serverKey = crypto.createHash('sha256').update(serverUrl).digest('hex').slice(0, 12);
  return { serverUrl, gatewayUrl, caFile, serverKey, base };
}

function loadCaFile(caFile) {
  if (!caFile) return { ca: undefined, error: null };
  try {
    const pem = fs.readFileSync(caFile);
    if (!pem.length || !/-----BEGIN CERTIFICATE-----/.test(pem.toString('utf8'))) {
      return { ca: undefined, error: `CA 证书不是有效 PEM：${caFile}` };
    }
    return { ca: pem, error: null };
  } catch (e) {
    return { ca: undefined, error: `无法读取 CA 证书（${caFile}）：${e.code || e.message}` };
  }
}

/**
 * 信任根来源：普通在线模式读 caFile；局域网桌面玩家把发现阶段核对过指纹的根证书 PEM 直接传入。
 * 两种来源最终都作为 Node TLS 的 ca，仍保持 rejectUnauthorized:true。
 */
function loadCaSource(caFile, caPem) {
  const pem = typeof caPem === 'string' ? caPem.trim() : '';
  if (pem) {
    if (!/-----BEGIN CERTIFICATE-----/.test(pem)) return { ca: undefined, error: '局域网根证书 PEM 无效' };
    return { ca: Buffer.from(pem, 'utf8'), error: null };
  }
  return loadCaFile(caFile);
}

function isProxiedApiPath(pathname) {
  if (typeof pathname !== 'string') return false;
  return pathname === '/api/auth' || pathname.startsWith('/api/auth/')
    || pathname === '/api/leaderboard'
    || pathname === '/api/best'
    || pathname === '/api/me' || pathname.startsWith('/api/me/')
    || pathname === '/api/scores'
    || pathname === '/api/achievements'
    || pathname === '/api/shop' || pathname.startsWith('/api/shop/')
    || pathname === '/api/pair'
    || pathname === '/api/arena' || pathname.startsWith('/api/arena/');
}

function isLoopbackHost(host) {
  return typeof host === 'string' && LOOPBACK_HOST_RE.test(host);
}

function isLocalOrigin(origin, host) {
  if (!origin) return true;
  if (typeof origin !== 'string') return false;
  return origin === `http://${host}`;
}

function describeError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code === 'ETIMEDOUT' || /timeout/i.test(String(err && err.message || ''))) {
    return { status: 504, message: '联机服务器响应超时，请检查网络或稍后重试', code: code || 'ETIMEDOUT' };
  }
  if (TLS_CERT_CODES.has(code)) {
    return {
      status: 502,
      message: '联机服务器证书不受信任：请将房主后端的 snowrush-local-ca.crt 放到 %APPDATA%\\hexrush-desktop\\ 或填写正确的 CA 证书路径',
      code,
    };
  }
  if (code === 'ENOTFOUND') return { status: 503, message: '找不到联机服务器地址，请检查服务器地址或网络', code };
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ECONNRESET') {
    return { status: 503, message: '无法连接联机服务器，请确认房主已启动后端且与本机在同一网络', code };
  }
  if (code === 'RESPONSE_TOO_LARGE') return { status: 502, message: '联机服务器响应过大', code };
  return { status: 502, message: '联机服务器连接失败', code: code || 'EUPSTREAM' };
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-HexRush-Proxy': 'online',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_PROXY_BODY_BYTES) {
        reject(Object.assign(new Error('请求体过大'), { httpStatus: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', (e) => reject(e));
  });
}

function writeHttpError(socket, status, message) {
  const reasons = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 502: 'Bad Gateway', 503: 'Service Unavailable' };
  const body = Buffer.from(JSON.stringify({ message, error: message }), 'utf8');
  const head = `HTTP/1.1 ${status} ${reasons[status] || 'Error'}\r\n`
    + 'Content-Type: application/json; charset=utf-8\r\n'
    + `Content-Length: ${body.length}\r\n`
    + 'Cache-Control: no-store\r\n'
    + 'Connection: close\r\n\r\n';
  try {
    if (socket.writable) socket.end(Buffer.concat([Buffer.from(head, 'utf8'), body]));
    else socket.destroy();
  } catch (e) { /* socket already gone */ }
}

function safeCloseCode(code) {
  if (code === 1000 || (code >= 3000 && code <= 4999)) return code;
  return 1000;
}

function safeReason(reason) {
  if (!reason) return '';
  const text = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason);
  return text.slice(0, 100);
}

/**
 * 创建在线代理。校验失败（地址非法）时同步抛错；CA 读取失败不抛错，而是在代理请求/探测时返回 503/错误信息。
 */
function createOnlineProxy(options = {}) {
  const config = normalizeOnlineConfig(options);
  const appVersion = String(options.appVersion || '0.2.0');
  const caState = loadCaSource(config.caFile, options.caPem);
  const requestTimeoutMs = Number(options.requestTimeoutMs) > 0 ? Number(options.requestTimeoutMs) : 10000;
  const probeTimeoutMs = Number(options.probeTimeoutMs) > 0 ? Number(options.probeTimeoutMs) : 5000;
  const logger = options.logger || console;
  const hostname = config.base.hostname.replace(/^\[|\]$/g, '');
  const port = config.base.port ? Number(config.base.port) : (config.base.protocol === 'https:' ? 443 : 80);
  const isHttps = config.base.protocol === 'https:';

  const httpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 16,
    ca: caState.ca,
    rejectUnauthorized: true,
  });
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD,
    perMessageDeflate: false,
    clientTracking: false,
  });
  const activeUpstreams = new Set();
  const activeClients = new Set();

  function requestUpstream({ method, path, headers = {}, body = null, timeoutMs = requestTimeoutMs }) {
    return new Promise((resolve, reject) => {
      const target = new URL(path, config.serverUrl);
      const transport = isHttps ? https : http;
      let done = false;
      let timer = null;
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        fn(value);
      };
      const req = transport.request({
        protocol: config.base.protocol,
        hostname,
        port,
        method,
        path: target.pathname + target.search,
        headers: { Host: config.base.host, ...headers },
        agent: isHttps ? httpsAgent : httpAgent,
        // RFC 6066 不允许在 SNI 里放 IP 字面量；证书仍会通过 ca + IP SAN 校验主机身份。
        servername: isHttps && !net.isIP(hostname) ? hostname : undefined,
      }, (upstreamRes) => {
        const chunks = [];
        let size = 0;
        upstreamRes.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_UPSTREAM_RESPONSE_BYTES) {
            upstreamRes.destroy(Object.assign(new Error('响应过大'), { code: 'RESPONSE_TOO_LARGE' }));
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', () => finish(resolve, {
          status: upstreamRes.statusCode || 502,
          headers: upstreamRes.headers,
          body: Buffer.concat(chunks),
        }));
        upstreamRes.on('error', (err) => finish(reject, err));
      });
      // 总超时（含 TCP 连接阶段）：req.setTimeout 只在 socket 建立后的空闲时触发，
      // 服务器地址不可达时连接挂起要等操作系统 TCP 超时（实测约 21 秒/次），会让首屏长时间空白。
      timer = setTimeout(() => {
        const timeoutError = Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' });
        req.destroy(timeoutError);
        finish(reject, timeoutError);
      }, timeoutMs);
      req.on('error', (err) => finish(reject, err));
      if (body && body.length) req.write(body);
      req.end();
    });
  }

  async function proxyApi(req, res, url, pathname) {
    const method = String(req.method || 'GET').toUpperCase();
    const host = req.headers.host;
    if (!isLoopbackHost(host)) return sendJson(res, 403, { message: '仅允许本机页面访问联机代理' });
    if (!isLocalOrigin(req.headers.origin, host)) return sendJson(res, 403, { message: '不允许的请求来源' });
    if (caState.error) return sendJson(res, 503, { message: caState.error, error: 'CA_FILE' });
    if (!isProxiedApiPath(pathname)) {
      return sendJson(res, 404, { message: `接口不存在: ${method} ${pathname}`, error: `接口不存在: ${method} ${pathname}` });
    }
    let body = null;
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = await readBody(req);
      } catch (e) {
        if (!res.headersSent) sendJson(res, e.httpStatus || 400, { message: e.httpStatus === 413 ? '请求体过大' : '读取请求体失败' });
        return;
      }
    }
    const headers = {
      Accept: req.headers.accept || '*/*',
      'User-Agent': `HexRush-Desktop/${appVersion}`,
    };
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    if (body && body.length) headers['Content-Length'] = String(body.length);

    let upstream;
    try {
      upstream = await requestUpstream({ method, path: pathname + (url.search || ''), headers, body });
    } catch (e) {
      const info = describeError(e);
      logger.warn(`[hexrush-online] 代理失败 ${method} ${pathname}: ${info.code}`);
      if (!res.headersSent) sendJson(res, info.status, { message: info.message, error: info.code });
      return;
    }

    let payload = upstream.body;
    const contentType = String(upstream.headers['content-type'] || 'application/json; charset=utf-8');
    const isArenaJoin = method === 'POST' && (pathname === '/api/arena/rooms' || /^\/api\/arena\/rooms\/[^/]+\/join$/.test(pathname));
    if (isArenaJoin && upstream.status === 200 && /json/i.test(contentType)) {
      try {
        const data = JSON.parse(payload.toString('utf8'));
        if (data && typeof data === 'object' && typeof data.wsUrl === 'string') {
          data.wsUrl = `ws://${host}/ws`;
          payload = Buffer.from(JSON.stringify(data), 'utf8');
        }
      } catch (e) { /* 非 JSON 原样返回 */ }
    }
    const outHeaders = {
      'Content-Type': contentType,
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-HexRush-Proxy': 'online',
    };
    if (upstream.headers['www-authenticate']) outHeaders['WWW-Authenticate'] = upstream.headers['www-authenticate'];
    if (!res.headersSent) {
      res.writeHead(upstream.status, outHeaders);
      res.end(payload);
    }
  }

  async function probe() {
    if (caState.error) return { ok: false, message: caState.error, detail: 'CA_FILE' };
    try {
      const res = await requestUpstream({
        method: 'GET',
        path: '/api/leaderboard?mode=sprint',
        headers: { Accept: 'application/json' },
        timeoutMs: probeTimeoutMs,
      });
      if (res.status !== 200) {
        return { ok: false, message: `联机服务器返回 HTTP ${res.status}，请确认该地址是 HexRush 后端`, detail: `HTTP_${res.status}` };
      }
      try {
        const parsed = JSON.parse(res.body.toString('utf8'));
        if (!Array.isArray(parsed)) return { ok: false, message: '联机服务器响应不是 HexRush 排行榜数据', detail: 'BAD_PAYLOAD' };
      } catch (e) {
        return { ok: false, message: '联机服务器响应不是有效 JSON', detail: 'BAD_PAYLOAD' };
      }
      return { ok: true, message: `连接成功：${config.serverUrl}`, detail: 'OK' };
    } catch (e) {
      const info = describeError(e);
      return { ok: false, message: info.message, detail: info.code };
    }
  }

  function handleUpgrade(req, socket, head) {
    let parsed;
    try {
      parsed = new URL(req.url, 'http://127.0.0.1');
    } catch (e) {
      writeHttpError(socket, 400, 'Bad Request');
      return;
    }
    if (parsed.pathname !== '/ws') {
      writeHttpError(socket, 404, 'Not Found');
      return;
    }
    const host = req.headers.host;
    if (!isLoopbackHost(host)) {
      writeHttpError(socket, 403, '仅允许本机页面使用联机中继');
      return;
    }
    if (!isLocalOrigin(req.headers.origin, host)) {
      writeHttpError(socket, 403, '不允许的请求来源');
      return;
    }
    if (caState.error) {
      writeHttpError(socket, 503, caState.error);
      return;
    }
    if (activeClients.size >= MAX_RELAY_CONNECTIONS) {
      writeHttpError(socket, 503, '联机中继连接数已达上限');
      return;
    }

    let upstreamUrl;
    try {
      const gw = new URL(config.gatewayUrl);
      gw.search = parsed.search;
      upstreamUrl = gw.toString();
    } catch (e) {
      writeHttpError(socket, 502, '网关地址无效');
      return;
    }

    let upstream;
    try {
      upstream = new WebSocket(upstreamUrl, {
        ca: caState.ca,
        rejectUnauthorized: true,
        handshakeTimeout: 5000,
        maxPayload: MAX_WS_PAYLOAD,
        perMessageDeflate: false,
        followRedirects: false,
        headers: { 'User-Agent': `HexRush-Desktop/${appVersion}` },
      });
    } catch (e) {
      writeHttpError(socket, 502, describeError(e).message);
      return;
    }

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      const info = describeError(err);
      logger.warn(`[hexrush-online] 网关中继失败: ${info.code}`);
      try { upstream.terminate(); } catch (e) { /* noop */ }
      writeHttpError(socket, info.status, info.message);
    };
    upstream.once('error', (err) => {
      if (!settled) return fail(err);
      // 已建立后的错误由 bridge 的 error 处理
    });
    upstream.once('unexpected-response', (req2, res) => {
      try { res.resume(); } catch (e) { /* noop */ }
      if (!settled) fail(Object.assign(new Error(`网关握手被拒绝 HTTP ${res.statusCode}`), { code: 'EUPSTREAM' }));
    });
    upstream.once('open', () => {
      if (settled) { try { upstream.close(); } catch (e) { /* noop */ } return; }
      settled = true;
      if (socket.destroyed) { try { upstream.close(); } catch (e) { /* noop */ } return; }
      activeUpstreams.add(upstream);
      wss.handleUpgrade(req, socket, head, (client) => bridge(client, upstream));
    });
  }

  function bridge(client, upstream) {
    activeClients.add(client);
    let closed = false;
    const cleanup = () => {
      activeClients.delete(client);
      activeUpstreams.delete(upstream);
    };
    const closePeer = (ws, code, reason) => {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(safeCloseCode(code), safeReason(reason));
        }
      } catch (e) { /* noop */ }
    };
    client.on('message', (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    });
    upstream.on('message', (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
    });
    client.on('close', (code, reason) => {
      if (closed) return;
      closed = true;
      cleanup();
      closePeer(upstream, code, reason);
    });
    upstream.on('close', (code, reason) => {
      if (closed) return;
      closed = true;
      cleanup();
      closePeer(client, code, reason);
    });
    client.on('error', () => {
      if (closed) return;
      closed = true;
      cleanup();
      try { upstream.terminate(); } catch (e) { /* noop */ }
    });
    upstream.on('error', () => {
      if (closed) return;
      closed = true;
      cleanup();
      try { client.close(1011, 'upstream error'); } catch (e) { /* noop */ }
    });
  }

  return {
    serverUrl: config.serverUrl,
    gatewayUrl: config.gatewayUrl,
    serverKey: config.serverKey,
    caError: caState.error,
    proxyApi,
    probe,
    handleUpgrade,
    close() {
      for (const ws of activeClients) { try { ws.terminate(); } catch (e) { /* noop */ } }
      for (const ws of activeUpstreams) { try { ws.terminate(); } catch (e) { /* noop */ } }
      activeClients.clear();
      activeUpstreams.clear();
      try { wss.close(); } catch (e) { /* noop */ }
      try { httpsAgent.destroy(); } catch (e) { /* noop */ }
      try { httpAgent.destroy(); } catch (e) { /* noop */ }
    },
  };
}

module.exports = {
  createOnlineProxy,
  normalizeOnlineConfig,
  loadCaFile,
  isProxiedApiPath,
  MAX_PROXY_BODY_BYTES,
  MAX_WS_PAYLOAD,
};

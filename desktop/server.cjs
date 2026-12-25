'use strict';

// HexRush 独立离线版 · 本地静态资源 + 单机 REST 服务。
// 只监听 127.0.0.1 随机端口：既让浏览器同源策略、ES Module、fetch('./hexgl/data/arena-track.json')
// 与 iframe 全部按线上方式工作，又不需要用户安装 Java 或连接外网。
// 路由契约与后端 GameController / AchievementController / AuthController 对齐。
// v8.4：startGameServer 可接收 pairing 服务（pairing.cjs）；此时 /api/pair 签发真实配对码，
// 并在同一个本机 HTTP 服务上挂 /ws?role=player（只监听 127.0.0.1，不向局域网暴露 API）。
// 未传入 pairing 时保持旧行为：/api/pair 返回 501。
// v7.6：startGameServer 可接收 online 代理（online-proxy.cjs）；在线模式下 /api/* 白名单与 /ws
// 转发到 Java 后端（本机 HTTP 服务仍只监听 127.0.0.1），离线单机路径保持不变。

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { StoreError } = require('./offline-store.cjs');
const { isProxiedApiPath } = require('./online-proxy.cjs');

const MAX_BODY_BYTES = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.crt': 'application/x-x509-ca-cert',
};

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new StoreError(413, '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (e) => reject(e));
  });
}

function bearerToken(req) {
  const raw = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : '';
}

function createApiHandler(store, { appVersion, pairing = null }) {
  return async function handleApi(req, res, url, pathname) {
    const method = (req.method || 'GET').toUpperCase();
    let body = {};
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const raw = await readBody(req);
      if (raw && raw.trim()) {
        try {
          body = JSON.parse(raw);
        } catch (e) {
          throw new StoreError(400, '请求体不是合法 JSON');
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new StoreError(400, '请求体必须是 JSON 对象');
      }
    }
    const needUser = () => store.authenticate(bearerToken(req));

    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, mode: 'offline', version: appVersion, stats: store.stats() });
    }
    if (method === 'POST' && pathname === '/api/auth/register') {
      return sendJson(res, 200, store.register(body.username, body.password, body.nickname));
    }
    if (method === 'POST' && pathname === '/api/auth/login') {
      return sendJson(res, 200, store.login(body.username, body.password));
    }
    if (method === 'GET' && pathname === '/api/me') {
      const user = needUser();
      return sendJson(res, 200, { id: user.id, username: user.username, nickname: user.nickname, points: user.points });
    }
    if (method === 'GET' && pathname === '/api/leaderboard') {
      return sendJson(res, 200, store.leaderboard(
        url.searchParams.get('track'), url.searchParams.get('mode'), url.searchParams.get('limit')));
    }
    if (method === 'GET' && pathname === '/api/best') {
      const user = needUser();
      return sendJson(res, 200, store.best(user.id, url.searchParams.get('track'), url.searchParams.get('mode')));
    }
    if (method === 'GET' && pathname === '/api/me/records') {
      const user = needUser();
      const rows = store.myRecords(user.id, url.searchParams.get('track'), url.searchParams.get('mode'),
        url.searchParams.get('limit'));
      return sendJson(res, 200, rows);
    }
    if (method === 'POST' && pathname === '/api/scores') {
      const user = needUser();
      return sendJson(res, 200, store.submitScore(user.id, body));
    }
    if (method === 'GET' && pathname === '/api/achievements') {
      const user = needUser();
      return sendJson(res, 200, store.progress(user.id));
    }
    if (method === 'GET' && pathname === '/api/shop') {
      const user = needUser();
      return sendJson(res, 200, store.progress(user.id));
    }
    if (method === 'POST' && pathname === '/api/shop/unlock') {
      const user = needUser();
      const result = store.unlockSkin(user.id, body.skinId);
      return sendJson(res, 200, result);
    }
    if (method === 'POST' && pathname === '/api/pair') {
      const user = needUser();
      if (!pairing || typeof pairing.issuePair !== 'function') {
        throw new StoreError(501, '独立离线版仅支持单机竞速，不支持手机体感配对');
      }
      try {
        return sendJson(res, 200, await pairing.issuePair(user));
      } catch (e) {
        throw new StoreError(Number(e && e.status) || 503, (e && e.message) || '手机手柄服务暂不可用');
      }
    }
    if (pathname === '/api/pair') {
      throw new StoreError(405, '请使用 POST /api/pair');
    }
    throw new StoreError(404, `接口不存在: ${method} ${pathname}`);
  };
}

function contentTypeOf(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function serveStatic(req, res, gameDir, pathname) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed');

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (e) {
    return sendText(res, 400, 'Bad Request');
  }
  if (decoded.includes('\0')) return sendText(res, 400, 'Bad Request');
  // posix 规范化后再拼到 gameDir，阻断 ../ 与多余分隔符；最终仍以 resolve 结果做前缀校验。
  let rel = path.posix.normalize(decoded).replace(/^\/+/, '');
  if (rel === '.' || rel === '') rel = 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const root = path.resolve(gameDir);
  const filePath = path.resolve(root, rel);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return sendText(res, 403, 'Forbidden');

  let stat;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      const indexPath = path.join(filePath, 'index.html');
      stat = fs.statSync(indexPath);
      return streamFile(req, res, indexPath, stat, '/index.html');
    }
  } catch (e) {
    return sendText(res, 404, 'Not Found');
  }
  return streamFile(req, res, filePath, stat, '/' + rel);
}

function streamFile(req, res, filePath, stat, servedPath) {
  const type = contentTypeOf(filePath);
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': servedPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range && stat.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
        start = Math.max(0, stat.size - Number(m[2]));
      } else {
        start = Number(m[1]);
        if (m[2] !== '') end = Math.min(stat.size - 1, Number(m[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
  }
  headers['Content-Length'] = stat.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if ((req.method || 'GET').toUpperCase() === 'HEAD' || stat.size === 0) return res.end();
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/**
 * 启动本地服务。返回 Promise<{ url, port, host, close }>。
 * 离线模式（online 为空）：静态资源 + offline-store 单机 API；v8.4 起可注入 pairing 服务
 * （/api/pair 真实配对码 + 本机 /ws?role=player 玩家通道），未注入时 /api/pair 返回 501。
 * 在线模式（传入 online 代理）：/api/* 经代理转发到 Java 后端，/ws 升级走本地中继（不再挂 pairing 本机通道）。
 * @param {{ gameDir: string, store: object, host?: string, port?: number, appVersion?: string, pairing?: object|null, online?: object|null, runtime?: object }} options
 */
function startGameServer({ gameDir, store, host = '127.0.0.1', port = 0, appVersion = '0.1.0', pairing = null, online = null, runtime = {} }) {
  if (!gameDir || !fs.existsSync(path.join(gameDir, 'index.html'))) {
    return Promise.reject(new Error(`游戏静态目录无效（缺少 index.html）：${gameDir}`));
  }
  const handleApi = createApiHandler(store, { appVersion, pairing });
  const mode = online ? 'online' : 'offline';
  const runtimePayload = (req) => {
    const hostHeader = req.headers.host || `${host}:${actualPort}`;
    if (online) {
      return {
        mode: 'online',
        serverUrl: online.serverUrl,
        gatewayUrl: online.gatewayUrl,
        serverKey: online.serverKey,
        wsBase: `ws://${hostHeader}`,
        appVersion,
        onlineError: online.caError || null,
      };
    }
    return {
      mode: 'offline',
      serverUrl: null,
      gatewayUrl: null,
      serverKey: null,
      wsBase: null,
      appVersion,
      onlineError: runtime.onlineError || null,
    };
  };
  let actualPort = port;
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch (e) {
      return sendText(res, 400, 'Bad Request');
    }
    const pathname = url.pathname;
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const method = (req.method || 'GET').toUpperCase();
      if (method === 'GET' && pathname === '/api/desktop/runtime') {
        return sendJson(res, 200, runtimePayload(req));
      }
      if (online && method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          mode: 'online',
          version: appVersion,
          server: { url: online.serverUrl, gatewayUrl: online.gatewayUrl, caError: online.caError || null },
        });
      }
      if (online) {
        if (!isProxiedApiPath(pathname)) {
          const message = `接口不存在: ${method} ${pathname}`;
          return sendJson(res, 404, { message, error: message });
        }
        Promise.resolve()
          .then(() => online.proxyApi(req, res, url, pathname))
          .catch((err) => {
            if (res.headersSent) return res.destroy();
            console.error('[hexrush-online] API 内部错误:', err.message || err);
            return sendJson(res, 500, { message: '联机代理内部错误', error: '联机代理内部错误' });
          });
        return;
      }
      Promise.resolve()
        .then(() => handleApi(req, res, url, pathname))
        .catch((err) => {
          if (res.headersSent) return res.destroy();
          if (err instanceof StoreError) return sendJson(res, err.status, { message: err.message, error: err.message });
          console.error('[hexrush-offline] API 内部错误:', err);
          return sendJson(res, 500, { message: '本地服务内部错误', error: '本地服务内部错误' });
        });
      return;
    }
    try {
      serveStatic(req, res, gameDir, pathname);
    } catch (err) {
      console.error('[hexrush-offline] 静态资源错误:', err);
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
      else res.destroy();
    }
  });

  if (online) {
    server.on('upgrade', (req, socket, head) => {
      try {
        online.handleUpgrade(req, socket, head);
      } catch (err) {
        console.error('[hexrush-online] WebSocket 升级错误:', err.message || err);
        socket.destroy();
      }
    });
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      let detachGateway = null;
      // 在线模式的本机 /ws 由 online-proxy 中继到后端，离线单机才挂 pairing 的玩家通道。
      if (!online && pairing && typeof pairing.attachPlayerGateway === 'function') {
        detachGateway = pairing.attachPlayerGateway(server);
      }
      server.removeListener('error', reject);
      const addr = server.address();
      actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        mode,
        online,
        close: () => new Promise((done) => {
          if (typeof detachGateway === 'function') detachGateway();
          if (online) {
            try { online.close(); } catch (e) { /* noop */ }
          }
          server.close(() => done());
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        }),
      });
    });
  });
}

module.exports = { startGameServer, MIME, MAX_BODY_BYTES };

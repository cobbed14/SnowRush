'use strict';

// HexRush 桌面版 · 内置局域网主机
//
// 把随安装包分发的 Java 后端（snowrush-backend）和精简 JRE 作为本机子进程拉起，
// 让每一份 HexRush 安装包都能在几秒内变成“房主”：
//   - 证书：复用 pair-certs 的本地根证书体系，按当前局域网 IP 生成服务器证书，
//     并导出成 PKCS#12 供 Spring Boot (Tomcat) 与 Netty WSS 网关共用；
//   - 端口：默认 18443(HTTPS REST) / 19443(WSS) / 18088(手机首次引导)，
//     被占用时三端口一起顺延，实际端口随探测结果返回；
//   - 数据：H2 文件库与 JWT 密钥落在 userData/lan-server，房主重开 App 后账号与成绩仍在；
//   - 生命周期：返回 { stop } 供主进程在退出/切换模式时回收子进程。

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { ensureCertificates, createPkcs12 } = require('./pair-certs.cjs');

const DEFAULT_LAN_REST_PORT = 18443;
const DEFAULT_LAN_GATEWAY_PORT = 19443;
const DEFAULT_LAN_SETUP_PORT = 18088;
const LAN_APP_PORT_SCAN = 20;
const READY_TIMEOUT_MS = 45000;
const BACKEND_JAR_PREFIX = 'snowrush-backend-';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isPortFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen({ port, host, exclusive: true }, () => {
      probe.close(() => resolve(true));
    });
  });
}

/** 找到同时空闲的 REST / WSS / 手机引导端口；用于 18443/19443/18088 被其它程序占用时自动顺延。 */
async function chooseLanPorts({ rest = DEFAULT_LAN_REST_PORT, gateway = DEFAULT_LAN_GATEWAY_PORT, setup = DEFAULT_LAN_SETUP_PORT, scan = LAN_APP_PORT_SCAN } = {}) {
  for (let offset = 0; offset <= scan; offset += 1) {
    const candidate = { rest: rest + offset, gateway: gateway + offset, setup: setup + offset };
    if (candidate.setup > 65535 || candidate.gateway > 65535) break;
    if (!(await isPortFree(candidate.rest))) continue;
    if (!(await isPortFree(candidate.gateway))) continue;
    if (!(await isPortFree(candidate.setup))) continue;
    return candidate;
  }
  throw new Error('未找到可用的局域网端口（18443 / 19443 / 18088 起均被占用）');
}

function runtimeArtifacts(runtimeDir) {
  const java = process.platform === 'win32'
    ? path.join(runtimeDir, 'jre', 'bin', 'java.exe')
    : path.join(runtimeDir, 'jre', 'bin', 'java');
  let jar = '';
  try {
    const candidates = fs.readdirSync(runtimeDir)
      .filter((name) => name.startsWith(BACKEND_JAR_PREFIX) && name.endsWith('.jar'))
      .sort()
      .reverse();
    if (candidates.length) jar = path.join(runtimeDir, candidates[0]);
  } catch (e) { /* 下面统一报错 */ }
  if (!fs.existsSync(java)) throw new Error(`内置 Java 运行时缺失：${java}`);
  if (!jar || !fs.existsSync(jar)) throw new Error(`内置联机后端缺失：${runtimeDir}`);
  return { java, jar };
}

function readOrCreateSecret(file) {
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (e) { /* 首次启动 */ }
  const secret = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(file, secret, { encoding: 'utf8', mode: 0o600 });
  return secret;
}

function sanitizeIps(raw) {
  const out = [];
  for (const value of Array.isArray(raw) ? raw : []) {
    const ip = String(value || '').trim();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255) && !out.includes(ip)) out.push(ip);
  }
  return out;
}

/** 本机所有非回环 IPv4（含 Wi-Fi/以太网/虚拟网卡）；用于保证服务器证书覆盖玩家实际连入的来源地址。 */
function interfaceIpv4s(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const entries of Object.values(interfaces || {})) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const ip = String(entry.address || '');
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !out.includes(ip)) out.push(ip);
    }
  }
  return out;
}

/**
 * 启动内嵌局域网后端。
 *
 * @param {{
 *   runtimeDir: string, dataDir: string, lanIps?: string[], hostName?: string, version?: string,
 *   restPort?: number, gatewayPort?: number, setupPort?: number, portScan?: number,
 *   readyTimeoutMs?: number, logger?: Pick<Console,'log'|'warn'|'error'>,
 *   onExit?: (info: { code: number|null, signal: string|null }) => void
 * }} options
 */
async function startLanHost(options = {}) {
  const { runtimeDir, dataDir } = options;
  if (!runtimeDir || !dataDir) throw new Error('startLanHost 需要 runtimeDir 与 dataDir');
  const logger = options.logger || console;
  const { java, jar } = runtimeArtifacts(runtimeDir);
  const version = String(options.version || '0.4.0');
  const hostName = String(options.hostName || os.hostname() || 'HexRush Host').slice(0, 40);
  // 首选地址（Wi-Fi/以太网评分）来自调用方，证书 SAN 同时覆盖其它网卡地址，避免多网卡时 TLS 主机名不匹配。
  const preferredIps = sanitizeIps(options.lanIps);
  const allIps = interfaceIpv4s();
  const lanIps = [...new Set([...preferredIps, ...allIps])].filter((ip) => ip !== '127.0.0.1');
  const primaryLanIp = lanIps.find((ip) => !ip.startsWith('127.')) || '127.0.0.1';
  const advertiseIps = [...new Set([primaryLanIp, ...lanIps])].filter((ip) => ip !== '127.0.0.1');
  const publicHost = String(options.publicHost || primaryLanIp);

  fs.mkdirSync(dataDir, { recursive: true });
  const certDir = path.join(dataDir, 'certs');
  const publicDir = path.join(certDir, 'public');
  const dbDir = path.join(dataDir, 'db');
  fs.mkdirSync(publicDir, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });

  // 1) 证书：根证书长期保留（手机安装一次即可）；换 Wi-Fi / IP 变化时只重签服务器证书。
  const certs = ensureCertificates({
    dir: certDir,
    lanIps: lanIps.filter((ip) => ip !== '127.0.0.1'),
    hostname: hostName,
  });
  const publicCaFile = path.join(publicDir, 'snowrush-local-ca.crt');
  fs.writeFileSync(publicCaFile, certs.caCertPem, 'utf8');
  // 公开根证书也放到手机引导页会下载的固定文件名，供外部核对。
  try { fs.copyFileSync(certs.caCertFile, path.join(publicDir, 'local-ca.crt')); } catch (e) { /* 同目录已有源文件时无需复制 */ }
  const caFingerprint = crypto.createHash('sha256').update(new crypto.X509Certificate(certs.caCertPem).raw).digest('hex');

  // 2) PKCS#12：Tomcat 与 Netty 共用的服务器身份（含服务器证书 + 根证书链）。
  const password = crypto.randomBytes(24).toString('base64url');
  const p12File = path.join(certDir, 'lan-host.p12');
  const p12Bytes = createPkcs12({
    serverCertPem: certs.serverCertPem,
    serverKeyPem: certs.serverKeyPem,
    caCertPem: certs.caCertPem,
    password,
    friendlyName: 'snowrush',
  });
  fs.writeFileSync(p12File, p12Bytes, { mode: 0o600 });
  const p12Url = pathToFileURL(p12File).href;
  const publicDirUrl = pathToFileURL(publicDir + path.sep).href;

  // 3) 端口、持久化密钥与可执行文件。
  const ports = await chooseLanPorts({
    rest: options.restPort || DEFAULT_LAN_REST_PORT,
    gateway: options.gatewayPort || DEFAULT_LAN_GATEWAY_PORT,
    setup: options.setupPort || DEFAULT_LAN_SETUP_PORT,
    scan: Number.isInteger(options.portScan) ? options.portScan : LAN_APP_PORT_SCAN,
  });
  const jwtSecret = readOrCreateSecret(path.join(dataDir, 'jwt.secret'));
  const dbPath = path.join(dbDir, 'snowrush').replace(/\\/g, '/');
  const logFile = path.join(dataDir, 'lan-host.log');
  try { if (fs.existsSync(logFile) && fs.statSync(logFile).size > 8 * 1024 * 1024) fs.rmSync(logFile, { force: true }); } catch (e) { /* 日志清理失败不阻塞 */ }
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });
  const tail = [];
  function remember(chunk) {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      tail.push(line);
      if (tail.length > 24) tail.shift();
    }
  }

  const env = {
    ...process.env,
    SERVER_PORT: String(ports.rest),
    SSL_ENABLED: 'true',
    SSL_KEYSTORE_PASSWORD: password,
    GATEWAY_PORT: String(ports.gateway),
    GATEWAY_SSL_ENABLED: 'true',
    GATEWAY_KEYSTORE: p12File,
    GATEWAY_SSL_PASSWORD: password,
    GATEWAY_PUBLIC_HOST: publicHost,
    JWT_SECRET: jwtSecret,
    LAN_SETUP_PORT: String(ports.setup),
    LAN_HTTP_PORT: '0',
    LAN_WS_PORT: '0',
    DB_URL: `jdbc:h2:file:${dbPath};MODE=MySQL;DB_CLOSE_DELAY=-1`,
    DB_USER: 'sa',
    DB_PASSWORD: '',
    DB_DRIVER: 'org.h2.Driver',
  };
  const args = [
    '-Xms64m', `-Xmx${Math.max(128, Number(options.heapMb) || 384)}m`,
    '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8',
    '-jar', jar,
    '--spring.profiles.active=h2',
    `--server.port=${ports.rest}`,
    `--server.ssl.key-store=${p12Url}`,
    '--server.ssl.key-store-type=PKCS12',
    '--server.ssl.key-alias=snowrush',
    `--snowrush.gateway.port=${ports.gateway}`,
    '--spring.web.resources.static-locations=' + publicDirUrl + ',classpath:/static/',
    '--spring.main.banner-mode=off',
  ];

  const child = spawn(java, args, { cwd: dataDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  let exitInfo = null;
  let stopping = false;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      if (!stopping) {
        try { logger.error(`[hexrush-lan-host] 内置后端提前退出 code=${code} signal=${signal}`); } catch (e) { /* noop */ }
        if (typeof options.onExit === 'function') { try { options.onExit(exitInfo); } catch (e) { /* noop */ } }
      }
      resolve(exitInfo);
    });
  });
  const onData = (chunk) => { logStream.write(chunk); remember(chunk); };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  let spawnError = null;
  child.once('error', (err) => { spawnError = err; });

  const hostId = crypto.randomUUID();
  const info = {
    hostId,
    name: hostName,
    appVersion: version,
    restPort: ports.rest,
    gatewayPort: ports.gateway,
    setupPort: ports.setup,
    lanIps: advertiseIps.length ? advertiseIps : ['127.0.0.1'],
    publicHost,
    caFingerprint,
    caCertFile: certs.caCertFile,
    publicCaFile,
    url: `https://127.0.0.1:${ports.rest}`,
    gatewayUrl: `wss://127.0.0.1:${ports.gateway}/ws`,
    lanUrl: `https://${publicHost}:${ports.rest}`,
    pid: child.pid,
    dataDir,
    logFile,
  };

  let stopPromise = null;
  async function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      stopping = true;
      if (!exited) {
        try { child.kill(); } catch (e) { /* noop */ }
        await Promise.race([exitPromise, sleep(4000)]);
        if (!exited && child.pid) {
          try {
            if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            else child.kill('SIGKILL');
          } catch (e) { /* noop */ }
          await Promise.race([exitPromise, sleep(1500)]);
        }
      }
      await new Promise((resolve) => { try { logStream.end(resolve); } catch (e) { resolve(); } });
    })();
    return stopPromise;
  }

  // 4) 轮询健康接口直到 Spring Boot + Netty 网关就绪（失败时带上后端日志尾部便于定位）。
  async function probeOnce(timeoutMs = 900) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      let req;
      try {
        req = https.get({
          host: '127.0.0.1', port: ports.rest, path: '/api/leaderboard?mode=sprint',
          ca: certs.caCertPem, rejectUnauthorized: true, timeout: timeoutMs,
          headers: { Accept: 'application/json', Host: `127.0.0.1:${ports.rest}` },
        }, (res) => {
          const chunks = [];
          res.on('data', (c) => { if (chunks.length < 64) chunks.push(c); });
          res.on('end', () => {
            if (res.statusCode !== 200) return finish(false);
            try { finish(Array.isArray(JSON.parse(Buffer.concat(chunks).toString('utf8')))); } catch (e) { finish(false); }
          });
          res.on('error', () => finish(false));
        });
      } catch (e) { return finish(false); }
      req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (e) { /* noop */ } finish(false); });
      req.on('error', () => finish(false));
    });
  }

  const deadline = Date.now() + (Number(options.readyTimeoutMs) > 0 ? Number(options.readyTimeoutMs) : READY_TIMEOUT_MS);
  let ready = false;
  while (Date.now() < deadline) {
    if (spawnError) break;
    if (exited) break;
    if (await probeOnce()) { ready = true; break; }
    await sleep(220);
  }
  if (!ready) {
    await stop();
    let logTail = tail.slice(-12).join('\n');
    try { logTail = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-12).join('\n'); } catch (e) { /* 使用内存尾部 */ }
    const reason = spawnError ? `无法启动内置 Java：${spawnError.message}` : (exited ? `内置后端已退出（code=${exitInfo && exitInfo.code}）` : '内置联机后端启动超时');
    const err = new Error(`${reason}${logTail ? `\n${logTail}` : ''}`);
    err.code = 'LAN_HOST_START_FAILED';
    err.logFile = logFile;
    throw err;
  }

  try { logger.log(`[hexrush-lan-host] ready ${info.lanUrl} ws=:${info.gatewayPort} setup=:${info.setupPort} pid=${child.pid}`); } catch (e) { /* noop */ }
  return { ...info, child, probeOnce, stop, get exited() { return exited; } };
}

module.exports = {
  startLanHost,
  chooseLanPorts,
  runtimeArtifacts,
  interfaceIpv4s,
  DEFAULT_LAN_REST_PORT,
  DEFAULT_LAN_GATEWAY_PORT,
  DEFAULT_LAN_SETUP_PORT,
  LAN_APP_PORT_SCAN,
};

'use strict';

// HexRush 桌面版 · 局域网主机发现（UDP 广播，零配置）
//
// 房主进入局域网模式后，每秒向本网段的广播地址 + 255.255.255.255 + 127.0.0.1 发送一条
// 很短的 Beacon（主机名、三个端口、根证书 SHA-256 指纹、当前房间码）。
// 同一 Wi-Fi/交换机的其它 HexRush 桌面端监听固定 UDP 端口，自动把主机列进主菜单。
//
// 安全边界：Beacon 只用于“发现”，不含私钥/令牌；加入时客户端从房主只读引导口下载公开根证书，
// 并核对 Beacon 中的 SHA-256 指纹，随后仍用严格证书校验（rejectUnauthorized:true）建立 HTTPS/WSS。

const dgram = require('node:dgram');
const os = require('node:os');
const crypto = require('node:crypto');

const LAN_DISCOVERY_PORT = 47821;
const LAN_BEACON_MAGIC = 'HEXRUSH_LAN_V1';
const LAN_BEACON_INTERVAL_MS = 1000;
const LAN_HOST_TTL_MS = 5000;
const ROOM_CODE_RE = /^[A-Z0-9]{6}$/;

function ipv4ToInt(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIpv4(value) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

/** 枚举每个可达网卡对应的广播地址；失败时仍保留受限广播 + 本机回环。 */
function broadcastTargets(interfaces = os.networkInterfaces()) {
  const targets = new Set(['255.255.255.255', '127.0.0.1']);
  for (const entries of Object.values(interfaces || {})) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const ip = ipv4ToInt(entry.address);
      const mask = ipv4ToInt(entry.netmask);
      if (ip === null || mask === null) continue;
      const broadcast = (ip | ((~mask) >>> 0)) >>> 0;
      if (broadcast !== ip) targets.add(intToIpv4(broadcast));
    }
  }
  return [...targets];
}

function validPort(value) {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

function parseBeacon(raw) {
  let data;
  try { data = JSON.parse(String(raw)); } catch (e) { return null; }
  if (!data || data.magic !== LAN_BEACON_MAGIC) return null;
  if (data.bye === true) return { bye: true, hostId: typeof data.hostId === 'string' ? data.hostId : '' };
  if (typeof data.hostId !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(data.hostId)) return null;
  if (!validPort(data.restPort) || !validPort(data.gatewayPort) || !validPort(data.setupPort)) return null;
  if (typeof data.caFingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(data.caFingerprint)) return null;
  const clean = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  const name = clean(data.name, 40) || 'HexRush 主机';
  const rawRoom = String(data.room || '').trim().toUpperCase();
  const room = ROOM_CODE_RE.test(rawRoom) ? rawRoom : '';
  const appVersion = clean(data.appVersion, 24);
  return {
    hostId: data.hostId,
    name,
    restPort: data.restPort,
    gatewayPort: data.gatewayPort,
    setupPort: data.setupPort,
    caFingerprint: data.caFingerprint.toLowerCase(),
    appVersion,
    room,
  };
}

/**
 * 监听局域网内的 HexRush 房主。
 * @param {{ port?: number, ttlMs?: number, now?: () => number, logger?: Pick<Console,'warn'> }} [options]
 */
function createLanDiscovery(options = {}) {
  const port = validPort(options.port) ? options.port : LAN_DISCOVERY_PORT;
  const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : LAN_HOST_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const logger = options.logger || console;
  const hosts = new Map();
  const ignored = new Set();
  let socket = null;

  function onMessage(raw, rinfo) {
    const packet = parseBeacon(raw);
    if (!packet) return;
    if (packet.bye) {
      if (packet.hostId) hosts.delete(packet.hostId);
      return;
    }
    if (packet && !ignored.has(packet.hostId)) {
      hosts.set(packet.hostId, { ...packet, ip: rinfo.address, lastSeen: now() });
    }
  }

  return {
    port,
    async start() {
      if (socket) return;
      await new Promise((resolve, reject) => {
        const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        const onError = (err) => {
          try { s.close(); } catch (e) { /* noop */ }
          reject(new Error(`无法监听局域网发现端口 UDP ${port}：${err && err.message ? err.message : err}`));
        };
        s.once('error', onError);
        s.on('message', onMessage);
        s.bind({ port, address: '0.0.0.0', exclusive: false }, () => {
          s.removeListener('error', onError);
          s.on('error', (err) => { try { logger.warn(`[hexrush-lan] discovery socket: ${err.message}`); } catch (e) { /* noop */ } });
          try { s.setBroadcast(true); } catch (e) { /* 接收端不需要广播，失败忽略 */ }
          socket = s;
          resolve();
        });
      });
    },
    sweep() {
      const cutoff = now() - ttlMs;
      for (const [hostId, host] of hosts) if (host.lastSeen < cutoff) hosts.delete(hostId);
    },
    list() {
      this.sweep();
      return [...hosts.values()]
        .sort((a, b) => a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId))
        .map((h) => ({ ...h }));
    },
    get(hostId) {
      this.sweep();
      const hit = hosts.get(String(hostId || ''));
      return hit ? { ...hit } : null;
    },
    ignore(hostId) { if (hostId) { ignored.add(hostId); hosts.delete(hostId); } },
    unignore(hostId) { ignored.delete(hostId); },
    close() {
      if (!socket) return Promise.resolve();
      const s = socket;
      socket = null;
      return new Promise((resolve) => { try { s.close(() => resolve()); } catch (e) { resolve(); } });
    },
  };
}

/**
 * 房主端广播器。getInfo 每次返回最新信息（含 room），便于房间创建/退出后立即同步。
 * @param {{ port?: number, intervalMs?: number, getInfo: () => object, logger?: Pick<Console,'warn'> }} options
 */
function createHostBeacon(options = {}) {
  const port = validPort(options.port) ? options.port : LAN_DISCOVERY_PORT;
  const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : LAN_BEACON_INTERVAL_MS;
  const getInfo = options.getInfo;
  const logger = options.logger || console;
  let socket = null;
  let timer = null;
  let lastHostId = '';

  function packetBuffer(extra = {}) {
    const info = getInfo() || {};
    lastHostId = info.hostId || lastHostId;
    return Buffer.from(JSON.stringify({
      magic: LAN_BEACON_MAGIC,
      v: 1,
      hostId: info.hostId,
      name: info.name || 'HexRush 主机',
      restPort: info.restPort,
      gatewayPort: info.gatewayPort,
      setupPort: info.setupPort,
      caFingerprint: info.caFingerprint,
      appVersion: info.appVersion || '',
      room: ROOM_CODE_RE.test(String(info.room || '')) ? info.room : '',
      ...extra,
    }), 'utf8');
  }

  function sendTick() {
    if (!socket) return;
    let packet;
    try { packet = packetBuffer(); } catch (e) { return; }
    for (const target of broadcastTargets()) {
      try {
        socket.send(packet, 0, packet.length, port, target, () => { /* 某些网卡不支持广播，忽略单次失败 */ });
      } catch (e) { /* 忽略单个网卡错误 */ }
    }
  }

  return {
    port,
    start() {
      if (socket) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const s = dgram.createSocket({ type: 'udp4' });
        s.once('error', reject);
        s.bind(0, '0.0.0.0', () => {
          s.removeListener('error', reject);
          s.on('error', (err) => { try { logger.warn(`[hexrush-lan] beacon socket: ${err.message}`); } catch (e) { /* noop */ } });
          try { s.setBroadcast(true); } catch (e) { /* noop */ }
          socket = s;
          sendTick();
          timer = setInterval(sendTick, intervalMs);
          if (typeof timer.unref === 'function') timer.unref();
          resolve();
        });
      });
    },
    sendNow() { sendTick(); },
    async stop() {
      if (timer) { clearInterval(timer); timer = null; }
      if (!socket) return;
      const s = socket;
      socket = null;
      try {
        if (lastHostId) {
          const bye = Buffer.from(JSON.stringify({ magic: LAN_BEACON_MAGIC, v: 1, bye: true, hostId: lastHostId }), 'utf8');
          for (const target of broadcastTargets()) {
            try { await new Promise((resolve) => s.send(bye, 0, bye.length, port, target, () => resolve())); } catch (e) { /* noop */ }
          }
        }
      } catch (e) { /* noop */ }
      await new Promise((resolve) => { try { s.close(() => resolve()); } catch (e) { resolve(); } });
    },
  };
}

/** 从房主只读引导口下载公开根证书，并核对发现广播中的 SHA-256 指纹。 */
function fetchHostCa(ip, setupPort, expectedFingerprint, { timeoutMs = 3000, http = require('node:http') } = {}) {
  return new Promise((resolve, reject) => {
    if (!validPort(setupPort)) return reject(new Error('房主证书端口无效'));
    let done = false;
    const finish = (err, value) => { if (!done) { done = true; err ? reject(err) : resolve(value); } };
    let req;
    try {
      req = http.get({ host: ip, port: setupPort, path: '/snowrush-local-ca.crt', timeout: timeoutMs, headers: { Accept: 'application/x-x509-ca-cert' } }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return finish(new Error(`房主证书下载失败 HTTP ${res.statusCode}`)); }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > 32 * 1024) { res.destroy(); finish(new Error('房主证书响应过大')); return; } chunks.push(c); });
        res.on('end', () => {
          try {
            const pem = Buffer.concat(chunks).toString('utf8');
            if (!/-----BEGIN CERTIFICATE-----/.test(pem)) return finish(new Error('房主证书不是 PEM 格式'));
            const fingerprint = crypto.createHash('sha256').update(new crypto.X509Certificate(pem).raw).digest('hex');
            if (fingerprint !== String(expectedFingerprint || '').toLowerCase()) return finish(new Error('房主证书指纹不一致，已拒绝连接'));
            finish(null, { pem, fingerprint });
          } catch (e) { finish(new Error('房主证书无法解析')); }
        });
        res.on('error', () => finish(new Error('读取房主证书失败')));
      });
    } catch (e) { return finish(e); }
    req.on('timeout', () => { req.destroy(new Error('下载房主证书超时')); });
    req.on('error', (e) => finish(new Error(`无法连接房主（${e.code || e.message}）`)));
  });
}

module.exports = {
  createLanDiscovery,
  createHostBeacon,
  fetchHostCa,
  broadcastTargets,
  parseBeacon,
  LAN_DISCOVERY_PORT,
  LAN_BEACON_MAGIC,
  LAN_HOST_TTL_MS,
  ROOM_CODE_RE,
};

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startLanHost, runtimeArtifacts, chooseLanPorts } from '../lan-host.cjs';
import { detectLanIps } from '../pairing.cjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeDir = path.resolve(here, '..', 'runtime');
const hasRuntime = (() => { try { runtimeArtifacts(runtimeDir); return true; } catch (e) { return false; } })();

function requestJson(url, { method = 'GET', body, ca, headers = {}, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? https : http;
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = transport.request({
      hostname: target.hostname, port: target.port, path: target.pathname + target.search, method,
      ca, rejectUnauthorized: !!ca,
      headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}), ...headers },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* 保留原始文本 */ }
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function requestText(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

test('内嵌局域网主机：精简 JRE 真正拉起 Spring Boot + Netty，证书/建机房/手机引导/WSS 全链路可用', { skip: !hasRuntime, timeout: 90000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexrush-lan-host-test-'));
  const logs = [];
  let host = null;
  try {
    const lanIps = detectLanIps();
    host = await startLanHost({
      runtimeDir, dataDir, lanIps, hostName: 'HexRush-Test-Host', version: '0.4.0-test',
      logger: { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    });
    assert.ok(host.restPort >= 18443 && host.restPort <= 18463, `REST 端口顺延范围 ${host.restPort}`);
    assert.equal(host.gatewayPort - host.restPort, 1000);
    assert.equal(host.setupPort - host.restPort, -355);
    assert.equal(host.pid > 0, true);
    assert.equal(fs.statSync(host.caCertFile).size > 500, true);
    assert.equal(fs.existsSync(path.join(dataDir, 'certs', 'lan-host.p12')), true);
    const ca = fs.readFileSync(host.caCertFile);
    const caPem = ca.toString('utf8');
    const x509 = new crypto.X509Certificate(ca);
    assert.equal(crypto.createHash('sha256').update(x509.raw).digest('hex'), host.caFingerprint);
    assert.equal(x509.ca, true);

    // 1) 房主本机 127.0.0.1 与其局域网 IP 都必须能通过严格 TLS 校验访问同一后端。
    const localProbe = await requestJson(`${host.url}/api/leaderboard?mode=sprint`, { ca });
    assert.equal(localProbe.status, 200);
    assert.ok(Array.isArray(localProbe.json));
    const lanProbe = await requestJson(`${host.lanUrl}/api/leaderboard?mode=sprint`, { ca });
    assert.equal(lanProbe.status, 200);
    assert.ok(Array.isArray(lanProbe.json));
    if (lanIps.length) assert.notEqual(host.publicHost, '127.0.0.1');

    // 2) 手机首次引导口下载到的公开证书，指纹必须与 Beacon 中广播的一致。
    const setupHost = lanIps.length ? host.publicHost : '127.0.0.1';
    const downloaded = await requestText(`http://${setupHost}:${host.setupPort}/snowrush-local-ca.crt`);
    assert.equal(downloaded.status, 200);
    const downloadedFp = crypto.createHash('sha256').update(new crypto.X509Certificate(downloaded.buffer.toString('utf8')).raw).digest('hex');
    assert.equal(downloadedFp, host.caFingerprint);
    const setupPage = await requestText(`http://${setupHost}:${host.setupPort}/controller/setup.html`);
    assert.equal(setupPage.status, 200);
    assert.match(setupPage.buffer.toString('utf8'), /snowrush-local-ca\.crt/);

    // 3) 真实建房 → 服务器返回可用的 WSS 地址与邀请地址。
    const created = await requestJson(`${host.url}/api/arena/rooms`, { ca, method: 'POST', body: { name: '房主测试', laps: 1, difficulty: 0, trackId: 'aurora', shipId: 'feisar' } });
    assert.equal(created.status, 200, created.text);
    assert.match(created.json.room.code, /^[A-Z0-9]{6}$/);
    assert.ok(created.json.player && created.json.player.token);
    assert.equal(created.json.wsUrl, `wss://127.0.0.1:${host.gatewayPort}/ws`);
    assert.equal(created.json.inviteBaseUrl, `https://${setupHost}:${host.restPort}/game/arena/index.html`);

    // 4) 真实 Netty WSS 网关：用之后手机安装的同一张根证书 + 局域网 IP 严格校验握手，并进入 arena 房间。
    const wsUrl = `wss://${setupHost}:${host.gatewayPort}/ws?role=arena&room=${created.json.room.code}&player=${encodeURIComponent(created.json.player.id)}&token=${encodeURIComponent(created.json.player.token)}`;
    const messages = [];
    const ws = new WebSocket(wsUrl, { ca: caPem, rejectUnauthorized: true, handshakeTimeout: 5000 });
    try {
      ws.on('message', (data) => messages.push(String(data)));
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
        ws.once('unexpected-response', (_req, res) => reject(new Error(`unexpected HTTP ${res.statusCode}`)));
      });
      const deadline = Date.now() + 4000;
      while (!messages.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 40));
      assert.ok(messages.length > 0, '连接 WSS 后应收到首条房间消息');
      const first = JSON.parse(messages[0]);
      assert.ok(['room', 'hello', 'state', 'room_state'].includes(first.type) || first.room, `首条消息: ${messages[0].slice(0, 160)}`);
      assert.match(messages.join('\n'), new RegExp(created.json.room.code));

      // 5) 手机体感手柄（玩家已连入实时房间后）：返回 HTTPS 手柄页 + 明文首次证书引导，网关地址带真实端口。
      const paired = await requestJson(`${host.url}/api/arena/controller-code`, { ca, method: 'POST', body: { room: created.json.room.code, player: created.json.player.id, token: created.json.player.token } });
      assert.equal(paired.status, 200, paired.text);
      assert.match(String(paired.json.code), /^\d{4}$/);
      const controller = new URL(paired.json.controllerUrl);
      assert.equal(controller.protocol, 'https:');
      assert.equal(controller.hostname, setupHost);
      assert.equal(controller.port, String(host.restPort));
      assert.equal(controller.pathname, '/controller');
      assert.equal(controller.searchParams.get('code'), paired.json.code);
      assert.equal(controller.searchParams.get('ws'), `wss://${setupHost}:${host.gatewayPort}/ws`);
      const bootstrap = new URL(paired.json.bootstrapUrl);
      assert.equal(bootstrap.protocol, 'http:');
      assert.equal(bootstrap.port, String(host.setupPort));
      assert.equal(bootstrap.pathname, '/controller/setup');
      assert.match(bootstrap.hash, /code=\d{4}&port=\d+&ws=wss/);
    } finally {
      try { ws.close(1000, 'test done'); } catch (e) { /* noop */ }
      await new Promise((r) => setTimeout(r, 80));
      try { ws.terminate(); } catch (e) { /* noop */ }
    }

    // 6) 成绩库落盘（H2 文件库位于独立 userData/lan-server，不碰离线单机档案）。
    assert.equal(fs.existsSync(path.join(dataDir, 'db', 'snowrush.mv.db')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'jwt.secret')), true);
  } finally {
    if (host) await host.stop();
    if (host) assert.equal(host.exited, true, 'stop() 必须回收内嵌 Java 子进程');
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
    assert.ok(logs.some((l) => l.includes('ready')), `host log: ${logs.join('\n')}`);
  }
});

test('内嵌局域网主机：端口选择器避开已被占用的端口并整体顺延', async () => {
  const net = await import('node:net');
  const blocker = net.createServer();
  await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen({ host: '0.0.0.0', port: 0, exclusive: true }, resolve); });
  const busy = blocker.address().port;
  try {
    const chosen = await chooseLanPorts({ rest: busy, gateway: busy + 101, setup: busy + 202, scan: 0 });
    // 当首选 REST 端口被占用且 scan=0 时无可用候选 → 抛错；scan 范围内则整体顺延 +1/+2...
    assert.equal(chosen, undefined);
  } catch (e) {
    assert.match(e.message, /未找到可用的局域网端口/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
  const free = await chooseLanPorts({ rest: 21443, gateway: 22443, setup: 23443, scan: 3 });
  assert.ok(free.rest >= 21443 && free.rest <= 21446);
  assert.equal(free.gateway - free.rest, 1000);
  assert.equal(free.rest - free.setup, -2000);
});

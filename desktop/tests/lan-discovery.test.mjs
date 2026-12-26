import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createLanDiscovery, createHostBeacon, fetchHostCa, broadcastTargets, parseBeacon, LAN_BEACON_MAGIC } from '../lan-discovery.cjs';
import { ensureCertificates } from '../pair-certs.cjs';

const HOST_ID = '11111111-2222-3333-4444-555555555555';
const FAKE_INFO = {
  hostId: HOST_ID,
  name: '测试房主',
  restPort: 18443,
  gatewayPort: 19443,
  setupPort: 18088,
  caFingerprint: 'a'.repeat(64),
  appVersion: '0.4.0',
  room: '',
};

test('局域网发现：按网卡计算定向广播地址，保留受限广播与本机回环', () => {
  const targets = broadcastTargets({
    'Wi-Fi': [{ family: 'IPv4', address: '192.168.31.77', netmask: '255.255.255.0', internal: false }],
    '以太网': [{ family: 4, address: '10.20.30.44', netmask: '255.255.0.0', internal: false }],
    'vEthernet (WSL)': [{ family: 'IPv4', address: '172.28.0.1', netmask: '255.255.240.0', internal: false }],
    'Loopback': [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
  });
  assert.ok(targets.includes('255.255.255.255'));
  assert.ok(targets.includes('127.0.0.1'));
  assert.ok(targets.includes('192.168.31.255'));
  assert.ok(targets.includes('10.20.255.255'));
  assert.ok(targets.includes('172.28.15.255'));
  assert.ok(!targets.includes('127.255.255.255'));
});

test('局域网发现：Beacon 只接受合法协议版本，清洗名称/房间码/指纹，拒绝畸形数据包', () => {
  const ok = parseBeacon(JSON.stringify({ magic: LAN_BEACON_MAGIC, hostId: HOST_ID, name: ' 客厅主机\u0007 ', restPort: 18443, gatewayPort: 19443, setupPort: 18088, caFingerprint: 'A'.repeat(64), room: 'ab12cd', appVersion: '0.4.0' }));
  assert.equal(ok.name, '客厅主机');
  assert.equal(ok.room, 'AB12CD');
  assert.equal(ok.caFingerprint, 'a'.repeat(64));
  assert.equal(parseBeacon('not-json'), null);
  assert.equal(parseBeacon(JSON.stringify({ ...ok, magic: 'OTHER' })), null);
  assert.equal(parseBeacon(JSON.stringify({ ...ok, restPort: 70000 })), null);
  assert.equal(parseBeacon(JSON.stringify({ ...ok, hostId: '../bad' })), null);
  assert.equal(parseBeacon(JSON.stringify({ ...ok, caFingerprint: 'zz' })), null);
  assert.deepEqual(parseBeacon(JSON.stringify({ magic: LAN_BEACON_MAGIC, bye: true, hostId: HOST_ID })), { bye: true, hostId: HOST_ID });
});

test('局域网发现：UDP 广播 → 自动列出主机 → 房间码实时更新 → 退场后立即消失', async () => {
  const port = 47961; // 测试用非默认端口，避免碰到本机正在运行的 HexRush
  const clock = { t: 1000000 };
  const discovery = createLanDiscovery({ port, ttlMs: 5000, now: () => clock.t, logger: { warn() {} } });
  await discovery.start();
  const info = { ...FAKE_INFO };
  const beacon = createHostBeacon({ port, intervalMs: 60, getInfo: () => info, logger: { warn() {} } });
  try {
    await beacon.start();
    const deadline = Date.now() + 4000;
    while (!discovery.list().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 40));
    let hosts = discovery.list();
    assert.equal(hosts.length, 1);
    assert.equal(hosts[0].hostId, HOST_ID);
    assert.equal(hosts[0].name, '测试房主');
    assert.ok(['127.0.0.1', ...(await import('../pairing.cjs')).detectLanIps()].includes(hosts[0].ip), `发现来源地址 ${hosts[0].ip}`);
    assert.equal(hosts[0].restPort, 18443);
    assert.equal(hosts[0].room, '');

    info.room = 'K7M2QX';
    beacon.sendNow();
    const deadline2 = Date.now() + 2000;
    while (discovery.get(HOST_ID)?.room !== 'K7M2QX' && Date.now() < deadline2) await new Promise((r) => setTimeout(r, 40));
    assert.equal(discovery.get(HOST_ID)?.room, 'K7M2QX');

    // TTL：超过 5 秒没有新 Beacon，列表自动过期。
    clock.t += 6000;
    assert.deepEqual(discovery.list(), []);
    beacon.sendNow();
    const deadline3 = Date.now() + 2000;
    while (!discovery.list().length && Date.now() < deadline3) await new Promise((r) => setTimeout(r, 40));
    assert.equal(discovery.list().length, 1);

    // ignore：房主自己的监听端忽略自己的广播（即使同一台机器跑多个实例也能区分）。
    discovery.ignore(HOST_ID);
    beacon.sendNow();
    await new Promise((r) => setTimeout(r, 160));
    assert.deepEqual(discovery.list(), []);
    discovery.unignore(HOST_ID);
    beacon.sendNow();
    const deadline4 = Date.now() + 2000;
    while (!discovery.list().length && Date.now() < deadline4) await new Promise((r) => setTimeout(r, 40));
    assert.equal(discovery.list().length, 1);
  } finally {
    await beacon.stop();
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(discovery.list(), [], '退场广播后主机应立即从列表消失');
    await discovery.close();
  }
});

test('局域网发现：公开根证书必须通过 Beacon 指纹核对，错误指纹被拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexrush-ca-fetch-'));
  let server;
  try {
    const certs = ensureCertificates({ dir, lanIps: ['192.168.50.10'], hostname: 'test-host' });
    const caPem = certs.caCertPem;
    const crypto = await import('node:crypto');
    const fingerprint = crypto.createHash('sha256').update(new crypto.X509Certificate(caPem).raw).digest('hex');
    const http = await import('node:http');
    server = http.createServer((req, res) => {
      if (req.url === '/snowrush-local-ca.crt') { res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert' }); res.end(caPem); }
      else { res.writeHead(404); res.end('no'); }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const got = await fetchHostCa('127.0.0.1', port, fingerprint);
    assert.equal(got.fingerprint, fingerprint);
    assert.match(got.pem, /BEGIN CERTIFICATE/);
    await assert.rejects(() => fetchHostCa('127.0.0.1', port, 'b'.repeat(64)), /指纹不一致/);
    await assert.rejects(() => fetchHostCa('127.0.0.1', 1, fingerprint, { timeoutMs: 500 }), /无法连接房主/);
    // 通配/不合法端口
    await assert.rejects(() => fetchHostCa('127.0.0.1', 0, fingerprint), /端口无效/);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dgram：测试清理后端口可重新绑定（无悬挂 UDP 套接字）', async () => {
  const s = dgram.createSocket('udp4');
  await new Promise((resolve, reject) => { s.once('error', reject); s.bind(47962, '127.0.0.1', resolve); });
  await new Promise((resolve) => s.close(resolve));
  const again = dgram.createSocket('udp4');
  await new Promise((resolve, reject) => { again.once('error', reject); again.bind(47962, '127.0.0.1', resolve); });
  await new Promise((resolve) => again.close(resolve));
});

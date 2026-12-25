// v9.0.1 桌面版启动黑屏修复的守卫测试：
// 1) 主进程启动时对在线服务器做快速探测，不可达即降级离线（不再等旧登录态的一串代理请求逐批超时）；
// 2) 上游接受连接但不响应时，代理在请求超时内收口（504 / ETIMEDOUT），不挂起请求；
// 3) 本地页面服务顺延端口避开手机手柄 pairing 固定占用的 17862 / 17863。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const { createOnlineProxy } = require('../online-proxy.cjs');
const read = (p) => fs.readFileSync(p, 'utf8');

test('启动弹性接线：在线探测降级离线、端口避让 pairing、代理总超时', () => {
  const main = read(path.join(desktopDir, 'main.cjs'));
  assert.match(main, /async function resolveOnlineState\(\)/);
  assert.match(main, /const probed = await state\.proxy\.probe\(\)/);
  assert.match(main, /const state = await resolveOnlineState\(\);/);
  assert.match(main, /联机服务器不可达，已降级为离线模式/);
  assert.match(main, /probeTimeoutMs: 2500/);
  // 原有双模式接线仍保留（wiring.test.mjs 的约束不被破坏）
  assert.match(main, /const offline = !state\.proxy;/);
  assert.match(main, /await ensurePairing\(offline\)/);
  // 端口顺延跳过 pairing 的 HTTPS(17862) 与首次引导(17863)
  assert.match(main, /const reserved = new Set\(\[DEFAULT_PAIR_HTTPS_PORT, DEFAULT_PAIR_SETUP_PORT\]\)/);
  assert.match(main, /!reserved\.has\(serverPort\)|!reserved\.has\(settings\.serverPort\)/);
  assert.match(main, /if \(!reserved\.has\(p\) && !candidates\.includes\(p\)\)/);

  const proxy = read(path.join(desktopDir, 'online-proxy.cjs'));
  assert.match(proxy, /timer = setTimeout\(\(\) => \{/);
  assert.match(proxy, /req\.destroy\(timeoutError\)/);
  assert.match(proxy, /clearTimeout\(timer\)/);
});

test('上游接受连接但不响应：probe 在超时窗口内返回 ETIMEDOUT，不无限挂起', async () => {
  const sockets = new Set();
  const blackhole = http.createServer(() => { /* 故意不响应 */ });
  blackhole.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((resolve) => blackhole.listen(0, '127.0.0.1', resolve));
  const port = blackhole.address().port;
  const proxy = createOnlineProxy({
    serverUrl: `http://127.0.0.1:${port}`,
    requestTimeoutMs: 400,
    probeTimeoutMs: 400,
  });
  try {
    const started = Date.now();
    const result = await proxy.probe();
    const elapsed = Date.now() - started;
    assert.equal(result.ok, false);
    assert.equal(result.detail, 'ETIMEDOUT');
    assert.ok(elapsed >= 300 && elapsed < 2500, `probe 应在约 400ms 超时收口，实际 ${elapsed}ms`);
  } finally {
    proxy.close();
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => blackhole.close(resolve));
  }
});

test('上游正常响应时硬超时不会误伤：probe 成功且计时器被清理', async () => {
  const backend = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([{ rank: 1, name: 'Tester', timeMs: 90000 }]));
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const port = backend.address().port;
  const proxy = createOnlineProxy({
    serverUrl: `http://127.0.0.1:${port}`,
    requestTimeoutMs: 1500,
    probeTimeoutMs: 1500,
  });
  try {
    const result = await proxy.probe();
    assert.equal(result.ok, true);
    assert.equal(result.detail, 'OK');
  } finally {
    proxy.close();
    await new Promise((resolve) => backend.close(resolve));
  }
});

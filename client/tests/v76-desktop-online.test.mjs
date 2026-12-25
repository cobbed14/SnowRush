// v7.6 桌面在线模式客户端接线：运行时端点、令牌按服务器隔离、在线模式禁用 mock 降级。
import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.location) {
  globalThis.location = { protocol: 'http:', host: '127.0.0.1:17861', hostname: '127.0.0.1', origin: 'http://127.0.0.1:17861', search: '' };
}

const { desktopRuntime, desktopMode, deriveEndpoints } = await import('../src/config.js');

function setRuntime(rt) {
  globalThis.window = { hexrushDesktop: { standalone: true, mode: rt ? rt.mode : undefined, runtime: rt } };
}

test('desktopRuntime/deriveEndpoints：网页、离线桌面、在线桌面三种环境', () => {
  delete globalThis.window;
  assert.equal(desktopRuntime(), null);
  assert.equal(desktopMode(), null);
  const web = deriveEndpoints();
  assert.equal(web.apiBase, 'http://127.0.0.1:17861');
  assert.equal(web.wsBase, 'ws://127.0.0.1:9443');

  setRuntime({ mode: 'offline', serverUrl: null, serverKey: null, wsBase: null });
  assert.equal(desktopMode(), 'offline');
  const offline = deriveEndpoints();
  assert.equal(offline.apiBase, 'http://127.0.0.1:17861');
  assert.equal(offline.wsBase, 'ws://127.0.0.1:17861', '离线桌面走同源本地 /ws（v8.4 内置手机手柄配对通道）');

  setRuntime({ mode: 'online', serverUrl: 'https://192.168.1.10:8443', serverKey: 'abc123def456', wsBase: 'ws://127.0.0.1:17861' });
  assert.equal(desktopMode(), 'online');
  const online = deriveEndpoints();
  assert.equal(online.apiBase, '', '在线模式走同源代理');
  assert.equal(online.wsBase, 'ws://127.0.0.1:17861', 'WebSocket 走本地中继');
  delete globalThis.window;
});

test('api.js：在线模式令牌键按服务器隔离、请求失败不回退 mock 演示榜', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const calls = [];
  let fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => [{ rank: 1, nickname: 'REAL', totalMs: 88000 }] };
  };
  globalThis.fetch = (url, init) => fetchImpl(url, init);

  setRuntime({ mode: 'online', serverUrl: 'https://192.168.1.10:8443', serverKey: 'srvA', wsBase: 'ws://127.0.0.1:17861' });
  const api = await import('../src/net/api.js');

  // 在线：令牌写入 @online:<serverKey>，不污染离线键
  api.setToken('online-token-A');
  api.setUser({ id: 1, username: 'neo' });
  assert.equal(store.get('snow_rush_token@online:srvA'), 'online-token-A');
  assert.equal(store.has('snow_rush_token'), false);
  assert.equal(api.getToken(), 'online-token-A');
  assert.deepEqual(api.getUser(), { id: 1, username: 'neo' });

  // 在线：排行榜正常请求走同源 /api 代理（v9.1 榜单按 track + mode 隔离）
  const board = await api.getLeaderboard('neon', 'sprint');
  assert.equal(board.track, 'neon');
  assert.equal(board.mode, 'sprint');
  assert.equal(board.entries[0].nickname, 'REAL');
  assert.equal(calls[0].url, '/api/leaderboard?track=neon&mode=sprint');

  // 在线：网络错误不得降级为 mock 演示榜
  fetchImpl = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(() => api.getLeaderboard('aurora', 'sprint'), /无法连接联机服务器/);
  // 在线：503 也不得降级
  fetchImpl = async () => ({ ok: false, status: 503, text: async () => JSON.stringify({ message: '无法连接联机服务器，请确认房主已启动后端且与本机在同一网络' }) });
  await assert.rejects(() => api.getLeaderboard('aurora', 'sprint'), /无法连接联机服务器/);
  // 写操作始终失败关闭
  await assert.rejects(() => api.submitScore({ track: 'neon', mode: 'sprint' }), /无法连接联机服务器/);

  // 切换服务器：新键读取为空，避免把 A 服务器令牌发给 B 服务器
  setRuntime({ mode: 'online', serverUrl: 'https://192.168.1.20:8443', serverKey: 'srvB', wsBase: 'ws://127.0.0.1:17861' });
  assert.equal(api.getToken(), '');
  api.setToken('online-token-B');
  assert.equal(store.get('snow_rush_token@online:srvB'), 'online-token-B');
  assert.equal(store.get('snow_rush_token@online:srvA'), 'online-token-A');

  // 离线：回到原键，且仅离线/网页允许只读 mock 降级
  setRuntime({ mode: 'offline', serverUrl: null, serverKey: null, wsBase: null });
  assert.equal(api.getToken(), '');
  api.setToken('offline-token');
  assert.equal(store.get('snow_rush_token'), 'offline-token');
  fetchImpl = async () => { throw new Error('offline network down'); };
  const demo = await api.getLeaderboard('aurora', 'sprint');
  assert.equal(demo.track, 'aurora');
  assert.equal(demo.entries.length, 3, '离线/网页保持原 mock 演示降级');

  delete globalThis.window;
  delete globalThis.fetch;
  delete globalThis.localStorage;
});

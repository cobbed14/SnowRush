// v9.1 需求 2/3/4：按（赛道 × 赛制）独立的排行榜接口、赛道级成就星星（5 赛道 × 9 星 = 45★）、
// 飞艇固定递增定价（0/4/8/13/19）与前后端/桌面离线规则一致性。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { starGlyphs } from '../src/ui/ui.js';
import { CONFIG, TRACKS } from '../src/config.js';

// api.js 顶层会调用 deriveEndpoints()（浏览器依赖 location）；Node 测试先注入最小 location 再动态导入。
if (!globalThis.location) {
  globalThis.location = { protocol: 'http:', host: 'localhost:5173', hostname: 'localhost', origin: 'http://localhost:5173', search: '' };
}
const api = await import('../src/net/api.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, '..');
const ROOT = path.resolve(CLIENT, '..');
const read = (...parts) => fs.readFileSync(path.join(CLIENT, ...parts), 'utf8');

/** 安装最小 localStorage / fetch 桩，返回捕获的请求记录。 */
function installStubs(fetchImpl) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fetchImpl(url, init);
  };
  api.setEndpoints({ apiBase: 'http://backend.test', wsBase: '' });
  return { calls, store };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const PAYLOAD = { track: 'neon', mode: 'sprint', laps: 1, totalMs: 103000, bestLapMs: 103000, topSpeedKph: 700, boostCount: 2, collisions: 1 };

test('starGlyphs：0–3 星渲染为三字符星槽，越界值钳制', () => {
  assert.equal(starGlyphs(0), '☆☆☆');
  assert.equal(starGlyphs(1), '★☆☆');
  assert.equal(starGlyphs(2), '★★☆');
  assert.equal(starGlyphs(3), '★★★');
  assert.equal(starGlyphs(9), '★★★');
  assert.equal(starGlyphs(-1), '☆☆☆');
  assert.equal(starGlyphs(undefined), '☆☆☆');
});

test('api.submitScore：POST /api/scores 带 Bearer token 与含 track 的成绩载荷', async () => {
  const { calls } = installStubs(async () => jsonResponse(200, {
    ok: true, recordId: 7, track: 'neon', mode: 'sprint', rank: 1, best: 103000, bestLapMs: 103000, pointsAwarded: 104,
    stars: 3, starsTotal: 3, balanceStars: 3,
  }));
  api.setToken('tok-123');
  const res = await api.submitScore(PAYLOAD);
  assert.equal(res.ok, true);
  assert.equal(res.stars, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://backend.test/api/scores');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');
  assert.deepEqual(JSON.parse(calls[0].init.body), PAYLOAD);
});

test('api.submitScore：后端 400 时抛出服务端 message，绝不降级 mock 伪造成功', async () => {
  const { calls } = installStubs(async () => jsonResponse(400, { type: 'error', message: 'totalMs 须在 5000..3600000（仅接受完赛成绩）' }));
  api.setToken('tok-123');
  await assert.rejects(() => api.submitScore(PAYLOAD), /totalMs 须在 5000\.\.3600000/);
  assert.equal(calls.length, 1, '只应发起一次真实请求');
});

test('api.submitScore：后端未部署（404）或网络故障时如实失败，不返回 mock 成绩', async () => {
  installStubs(async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }));
  api.setToken('tok-123');
  await assert.rejects(() => api.submitScore(PAYLOAD), /HTTP 404/);

  installStubs(async () => { throw new Error('ECONNREFUSED'); });
  api.setToken('tok-123');
  await assert.rejects(() => api.submitScore(PAYLOAD), /无法连接后端服务/);
});

test('api：成就与商店接口带鉴权，兑换跳过 mock 校验', async () => {
  const { calls } = installStubs(async (url) => {
    if (url.endsWith('/api/shop/unlock')) return jsonResponse(400, { type: 'error', message: '星星不足：兑换 Ship 03 需要 19 ★，当前可用 0 ★' });
    return jsonResponse(200, { trackCount: 5, totalStars: 45, balanceStars: 0, tracks: [], modes: [], skins: [] });
  });
  api.setToken('tok-9');
  await api.getAchievements();
  await api.getShop();
  await assert.rejects(() => api.unlockSkin('ship03'), /星星不足：兑换 Ship 03 需要 19 ★/);
  assert.deepEqual(calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`), [
    'GET /api/achievements',
    'GET /api/shop',
    'POST /api/shop/unlock',
  ]);
  assert.equal(calls[2].init.headers.Authorization, 'Bearer tok-9');
  assert.deepEqual(JSON.parse(calls[2].init.body), { skinId: 'ship03' });
});

test('api：排行榜与个人最佳按 track + mode 查询并统一返回结构', async () => {
  const { calls } = installStubs(async (url) => {
    if (url.includes('/api/leaderboard')) {
      return jsonResponse(200, [{ username: 'A', track: 'neon', mode: 'sprint', totalMs: 103000 }]);
    }
    return jsonResponse(200, { track: 'solar', mode: 'grandprix', best: null, bestLapMs: null, laps: 3 });
  });
  api.setToken('tok-b');
  const board = await api.getLeaderboard('neon', 'sprint');
  assert.equal(calls[0].url, 'http://backend.test/api/leaderboard?track=neon&mode=sprint');
  assert.deepEqual(board, { track: 'neon', mode: 'sprint', entries: [{ username: 'A', track: 'neon', mode: 'sprint', totalMs: 103000 }] });
  const best = await api.getPersonalBest('solar', 'grandprix');
  assert.equal(calls[1].url, 'http://backend.test/api/best?track=solar&mode=grandprix');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer tok-b');
  assert.equal(best.track, 'solar');
  // 非法/空白 track 归一化为 aurora，避免拼出后端 400 的地址
  await api.getLeaderboard('', 'circuit');
  assert.equal(calls[2].url, 'http://backend.test/api/leaderboard?track=aurora&mode=circuit');
});

test('单人成绩提交不再依赖手机/WebSocket 网关，改走登录态 REST 并携带当前赛道', () => {
  const main = read('src', 'main.js');
  assert.match(main, /api\.submitScore\(payload\)/);
  assert.match(main, /api\.getToken\(\)/);
  assert.doesNotMatch(main, /if \(!this\.net\?\.connected\)/, '不得再以网关未连接为由拒绝登记成绩');
  assert.doesNotMatch(main, /return \{ ok: false, error: '网关未连接，成绩未上传' \}/);
  assert.match(main, /api\.getAchievements\(\)/, '大厅拉取成就与阈值');
  assert.match(main, /api\.getShop\(\)/, '大厅拉取皮肤商店状态');
  assert.match(main, /api\.unlockSkin\(id\)/, '兑换走 POST /api/shop/unlock');
  assert.match(main, /_applyStarProgress\(rankInfo\)/, '成绩入库后同步本场星级与余额');
  assert.match(main, /_syncOwnedShip\(shop\)/, '未拥有的本地座驾回退为免费 Feisar');
  // v9.1：大厅按 5 赛道 × 3 赛制并行拉榜，成绩载荷携带当前赛道
  assert.match(main, /const trackIds = TRACKS\.map\(\(t\) => t\.id\);/);
  assert.match(main, /api\.getLeaderboard\(tid, key\)/);
  assert.match(main, /api\.getPersonalBest\(tid, key\)/);
  assert.match(main, /buildScorePayload\(this\.modeKey, this\.mode, result, this\.trackId\)/);
  assert.match(main, /if \(\(m\.track \|\| 'aurora'\) !== track \|\| m\.mode !== info\.mode\) return m;/);
  const apiJs = read('src', 'net', 'api.js');
  assert.match(apiJs, /export async function submitScore/);
  assert.match(apiJs, /request\('\/api\/scores', \{ method: 'POST', body: payload, auth: true, mock: false \}\)/);
  assert.match(apiJs, /request\('\/api\/achievements', \{ auth: true, mock: false \}\)/);
  assert.match(apiJs, /request\('\/api\/shop', \{ auth: true, mock: false \}\)/);
  assert.match(apiJs, /request\('\/api\/shop\/unlock', \{ method: 'POST', body: \{ skinId \}, auth: true, mock: false \}\)/);
  assert.match(apiJs, /export async function getLeaderboard\(track, mode\)/);
  assert.match(apiJs, /export async function getPersonalBest\(track, mode\)/);
});

test('UI：大厅展示赛道级星级阈值/星星钱包，排行榜先选地图再列三赛制榜单，选船坞展示固定价格与兑换按钮', () => {
  const ui = read('src', 'ui', 'ui.js');
  assert.match(ui, /class="mode-ach"/);
  assert.match(ui, /3★ ≤ \$\{formatTime\(ach\.threeStarMs\)\}/);
  assert.match(ui, /id="starWallet"/);
  assert.match(ui, /data-unlock-ship="\$\{active\.id\}"/);
  assert.match(ui, /class="ship-pick is-price">★ \$\{price\} 兑换/);
  assert.match(ui, /星星不足（还差 \$\{price - have\} ★）/);
  assert.match(ui, /updateShopDock\(shop, selectId\)/);
  assert.match(ui, /updateStarWallet\(progress\)/);
  assert.match(ui, /id="result-stars"/);
  assert.match(ui, /本场成就 <b>\$\{n\} \/ 3<\/b> 星/);
  // 未解锁皮肤不可被选中装备：只在 owned 时才回调 onSelectShip
  assert.match(ui, /if \(locked\) \{[\s\S]*?return;\s*\}\s*if \(typeof onSelectShip === 'function'\) onSelectShip\(nextId\);/);
  // v9.1：排行榜地图选择器（五个地图名称）→ 选中赛道三种赛制各自独立榜单（按用时升序）
  assert.match(ui, /id="boardTabs"/);
  assert.match(ui, /data-board-track="\$\{escapeHtml\(t\.id\)\}"/);
  assert.match(ui, /id="boardsGrid"/);
  assert.match(ui, /const boardsFor = \(tid\) => \{/);
  assert.match(ui, /entriesFor\(tid, key\)/);
  assert.match(ui, /\.sort\(\(a, b\) => \(Number\(a\.totalMs\) \|\| 0\) - \(Number\(b\.totalMs\) \|\| 0\)\)/);
  assert.match(ui, /trackModesOf\(activeTrack\.id\)/);
  assert.match(ui, /星星总产出 \$\{ach\.totalStars\} ★ = \$\{ach\.trackCount\} 赛道 × 3 赛制 × 3 星/);
});

test('配色/入口：五条赛道元数据与对称还原；飞艇固定递增定价（0/4/8/13/19）前后端与离线版一致', () => {
  // 与 backend AchievementService.SKINS 保持同一顺序：feisar, overtone, xstarfighter, fighter, ship03
  const catalog = read('src', 'ship-catalog.js');
  const ids = [...catalog.matchAll(/^\s*id: '([a-z0-9]+)',/gm)].map((m) => m[1]);
  assert.deepEqual(ids, ['feisar', 'overtone', 'xstarfighter', 'fighter', 'ship03']);

  const svc = fs.readFileSync(path.join(ROOT, 'backend', 'src', 'main', 'java', 'com', 'snowrush', 'game', 'AchievementService.java'), 'utf8');
  const defs = [...svc.matchAll(/map\.put\("([a-z0-9]+)", new SkinDef\("[a-z0-9]+", "[^"]+", (\d+)\)\)/g)]
    .map((m) => [m[1], Number(m[2])]);
  assert.deepEqual(defs, [['feisar', 0], ['overtone', 4], ['xstarfighter', 8], ['fighter', 13], ['ship03', 19]]);
  assert.equal(defs.reduce((a, b) => a + b[1], 0), 44, '收费飞艇总价 44★，总产出 45★ 留 1★ 余量');
  for (let i = 1; i < defs.length; i++) assert.ok(defs[i][1] > defs[i - 1][1], '每艘飞艇所需星星数逐艘严格递增');

  // 后端 STAR_RULES：5 赛道 × 3 赛制（每条阈值一行 StarRule），赛道顺序与 TrackCatalog 一致
  assert.deepEqual(TRACKS.map((t) => t.id), ['aurora', 'magma', 'neon', 'cryo', 'solar']);
  for (const track of TRACKS.map((t) => t.id)) {
    assert.match(svc, new RegExp(`tracks\\.put\\("${track}", modeRules\\(`), `后端须为 ${track} 配置 3 赛制阈值`);
  }
  assert.equal((svc.match(/new StarRule\(/g) || []).length, 15, '5 赛道 × 3 赛制 = 15 条阈值');
  assert.match(svc, /return trackCount\(\) \* maxStarsPerTrack\(\);/);
  const offline = fs.readFileSync(path.join(ROOT, 'desktop', 'offline-store.cjs'), 'utf8');
  for (const [id, price] of defs) {
    assert.match(offline, new RegExp(`id: '${id}', name: '[^']+', price: ${price} `), `离线版 ${id} 定价须为 ${price}`);
  }
  for (const track of TRACKS.map((t) => t.id)) {
    assert.match(offline, new RegExp(`\\b${track}: Object\\.freeze\\(\\{`), `离线版须为 ${track} 配置阈值`);
  }

  // 三个赛制都在 config.js 中声明，与后端 GameService.MODES 的键一致
  assert.deepEqual(Object.keys(CONFIG.modes), ['sprint', 'circuit', 'grandprix']);

  // 3 号与 5 号赛道恢复为最初版本的完全对称布局（grid / rose）及对应元数据
  const neon = TRACKS.find((t) => t.id === 'neon');
  const solar = TRACKS.find((t) => t.id === 'solar');
  assert.equal(neon.lapKm, 27.7);
  assert.equal(neon.lapSec, 109.8);
  assert.equal(neon.arrows, 39);
  assert.match(neon.subtitle, /棋盘街区霓虹高架/);
  assert.match(neon.tagline, /对称/);
  assert.equal(solar.lapKm, 22.0);
  assert.equal(solar.lapSec, 85.3);
  assert.equal(solar.arrows, 31);
  assert.match(solar.subtitle, /六瓣回旋沙丘花环/);
  assert.match(solar.tagline, /对称/);
});

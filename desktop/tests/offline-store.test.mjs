import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createStore, StoreError, STAR_RULES, SKINS, TRACKS, TRACK_CATALOG, pointsFor,
} = require('../offline-store.cjs');

function tmpFile(name = 'profile.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexrush-offline-'));
  return path.join(dir, name);
}

// 缺省 track → aurora sprint，90s：aurora sprint 3★（阈值 91s）
const SPRINT_OK = { mode: 'sprint', totalMs: 90_000, bestLapMs: 90_000, topSpeedKph: 820, boostCount: 3, collisions: 1 };

test('注册/登录：校验与密码哈希，响应结构与后端 AuthController 对齐', () => {
  const store = createStore({ file: tmpFile() });
  assert.throws(() => store.register('ab', 'secret1'), (e) => e instanceof StoreError && e.status === 400);
  assert.throws(() => store.register('bad name', 'secret1'), (e) => e.status === 400);
  assert.throws(() => store.register('racer_01', '123'), (e) => e.status === 400 && /6-64/.test(e.message));

  const reg = store.register('racer_01', 'secret1');
  assert.ok(reg.token && reg.token.length >= 32);
  assert.deepEqual(Object.keys(reg.user).sort(), ['id', 'nickname', 'points', 'username']);
  assert.equal(reg.user.username, 'racer_01');
  assert.equal(reg.user.nickname, 'racer_01');

  assert.throws(() => store.register('racer_01', 'secret1'), (e) => e.status === 409 && /已存在/.test(e.message));
  assert.throws(() => store.login('racer_01', 'wrongpass'), (e) => e.status === 401 && /用户名或密码错误/.test(e.message));
  const ok = store.login('racer_01', 'secret1');
  assert.equal(ok.user.id, reg.user.id);
  assert.equal(store.authenticate(ok.token).username, 'racer_01');
  assert.throws(() => store.authenticate('nope'), (e) => e.status === 401);

  const raw = fs.readFileSync(store.file, 'utf8');
  assert.ok(!raw.includes('secret1'), '档案里不得明文保存密码');
});

test('飞艇与星星总产出：五赛道 45★、固定递增定价、新账号 0★ 只拥有免费 Feisar', () => {
  const store = createStore({ file: tmpFile(), trackCount: 1 });
  assert.deepEqual(TRACKS, ['aurora', 'magma', 'neon', 'cryo', 'solar']);
  assert.deepEqual(TRACK_CATALOG.map((t) => t.id), TRACKS);
  assert.deepEqual(SKINS.map((s) => [s.id, s.price]), [
    ['feisar', 0], ['overtone', 4], ['xstarfighter', 8], ['fighter', 13], ['ship03', 19],
  ]);
  const prices = SKINS.map((s) => s.price);
  for (let i = 1; i < prices.length; i++) assert.ok(prices[i] > prices[i - 1], '定价逐艘严格递增');
  assert.equal(prices.reduce((a, b) => a + b, 0), 44, '收费飞艇合计 44★，留 1★ 余量');

  const { user, token } = store.register('pilot_a', 'secret1');
  assert.ok(token);
  const prog = store.progress(user.id);
  // trackCount 参数仅为兼容保留，不再影响产出与定价
  assert.equal(prog.trackCount, 5);
  assert.equal(prog.totalStars, 45);
  assert.equal(prog.maxStarsPerTrack, 9);
  assert.equal(prog.earnedStars, 0);
  assert.equal(prog.balanceStars, 0);
  assert.equal(prog.tracks.length, 5);
  assert.deepEqual(prog.tracks.map((t) => t.track), TRACKS);
  assert.equal(prog.modes.length, 15);
  for (const track of prog.tracks) {
    assert.equal(track.maxStars, 9);
    assert.equal(track.earnedStars, 0);
    assert.deepEqual(track.modes.map((m) => m.mode), ['sprint', 'circuit', 'grandprix']);
    assert.ok(track.modes.every((m) => m.track === track.track && m.stars === 0 && m.bestTotalMs === null));
  }
  assert.deepEqual(prog.modes.slice(0, 3).map((m) => m.mode), ['sprint', 'circuit', 'grandprix']);
  for (const skin of prog.skins) {
    assert.equal(skin.owned, skin.id === 'feisar', `${skin.id} 初始拥有状态`);
    assert.equal(skin.free, skin.id === 'feisar');
    assert.deepEqual(Object.keys(skin).sort(), ['free', 'id', 'name', 'owned', 'price'], '与后端 SkinState 字段一致');
  }
  assert.equal(prog.spentStars, 0);
  assert.equal(prog.skins.find((s) => s.id === 'ship03').price, 19);
  assert.equal(prog.skins.find((s) => s.id === 'ship03').free, false);
  assert.equal(store.priceOf('ship03'), 19);
  assert.equal(store.priceOf('overtone'), 4);
  assert.equal(store.priceOf('unknown'), 0);

  const scaled = createStore({ file: tmpFile('scaled.json'), trackCount: 5 });
  assert.equal(scaled.priceOf('ship03'), 19);
  assert.equal(scaled.progress(user.id).totalStars, 45);

  // 0★ 时兑换：免费 400 / 余额不足 400 / 未知 404
  assert.throws(() => store.unlockSkin(user.id, 'feisar'), (e) => e.status === 400 && /免费/.test(e.message));
  assert.throws(() => store.unlockSkin(user.id, 'overtone'), (e) => e.status === 400 && /星星不足：兑换 Overtone 需要 4 ★，当前可用 0 ★/.test(e.message));
  assert.throws(() => store.unlockSkin(user.id, 'ship03'), (e) => e.status === 400 && /需要 19 ★/.test(e.message));
  assert.throws(() => store.unlockSkin(user.id, 'ghost_ship'), (e) => e.status === 404);
  assert.equal(store.progress(user.id).earnedStars, 0);
});

test('星星兑换飞艇：累计星星解锁、扣减余额、重复/不足拒绝、重启后保留兑换', () => {
  const file = tmpFile();
  const store = createStore({ file });
  const { user } = store.register('pilot_buy', 'secret1');
  // aurora sprint 90s → 3★；neon sprint 103s → 3★；合计 6★，余额 6★
  store.submitScore(user.id, SPRINT_OK);
  store.submitScore(user.id, { ...SPRINT_OK, track: 'neon', totalMs: 103_000, bestLapMs: 103_000 });
  let prog = store.progress(user.id);
  assert.equal(prog.earnedStars, 6);
  assert.equal(prog.spentStars, 0);
  assert.equal(prog.balanceStars, 6);

  // xstarfighter 需要 8★ > 6★ → 400，且不产生副作用
  assert.throws(() => store.unlockSkin(user.id, 'xstarfighter'), (e) => e.status === 400 && /需要 8 ★，当前可用 6 ★/.test(e.message));
  assert.equal(store.progress(user.id).balanceStars, 6);

  // 兑换 Overtone 4★ → 成功，返回最新 progress
  const res = store.unlockSkin(user.id, 'overtone');
  assert.equal(res.ok, true);
  assert.equal(res.skinId, 'overtone');
  assert.equal(res.price, 4);
  assert.equal(res.progress.spentStars, 4);
  assert.equal(res.progress.balanceStars, 2);
  assert.equal(res.progress.skins.find((s) => s.id === 'overtone').owned, true);
  assert.equal(res.progress.skins.find((s) => s.id === 'xstarfighter').owned, false);
  // 重复兑换 → 409
  assert.throws(() => store.unlockSkin(user.id, 'overtone'), (e) => e.status === 409 && /已拥有/.test(e.message));
  // 余额 2★ 不足 8★
  assert.throws(() => store.unlockSkin(user.id, 'xstarfighter'), (e) => e.status === 400 && /当前可用 2 ★/.test(e.message));

  // 再刷 6★（aurora circuit 270s 3★ + aurora grandprix 265s 3★）→ earned 12，balance 8 → 兑换 X-Star 8★
  store.submitScore(user.id, { mode: 'circuit', track: 'aurora', totalMs: 270_000, bestLapMs: 90_000, topSpeedKph: 820, boostCount: 0, collisions: 0 });
  store.submitScore(user.id, { mode: 'grandprix', track: 'aurora', totalMs: 265_000, bestLapMs: 88_000, topSpeedKph: 820, boostCount: 0, collisions: 0 });
  prog = store.progress(user.id);
  assert.equal(prog.earnedStars, 12);
  assert.equal(prog.balanceStars, 8);
  const res2 = store.unlockSkin(user.id, 'xstarfighter');
  assert.equal(res2.price, 8);
  assert.equal(res2.progress.balanceStars, 0);
  assert.equal(res2.progress.earnedStars, 12);
  assert.equal(res2.progress.spentStars, 12);

  // 重启（重新加载档案）后兑换记录保留
  const reopened = createStore({ file });
  const after = reopened.progress(user.id);
  assert.equal(after.earnedStars, 12);
  assert.equal(after.spentStars, 12);
  assert.equal(after.balanceStars, 0);
  assert.deepEqual(after.skins.filter((s) => s.owned).map((s) => s.id), ['feisar', 'overtone', 'xstarfighter']);
});

test('星级阈值按 5 赛道 × 3 赛制与后端 STAR_RULES 完全一致（边界值）', () => {
  const store = createStore({ file: tmpFile() });
  // aurora 保留 v7.2 原始阈值
  assert.deepEqual(STAR_RULES.aurora.sprint, { oneStarMs: 115_000, twoStarMs: 100_000, threeStarMs: 91_000 });
  assert.deepEqual(STAR_RULES.aurora.circuit, { oneStarMs: 345_000, twoStarMs: 298_000, threeStarMs: 270_000 });
  assert.deepEqual(STAR_RULES.aurora.grandprix, { oneStarMs: 336_000, twoStarMs: 293_000, threeStarMs: 265_000 });
  assert.deepEqual(Object.keys(STAR_RULES), TRACKS);
  for (const track of TRACKS) {
    assert.deepEqual(Object.keys(STAR_RULES[track]), ['sprint', 'circuit', 'grandprix']);
    for (const mode of ['sprint', 'circuit', 'grandprix']) {
      const r = STAR_RULES[track][mode];
      assert.ok(r.threeStarMs < r.twoStarMs && r.twoStarMs < r.oneStarMs, `${track}/${mode} 阈值须 3★<2★<1★`);
      assert.equal(store.starsFor(track, mode, r.threeStarMs), 3);
      assert.equal(store.starsFor(track, mode, r.threeStarMs + 1), 2);
      assert.equal(store.starsFor(track, mode, r.twoStarMs), 2);
      assert.equal(store.starsFor(track, mode, r.twoStarMs + 1), 1);
      assert.equal(store.starsFor(track, mode, r.oneStarMs), 1);
      assert.equal(store.starsFor(track, mode, r.oneStarMs + 1), 0);
    }
  }
  // 非 aurora 赛道锚点（与 AchievementService 一致）
  assert.deepEqual(STAR_RULES.neon.sprint, { oneStarMs: 132_000, twoStarMs: 115_000, threeStarMs: 104_000 });
  assert.deepEqual(STAR_RULES.solar.grandprix, { oneStarMs: 300_000, twoStarMs: 262_000, threeStarMs: 237_000 });
  assert.equal(store.starsFor('neon', 'sprint', 103_000), 3);
  assert.equal(store.starsFor('neon', 'sprint', 110_000), 2);
  assert.equal(store.starsFor('solar', 'sprint', 80_000), 3);
  assert.equal(store.starsFor(null, 'sprint', 91_000), 3, '缺省 track 回退 aurora');
  assert.throws(() => store.starsFor('aurora', 'nope', 1), (e) => e.status === 400);
  assert.throws(() => store.starsFor('luna', 'sprint', 1), (e) => e.status === 400);
});

test('成绩校验：拒绝不合理遥测，接受完赛并返回赛道/星级/积分/名次', () => {
  const store = createStore({ file: tmpFile() });
  const { user } = store.register('pilot_b', 'secret1');
  const bare = (patch) => ({ ...SPRINT_OK, ...patch });
  assert.throws(() => store.submitScore(user.id, bare({ mode: 'nope' })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ track: 'luna' })), (e) => e.status === 400 && /非法赛道/.test(e.message));
  assert.throws(() => store.submitScore(user.id, bare({ totalMs: 4_000 })), (e) => e.status === 400 && /5000/.test(e.message));
  assert.throws(() => store.submitScore(user.id, bare({ bestLapMs: 1_000 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ bestLapMs: 95_000 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ mode: 'circuit', totalMs: 200_000, bestLapMs: 70_000 })), (e) => e.status === 400 && /3 圈/.test(e.message));
  assert.throws(() => store.submitScore(user.id, bare({ topSpeedKph: 0 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ topSpeedKph: 2_001 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ boostCount: -1 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, bare({ collisions: 100_001 })), (e) => e.status === 400);
  assert.throws(() => store.submitScore(user.id, { ...SPRINT_OK, totalMs: undefined }), (e) => e.status === 400 && /totalMs/.test(e.message));

  const res = store.submitScore(user.id, SPRINT_OK);
  assert.equal(res.ok, true);
  assert.equal(res.track, 'aurora', '未携带 track 的旧载荷回退 aurora');
  assert.equal(res.mode, 'sprint');
  assert.equal(res.stars, 3);
  assert.equal(res.starsTotal, 3);
  assert.equal(res.balanceStars, 3);
  assert.equal(res.best, 90_000);
  assert.equal(res.bestTotalMs, 90_000);
  assert.equal(res.bestLapMs, 90_000);
  assert.equal(res.rank, 1);
  // sprint: base 150 + (80000-90000)/1000=-10s * 2 = -20 → 130，碰 1 次 -5 → 125
  assert.equal(res.pointsAwarded, 125);
  assert.equal(pointsFor('sprint', 90_000, 1), 125);
  assert.equal(res.recordId, 1);

  // 更慢的第二次成绩：星级按本场评定（2★），个人最佳/累计星星不回退
  const second = store.submitScore(user.id, bare({ totalMs: 98_000, bestLapMs: 98_000 }));
  assert.equal(second.stars, 2);
  assert.equal(second.starsTotal, 3);
  assert.equal(second.best, 90_000);
  assert.equal(second.rank, 1);

  // 另一名用户更快 → 前者名次变为 2，排行榜只保留每人最好成绩
  const { user: u2 } = store.register('pilot_c', 'secret1');
  const faster = store.submitScore(u2.id, bare({ totalMs: 88_000, bestLapMs: 88_000 }));
  assert.equal(faster.rank, 1);
  const board = store.leaderboard('aurora', 'sprint', 20);
  assert.equal(board.length, 2);
  assert.deepEqual(board.map((r) => [r.username, r.totalMs]), [['pilot_c', 88_000], ['pilot_b', 90_000]]);
  assert.equal(board[0].nickname, 'pilot_c');
  assert.equal(board[0].track, 'aurora');
  assert.equal(board[1].bestLapMs, 90_000);
  const third = store.submitScore(user.id, bare({ totalMs: 86_000, bestLapMs: 86_000 }));
  assert.equal(third.rank, 1);
  assert.equal(third.stars, 3);
  assert.equal(store.best(user.id, 'aurora', 'sprint').best, 86_000);
  assert.deepEqual(store.best(user.id, 'aurora', 'circuit'),
    { track: 'aurora', mode: 'circuit', best: null, bestLapMs: null, laps: 3 });
  const prog = store.progress(user.id);
  assert.equal(prog.earnedStars, 3);
  assert.equal(prog.modes.find((m) => m.track === 'aurora' && m.mode === 'sprint').bestTotalMs, 86_000);
  assert.equal(prog.balanceStars, 3);
});

test('排行榜与星星按赛道 × 赛制隔离：同模式不同赛道互不混榜、星星独立累加', () => {
  const store = createStore({ file: tmpFile() });
  const { user: a } = store.register('pilot_x', 'secret1');
  const { user: b } = store.register('pilot_y', 'secret1');

  // aurora sprint 90s（3★）
  store.submitScore(a.id, SPRINT_OK);
  // neon sprint 103s（3★，neon 3★ 阈值 104s）：同赛制不同赛道
  const neon = store.submitScore(a.id, { ...SPRINT_OK, track: 'neon', totalMs: 103_000, bestLapMs: 103_000 });
  assert.equal(neon.track, 'neon');
  assert.equal(neon.stars, 3);
  assert.equal(neon.starsTotal, 6, 'aurora 3★ + neon 3★');
  assert.equal(neon.rank, 1, 'neon 榜单独立名次');
  // b 在 solar sprint 80s（3★）
  const solar = store.submitScore(b.id, { ...SPRINT_OK, track: 'solar', totalMs: 80_000, bestLapMs: 80_000 });
  assert.equal(solar.stars, 3);
  assert.equal(solar.rank, 1);

  // 各赛道榜单只含本赛道；缺省 track → aurora
  assert.deepEqual(store.leaderboard('aurora', 'sprint', 20).map((r) => [r.username, r.totalMs]), [['pilot_x', 90_000]]);
  assert.deepEqual(store.leaderboard('neon', 'sprint', 20).map((r) => [r.username, r.totalMs]), [['pilot_x', 103_000]]);
  assert.deepEqual(store.leaderboard('solar', 'sprint', 20).map((r) => [r.username, r.totalMs]), [['pilot_y', 80_000]]);
  assert.deepEqual(store.leaderboard(null, 'sprint', 20).map((r) => r.username), ['pilot_x'], '缺省赛道 aurora');
  assert.deepEqual(store.leaderboard('magma', 'sprint', 20), []);
  assert.deepEqual(store.leaderboard('neon', 'circuit', 20), [], '同赛道不同赛制互不混合');
  // 同赛道不同赛制
  store.submitScore(a.id, { track: 'neon', mode: 'circuit', totalMs: 320_000, bestLapMs: 106_666, topSpeedKph: 820, boostCount: 0, collisions: 0 });
  const progA = store.progress(a.id);
  const neonTrack = progA.tracks.find((t) => t.track === 'neon');
  // neon circuit 320s：310s < 320s ≤ 343s → 2★
  assert.equal(neonTrack.modes.find((m) => m.mode === 'circuit').stars, 2);
  assert.equal(neonTrack.earnedStars, 5, 'neon sprint 3★ + circuit 2★');
  assert.equal(progA.tracks.find((t) => t.track === 'aurora').earnedStars, 3);
  assert.equal(progA.tracks.find((t) => t.track === 'solar').earnedStars, 0);
  assert.equal(progA.earnedStars, 8);

  // 个人最佳按（赛道, 赛制）隔离
  assert.equal(store.best(a.id, 'neon', 'sprint').best, 103_000);
  assert.equal(store.best(a.id, 'neon', 'sprint').track, 'neon');
  assert.equal(store.best(a.id, 'aurora', 'sprint').best, 90_000);
  assert.equal(store.best(a.id, 'solar', 'sprint').best, null);
  // 成绩明细支持 track/mode 过滤
  assert.equal(store.myRecords(a.id, 'neon', null, 20).length, 2);
  assert.equal(store.myRecords(a.id, 'neon', 'sprint', 20).length, 1);
  assert.equal(store.myRecords(a.id, null, 'sprint', 20).length, 2);
  assert.equal(store.myRecords(a.id, null, null, 20).length, 3);
});

test('档案持久化与旧档迁移：重开保留成绩；v1 无 track 记录自动归入 aurora', () => {
  const file = tmpFile();
  const s1 = createStore({ file });
  const { user, token } = s1.register('pilot_d', 'secret1');
  s1.submitScore(user.id, SPRINT_OK);
  s1.submitScore(user.id, { ...SPRINT_OK, track: 'cryo', totalMs: 89_000, bestLapMs: 89_000 });

  const s2 = createStore({ file });
  assert.equal(s2.authenticate(token).username, 'pilot_d');
  assert.equal(s2.progress(user.id).earnedStars, 6, 'aurora 3★ + cryo 3★');
  assert.equal(s2.leaderboard('aurora', 'sprint', 5)[0].username, 'pilot_d');
  assert.equal(s2.leaderboard('cryo', 'sprint', 5)[0].username, 'pilot_d');
  assert.equal(s2.login('pilot_d', 'secret1').user.id, user.id);

  // 旧档案（v9.0 及更早）：记录无 track 字段
  const legacyFile = tmpFile('legacy.json');
  fs.writeFileSync(legacyFile, JSON.stringify({
    version: 1,
    nextUserId: 2,
    nextRecordId: 2,
    users: [{ id: 1, username: 'old_pilot', nickname: 'old_pilot', points: 100, passwordSalt: '00', passwordHash: '00' }],
    sessions: {},
    records: [{
      id: 1, userId: 1, mode: 'sprint', totalMs: 90_000, bestLapMs: 90_000, laps: 1,
      topSpeedKph: 800, boostCount: 1, collisions: 0, createdAt: new Date().toISOString(),
    }],
  }), 'utf8');
  const legacy = createStore({ file: legacyFile });
  const legacyBoard = legacy.leaderboard('aurora', 'sprint', 10);
  assert.equal(legacyBoard.length, 1);
  assert.equal(legacyBoard[0].track, 'aurora');
  assert.equal(legacy.progress(1).tracks.find((t) => t.track === 'aurora').earnedStars, 3, '旧成绩视为 aurora 并正常评星');
  assert.equal(legacy.progress(1).earnedStars, 3);

  const bad = tmpFile('broken.json');
  fs.writeFileSync(bad, '{not json', 'utf8');
  assert.throws(() => createStore({ file: bad }), /离线档案无法读取/);
});

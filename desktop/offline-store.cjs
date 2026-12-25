'use strict';

// HexRush 独立离线版 · 本地档案与业务规则（v9.1：星星与排行榜按「赛道 × 赛制」隔离）。
// 规则与后端 Java 实现保持一致：
//   backend/src/main/java/com/snowrush/game/AchievementService.java（5 赛道 × 3 赛制星级阈值、飞艇固定定价）
//   backend/src/main/java/com/snowrush/game/GameService.java（成绩校验、积分、按赛道分隔的排行）
//   backend/src/main/java/com/snowrush/game/TrackCatalog.java（五条赛道 id 与显示名）
// 独立离线版与在线/网页版规则一致：新账号只拥有免费 Feisar，其余飞艇须用成就星星兑换（★ 4/8/13/19）。
// 星级评定、个人最佳、本地排行榜与兑换记录均落在本地档案（purchases），离线重启后保留。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MODES = Object.freeze({
  sprint: Object.freeze({ name: '单圈冲刺', laps: 1, parMs: 80_000, basePoints: 150, pointsPerSecond: 2, collisionPenalty: 5 }),
  circuit: Object.freeze({ name: '三圈正赛', laps: 3, parMs: 240_000, basePoints: 350, pointsPerSecond: 1, collisionPenalty: 5 }),
  grandprix: Object.freeze({ name: '极速大奖赛', laps: 3, parMs: 240_000, basePoints: 500, pointsPerSecond: 1, collisionPenalty: 8 }),
});
const MODE_IDS = Object.freeze(Object.keys(MODES));
const DEFAULT_MODE = 'circuit';

// 五条赛道（顺序与 TrackCatalog.IDS / client/src/config.js TRACKS 一致）。
const TRACK_CATALOG = Object.freeze([
  Object.freeze({ id: 'aurora', name: 'AURORA VERTIGO', nameZh: '极光回旋' }),
  Object.freeze({ id: 'magma', name: 'CINDER CALDERA', nameZh: '赤焰火山' }),
  Object.freeze({ id: 'neon', name: 'NEON METROPOLIS', nameZh: '霓虹都会' }),
  Object.freeze({ id: 'cryo', name: 'VERDANT MAW', nameZh: '幽林秘境' }),
  Object.freeze({ id: 'solar', name: 'DUNE EMPIRE', nameZh: '流金沙海' }),
]);
const TRACKS = Object.freeze(TRACK_CATALOG.map((t) => t.id));
const DEFAULT_TRACK = 'aurora';

// 参数顺序对应 1★ / 2★ / 3★ 阈值（毫秒）。与 AchievementService.STAR_RULES 完全一致（5 赛道 × 3 赛制）。
function rule(oneStarMs, twoStarMs, threeStarMs) {
  return Object.freeze({ oneStarMs, twoStarMs, threeStarMs });
}
const STAR_RULES = Object.freeze({
  aurora: Object.freeze({
    sprint: rule(115_000, 100_000, 91_000),
    circuit: rule(345_000, 298_000, 270_000),
    grandprix: rule(336_000, 293_000, 265_000),
  }),
  magma: Object.freeze({
    sprint: rule(105_000, 91_000, 83_000),
    circuit: rule(317_000, 274_000, 248_000),
    grandprix: rule(309_000, 269_000, 243_000),
  }),
  neon: Object.freeze({
    sprint: rule(132_000, 115_000, 104_000),
    circuit: rule(397_000, 343_000, 310_000),
    grandprix: rule(387_000, 337_000, 305_000),
  }),
  cryo: Object.freeze({
    sprint: rule(113_000, 99_000, 90_000),
    circuit: rule(341_000, 295_000, 267_000),
    grandprix: rule(332_000, 290_000, 262_000),
  }),
  solar: Object.freeze({
    sprint: rule(102_000, 89_000, 81_000),
    circuit: rule(308_000, 266_000, 241_000),
    grandprix: rule(300_000, 262_000, 237_000),
  }),
});

// 飞艇固定定价（★）：0 / 4 / 8 / 13 / 19，逐艘严格递增，合计 44 / 45 总产出。
// 顺序与 client/src/ship-catalog.js 的 SHIPS 保持一致。
const SKINS = Object.freeze([
  Object.freeze({ id: 'feisar', name: 'Feisar', price: 0 }),
  Object.freeze({ id: 'overtone', name: 'Overtone', price: 4 }),
  Object.freeze({ id: 'xstarfighter', name: 'X-Star', price: 8 }),
  Object.freeze({ id: 'fighter', name: 'Fighter', price: 13 }),
  Object.freeze({ id: 'ship03', name: 'Ship 03', price: 19 }),
]);
const STARS_PER_MODE = 3;
const MAX_STARS_PER_TRACK = 3 * STARS_PER_MODE; // 9
const TOTAL_STARS = TRACKS.length * MAX_STARS_PER_TRACK; // 45
const LIMITS = Object.freeze({ MIN_TOTAL_MS: 5_000, MAX_TOTAL_MS: 3_600_000, MIN_LAP_MS: 2_000, MAX_BOOST_COUNT: 10_000, MAX_COLLISIONS: 100_000, MAX_SPEED_KPH: 2_000 });

class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'StoreError';
    this.status = status;
  }
}

const badRequest = (message) => new StoreError(400, message);
const unauthorized = (message) => new StoreError(401, message);
const notFound = (message) => new StoreError(404, message);
const conflict = (message) => new StoreError(409, message);

function emptyDb() {
  // version 3：records 带 track 字段；purchases 记录已兑换飞艇（v9.1 起离线与在线一样用星星兑换）。
  // v9.0 及更早的 version 1/2 档案读取时自动迁移：无 track 的成绩归入 aurora；无兑换记录 → 只拥有免费 Feisar。
  return { version: 3, nextUserId: 1, nextRecordId: 1, users: [], sessions: {}, records: [], purchases: [] };
}

function loadDb(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    const db = { ...emptyDb(), ...parsed };
    if (!Array.isArray(db.users)) db.users = [];
    if (!Array.isArray(db.records)) db.records = [];
    if (!Array.isArray(db.purchases)) db.purchases = [];
    // 旧档案中可能记录了无效/重复兑换：规范化为 {userId, skinId, pricePaid}，只保留已知收费皮肤。
    db.purchases = db.purchases
      .filter((p) => p && Number.isInteger(p.userId) && typeof p.skinId === 'string')
      .map((p) => {
        const def = SKINS.find((s) => s.id === p.skinId && s.price > 0);
        if (!def) return null;
        return { userId: p.userId, skinId: def.id, pricePaid: def.price, createdAt: p.createdAt || new Date(0).toISOString() };
      })
      .filter(Boolean);
    const ownedKeys = new Set();
    db.purchases = db.purchases.filter((p) => {
      const key = `${p.userId}:${p.skinId}`;
      if (ownedKeys.has(key)) return false;
      ownedKeys.add(key);
      return true;
    });
    if (!db.sessions || typeof db.sessions !== 'object') db.sessions = {};
    // 旧档案迁移：缺失/非法 track 的成绩统一视为 aurora（当时只有这一条赛道）。
    db.records = db.records.map((r) => {
      const rawTrack = typeof r.track === 'string' ? r.track.trim().toLowerCase() : '';
      const track = Object.prototype.hasOwnProperty.call(STAR_RULES, rawTrack) ? rawTrack : DEFAULT_TRACK;
      return r.track === track ? r : { ...r, track };
    });
    db.version = 3;
    return db;
  } catch (e) {
    if (e && e.code === 'ENOENT') return emptyDb();
    // 损坏的档案不应被静默覆盖：向上抛出让主进程提示用户，避免丢档。
    throw new Error(`离线档案无法读取（${file}）：${e.message}`);
  }
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), 32).toString('hex');
}

function starsForRule(ruleDef, totalMs) {
  if (totalMs <= ruleDef.threeStarMs) return 3;
  if (totalMs <= ruleDef.twoStarMs) return 2;
  if (totalMs <= ruleDef.oneStarMs) return 1;
  return 0;
}

/** 与 GameService.pointsFor 同公式：基础分 + 快于标准用时的每秒加成（有上下限）- 碰撞扣分。 */
function pointsFor(mode, totalMs, collisions) {
  const ruleDef = MODES[mode];
  const savedSeconds = Math.floor((ruleDef.parMs - totalMs) / 1000);
  let bonus = savedSeconds * ruleDef.pointsPerSecond;
  bonus = Math.max(-Math.floor(ruleDef.basePoints / 2), Math.min(500, bonus));
  const penalty = Math.min(200, collisions * ruleDef.collisionPenalty);
  return Math.max(0, ruleDef.basePoints + bonus - penalty);
}

function asNumber(value, field) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  throw badRequest(`字段 ${field} 缺失或不是数字`);
}

function requireMode(mode) {
  if (typeof mode !== 'string' || !Object.prototype.hasOwnProperty.call(MODES, mode)) {
    throw badRequest(`非法竞速赛制: ${mode}`);
  }
  return mode;
}

/** 校验并归一化赛道 id：null/空白回退 aurora（兼容旧客户端与旧档案）；非法值 400。 */
function resolveTrack(rawTrack) {
  if (rawTrack == null) return DEFAULT_TRACK;
  const id = String(rawTrack).trim().toLowerCase();
  if (id === '') return DEFAULT_TRACK;
  if (!Object.prototype.hasOwnProperty.call(STAR_RULES, id)) {
    throw badRequest(`非法赛道: ${rawTrack}（仅支持 ${TRACKS.join('、')}）`);
  }
  return id;
}

function clampLimit(limit) {
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n)) return 20;
  return Math.max(1, Math.min(n, 100));
}

/**
 * 创建离线档案存储。
 * @param {{ file: string, trackCount?: number, now?: () => number }} options
 *   trackCount 仅为兼容旧调用保留（赛道集合固定为五条，不影响星星总产出与定价）。
 */
function createStore({ file, now = () => Date.now() }) {
  if (!file) throw new Error('createStore 需要 file 路径');
  let db = loadDb(file);

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  function publicUser(u) {
    return { id: u.id, username: u.username, nickname: u.nickname, points: u.points };
  }

  function findUserByName(username) {
    return db.users.find((u) => u.username === username) || null;
  }

  function userById(id) {
    return db.users.find((u) => u.id === id) || null;
  }

  function issueToken(userId) {
    const token = crypto.randomBytes(24).toString('hex');
    db.sessions[token] = { userId, createdAt: new Date(now()).toISOString() };
    return token;
  }

  function register(rawUsername, rawPassword, rawNickname) {
    const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
    const password = typeof rawPassword === 'string' ? rawPassword : '';
    if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) throw badRequest('用户名须为 3-32 位字母数字下划线');
    if (password.length < 6 || password.length > 64) throw badRequest('密码长度须为 6-64 位');
    if (findUserByName(username)) throw conflict('用户名已存在');
    const nickname = typeof rawNickname === 'string' && rawNickname.trim()
      ? rawNickname.trim().slice(0, 32) : username;
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: db.nextUserId++, username, nickname, points: 0,
      passwordSalt: salt, passwordHash: hashPassword(password, salt),
      createdAt: new Date(now()).toISOString(),
    };
    db.users.push(user);
    const token = issueToken(user.id);
    persist();
    return { token, user: publicUser(user) };
  }

  function login(rawUsername, rawPassword) {
    const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
    const password = typeof rawPassword === 'string' ? rawPassword : '';
    const user = findUserByName(username);
    if (!user) throw unauthorized('用户名或密码错误');
    const actual = Buffer.from(hashPassword(password, user.passwordSalt), 'hex');
    const expected = Buffer.from(user.passwordHash, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      throw unauthorized('用户名或密码错误');
    }
    const token = issueToken(user.id);
    persist();
    return { token, user: publicUser(user) };
  }

  function authenticate(rawToken) {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    const session = token && db.sessions[token];
    const user = session ? userById(session.userId) : null;
    if (!user) throw unauthorized('请先登录');
    return user;
  }

  /** 某赛道某赛制某场用时对应的星级（0–3）；未知赛道/赛制抛 400。 */
  function starsFor(rawTrack, mode, totalMs) {
    const track = resolveTrack(rawTrack);
    const modeId = requireMode(mode == null ? null : String(mode));
    return starsForRule(STAR_RULES[track][modeId], Number(totalMs));
  }

  /** 皮肤固定价格（★）；未知皮肤返回 0。 */
  function priceOf(skinId) {
    const def = SKINS.find((s) => s.id === skinId);
    return def ? def.price : 0;
  }

  function isBetter(a, b) {
    if (a.totalMs !== b.totalMs) return a.totalMs < b.totalMs;
    if (a.bestLapMs !== b.bestLapMs) return a.bestLapMs < b.bestLapMs;
    return a.id < b.id;
  }

  function bestRecord(userId, track, mode) {
    let best = null;
    for (const r of db.records) {
      if (r.userId !== userId || r.track !== track || r.mode !== mode) continue;
      if (!best || isBetter(r, best)) best = r;
    }
    return best;
  }

  /** 某赛道某赛制下每名用户的最好成绩，按总用时升序；用于排行榜与名次。 */
  function boardRecords(track, mode) {
    const bestByUser = new Map();
    for (const r of db.records) {
      if (r.track !== track || r.mode !== mode) continue;
      const cur = bestByUser.get(r.userId);
      if (!cur || isBetter(r, cur)) bestByUser.set(r.userId, r);
    }
    return Array.from(bestByUser.values()).sort((a, b) => (a.totalMs - b.totalMs)
      || (a.bestLapMs - b.bestLapMs) || (a.id - b.id));
  }

  function publicRow(r) {
    const u = userById(r.userId);
    return {
      id: r.id, userId: r.userId,
      username: u ? u.username : null, nickname: u ? u.nickname : null,
      track: r.track, mode: r.mode, totalMs: r.totalMs, bestLapMs: r.bestLapMs, laps: r.laps,
      topSpeedKph: r.topSpeedKph, boostCount: r.boostCount, collisions: r.collisions,
      createdAt: r.createdAt,
    };
  }

  function progress(userId) {
    const tracks = TRACK_CATALOG.map((def) => {
      const modes = MODE_IDS.map((mode) => {
        const ruleDef = STAR_RULES[def.id][mode];
        const best = bestRecord(userId, def.id, mode);
        const bestTotalMs = best ? best.totalMs : null;
        return {
          track: def.id, mode, label: MODES[mode].name,
          stars: bestTotalMs == null ? 0 : starsForRule(ruleDef, bestTotalMs),
          bestTotalMs,
          oneStarMs: ruleDef.oneStarMs, twoStarMs: ruleDef.twoStarMs, threeStarMs: ruleDef.threeStarMs,
        };
      });
      return {
        track: def.id, name: def.name, nameZh: def.nameZh,
        maxStars: MAX_STARS_PER_TRACK,
        earnedStars: modes.reduce((sum, m) => sum + m.stars, 0),
        modes,
      };
    });
    const modes = tracks.flatMap((t) => t.modes);
    const earnedStars = tracks.reduce((sum, t) => sum + t.earnedStars, 0);
    const purchases = db.purchases.filter((p) => p.userId === userId);
    const purchased = new Map(purchases.map((p) => [p.skinId, p]));
    const spentStars = purchases.reduce((sum, p) => sum + (Number(p.pricePaid) || 0), 0);
    const skins = SKINS.map((def) => ({
      id: def.id, name: def.name, price: def.price,
      free: def.price === 0,
      owned: def.price === 0 || purchased.has(def.id),
    }));
    return {
      trackCount: TRACKS.length,
      maxStarsPerTrack: MAX_STARS_PER_TRACK,
      totalStars: TOTAL_STARS,
      earnedStars, spentStars,
      balanceStars: Math.max(0, earnedStars - spentStars),
      tracks, modes, skins,
      offline: true,
    };
  }

  function submitScore(userId, payload) {
    const user = userById(userId);
    if (!user) throw unauthorized('请先登录');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw badRequest('请求体不能为空');
    const track = resolveTrack(payload.track);
    const mode = requireMode(payload.mode == null ? null : String(payload.mode));
    const ruleDef = MODES[mode];
    const totalMs = Math.round(asNumber(payload.totalMs, 'totalMs'));
    const bestLapMs = Math.round(asNumber(payload.bestLapMs, 'bestLapMs'));
    const topSpeedKph = Math.round(asNumber(payload.topSpeedKph, 'topSpeedKph'));
    const boostCount = Math.round(asNumber(payload.boostCount, 'boostCount'));
    const collisions = Math.round(asNumber(payload.collisions, 'collisions'));

    if (totalMs < LIMITS.MIN_TOTAL_MS || totalMs > LIMITS.MAX_TOTAL_MS) {
      throw badRequest(`totalMs 须在 ${LIMITS.MIN_TOTAL_MS}..${LIMITS.MAX_TOTAL_MS}（仅接受完赛成绩）`);
    }
    if (bestLapMs < LIMITS.MIN_LAP_MS || bestLapMs > totalMs) throw badRequest('bestLapMs 须在 2000..totalMs');
    if (bestLapMs * ruleDef.laps > totalMs) throw badRequest(`最快单圈与总用时矛盾：该赛制应为 ${ruleDef.laps} 圈`);
    if (topSpeedKph < 1 || topSpeedKph > LIMITS.MAX_SPEED_KPH) throw badRequest('topSpeedKph 须在 1..2000');
    if (boostCount < 0 || boostCount > LIMITS.MAX_BOOST_COUNT) throw badRequest('boostCount 须在 0..10000');
    if (collisions < 0 || collisions > LIMITS.MAX_COLLISIONS) throw badRequest('collisions 须在 0..100000');

    const record = {
      id: db.nextRecordId++, userId, track, mode, totalMs, bestLapMs, laps: ruleDef.laps,
      topSpeedKph, boostCount, collisions, createdAt: new Date(now()).toISOString(),
    };
    db.records.push(record);
    const pointsAwarded = pointsFor(mode, totalMs, collisions);
    user.points += pointsAwarded;

    const best = bestRecord(userId, track, mode);
    const board = boardRecords(track, mode);
    const rank = board.findIndex((r) => r.userId === userId) + 1;
    const stars = starsForRule(STAR_RULES[track][mode], totalMs);
    const prog = progress(userId);
    persist();
    return {
      ok: true, recordId: record.id, track, mode, stars,
      starsTotal: prog.earnedStars, balanceStars: prog.balanceStars,
      best: best.totalMs, bestTotalMs: best.totalMs, bestLapMs: best.bestLapMs,
      rank, pointsAwarded,
    };
  }

  /** 某赛道某赛制排行榜（缺省 track=aurora、mode=circuit）。 */
  function leaderboard(rawTrack, rawMode, rawLimit) {
    const track = resolveTrack(rawTrack);
    const mode = rawMode == null || rawMode === '' ? DEFAULT_MODE : requireMode(String(rawMode));
    const limit = clampLimit(rawLimit == null ? 20 : rawLimit);
    return boardRecords(track, mode).slice(0, limit).map(publicRow);
  }

  /** 某用户某赛道某赛制的个人最佳；无记录时 best/bestLapMs 为 null。 */
  function best(userId, rawTrack, rawMode) {
    const track = resolveTrack(rawTrack);
    const mode = requireMode(rawMode == null ? '' : String(rawMode));
    const record = bestRecord(userId, track, mode);
    return record
      ? { track, mode, best: record.totalMs, bestLapMs: record.bestLapMs, laps: record.laps }
      : { track, mode, best: null, bestLapMs: null, laps: MODES[mode].laps };
  }

  /** 用户成绩明细：track/mode 为空白表示不过滤；最新提交在前。 */
  function myRecords(userId, rawTrack, rawMode, rawLimit) {
    const track = rawTrack == null || String(rawTrack).trim() === '' ? null : resolveTrack(rawTrack);
    const mode = rawMode == null || String(rawMode).trim() === '' ? null : requireMode(String(rawMode));
    const limit = clampLimit(rawLimit == null ? 20 : rawLimit);
    return db.records
      .filter((r) => r.userId === userId && (track == null || r.track === track) && (mode == null || r.mode === mode))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map(publicRow);
  }

  /**
   * 用成就星星兑换皮肤（与后端 AchievementService.unlockSkin 同规则、同错误码/文案）：
   * 未知皮肤 404；免费皮肤 400；已拥有 409；余额不足 400；成功写入 purchases 并返回最新 progress。
   */
  function unlockSkin(userId, rawSkinId) {
    const user = userById(userId);
    if (!user) throw unauthorized('请先登录');
    const id = typeof rawSkinId === 'string' ? rawSkinId.trim().toLowerCase() : '';
    const def = SKINS.find((s) => s.id === id);
    if (!def) throw notFound(`未知皮肤: ${rawSkinId}`);
    if (def.price === 0) throw badRequest('该皮肤免费，无需兑换');
    const before = progress(userId);
    if (before.skins.some((s) => s.id === id && s.owned)) throw conflict(`已拥有该皮肤: ${def.name}`);
    if (before.balanceStars < def.price) {
      throw badRequest(`星星不足：兑换 ${def.name} 需要 ${def.price} ★，当前可用 ${before.balanceStars} ★`);
    }
    db.purchases.push({ userId, skinId: id, pricePaid: def.price, createdAt: new Date(now()).toISOString() });
    persist();
    return { ok: true, skinId: id, name: def.name, price: def.price, progress: progress(userId) };
  }

  return {
    file, trackCount: TRACKS.length,
    register, login, authenticate, starsFor, priceOf, progress,
    submitScore, leaderboard, best, myRecords, unlockSkin,
    stats: () => ({ users: db.users.length, records: db.records.length }),
  };
}

module.exports = {
  createStore, StoreError,
  MODES, MODE_IDS, STAR_RULES, SKINS, TRACKS, TRACK_CATALOG, DEFAULT_TRACK, DEFAULT_MODE,
  STARS_PER_MODE, MAX_STARS_PER_TRACK, TOTAL_STARS, LIMITS,
  starsForRule, pointsFor,
};

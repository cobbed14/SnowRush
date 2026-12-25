// REST API 客户端：登录/注册、配对、竞速排行榜与个人最佳。
// 仅前端本地预览时降级到演示数据；正式运行由 Spring Boot 提供真实接口。
import { CONFIG, deriveEndpoints, desktopRuntime, resolveTrackId } from '../config.js';

const OFFLINE_TOKEN_KEY = 'snow_rush_token';
const OFFLINE_USER_KEY = 'snow_rush_user';

function isOnlineDesktop() {
  const rt = desktopRuntime();
  return !!(rt && rt.mode === 'online');
}

/** v7.6：在线桌面模式的令牌按服务器隔离（serverKey 由主进程按服务器地址哈希生成）；离线/网页保持原键。 */
function storageKeys() {
  const rt = desktopRuntime();
  if (rt && rt.mode === 'online') {
    const suffix = `@online:${rt.serverKey || 'server'}`;
    return { token: `snow_rush_token${suffix}`, user: `snow_rush_user${suffix}` };
  }
  return { token: OFFLINE_TOKEN_KEY, user: OFFLINE_USER_KEY };
}

let endpoints = deriveEndpoints();

export function getEndpoints() {
  return endpoints;
}

export function setEndpoints(e) {
  endpoints = e;
}

export function getToken() {
  return localStorage.getItem(storageKeys().token) || '';
}

export function setToken(t) {
  const key = storageKeys().token;
  if (t) localStorage.setItem(key, t);
  else localStorage.removeItem(key);
}

export function getUser() {
  try {
    return JSON.parse(localStorage.getItem(storageKeys().user) || 'null');
  } catch (e) {
    return null;
  }
}

export function setUser(u) {
  const key = storageKeys().user;
  if (u) localStorage.setItem(key, JSON.stringify(u));
  else localStorage.removeItem(key);
}

/**
 * 统一请求封装。
 * mock 默认 true：后端未启动/未部署（网络错误或 404/500/502/503）时降级到演示数据，仅用于本地联调；
 * 成绩提交、成就与商店接口必须传 mock:false —— 写操作或资产相关请求绝不能伪造成功。
 */
async function request(path, { method = 'GET', body, auth = false, mock = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    const t = getToken();
    if (t) headers['Authorization'] = `Bearer ${t}`;
  }
  const url = `${endpoints.apiBase}${path}`;
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    // 网络错误（后端未启动）→ 仅网页/离线只读演示接口降级 mock；在线桌面模式绝不伪造线上榜
    if (mock && !isOnlineDesktop()) return mockRequest(path, { method, body });
    throw new Error(isOnlineDesktop() ? '无法连接联机服务器，请确认房主已启动后端且与本机处于同一网络' : '无法连接后端服务，请确认服务已启动');
  }
  if (!res.ok) {
    // 404/500/502/503 等：后端未部署或未启动（preview/dev 代理常见）→ 只读演示接口降级 mock
    if (mock && !isOnlineDesktop() && (res.status === 404 || res.status === 500 || res.status === 502 || res.status === 503)) {
      return mockRequest(path, { method, body });
    }
    const text = await res.text().catch(() => '');
    let message = '';
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.message === 'string') message = parsed.message;
    } catch (e) { /* 非 JSON 错误体，退回 HTTP 状态文案 */ }
    if (!message) message = `HTTP ${res.status}: ${text.slice(0, 120)}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ---- 业务接口 ----

export async function login(username, password) {
  const data = await request('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  setToken(data.token);
  setUser(data.user);
  return data;
}

export async function register(username, password) {
  const data = await request('/api/auth/register', {
    method: 'POST',
    body: { username, password },
  });
  setToken(data.token);
  setUser(data.user);
  return data;
}

export async function pair() {
  // 配对：返回 4 位码 + 控制器页 URL + 过期时间
  const data = await request('/api/pair', { method: 'POST', auth: true });
  return data;
}

/** v9.1：某赛道某赛制的排行榜：GET /api/leaderboard?track=&mode=，统一返回 {track, mode, entries}。 */
export async function getLeaderboard(track, mode) {
  const t = resolveTrackId(track);
  const m = mode || 'circuit';
  const q = `track=${encodeURIComponent(t)}&mode=${encodeURIComponent(m)}`;
  const data = await request(`/api/leaderboard?${q}`);
  // 后端与 mock 的返回结构不同：后端返回数组，mock 返回 {entries}；统一成 {track, mode, entries}
  if (Array.isArray(data)) return { track: t, mode: m, entries: data };
  return { track: data.track || t, mode: data.mode || m, entries: Array.isArray(data.entries) ? data.entries : [] };
}

/** v9.1：某赛道某赛制的个人最佳：GET /api/best?track=&mode=。 */
export async function getPersonalBest(track, mode) {
  const t = resolveTrackId(track);
  const m = mode || 'circuit';
  const q = `track=${encodeURIComponent(t)}&mode=${encodeURIComponent(m)}`;
  return request(`/api/best?${q}`, { auth: true });
}

// ---- v7.2：单机成绩提交、成就星星与皮肤商店（写操作/资产接口禁止 mock 降级）----

/** 提交一场已完赛成绩：POST /api/scores（payload 须带 track），返回 {ok, recordId, track, mode, rank, best, bestLapMs, pointsAwarded, stars, starsTotal, balanceStars}。 */
export async function submitScore(payload) {
  return request('/api/scores', { method: 'POST', body: payload, auth: true, mock: false });
}

/** 五条赛道 × 三种赛制的星级、阈值、个人最佳与星星余额：GET /api/achievements。 */
export async function getAchievements() {
  return request('/api/achievements', { auth: true, mock: false });
}

/** 皮肤商店状态（价格 / 免费 / 已拥有 / 余额）：GET /api/shop。 */
export async function getShop() {
  return request('/api/shop', { auth: true, mock: false });
}

/** 用成就星星兑换皮肤：POST /api/shop/unlock，返回 {ok, skinId, name, price, progress}。 */
export async function unlockSkin(skinId) {
  return request('/api/shop/unlock', { method: 'POST', body: { skinId }, auth: true, mock: false });
}

// ---- 本地 mock（后端未就绪时的降级，供联调）----
// 注意：仅联调用，不作为最终实现。
async function mockRequest(path, { method, body }) {
  await new Promise((r) => setTimeout(r, 120));
  if (path === '/api/auth/login' || path === '/api/auth/register') {
    const u = body?.username || 'guest';
    return {
      token: `mock-token-${Date.now()}`,
      user: { id: 1, username: u },
    };
  }
  if (path === '/api/pair') {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    return {
      code,
      controllerUrl: `${location.origin}/controller?code=${code}`,
      expiresAt: Date.now() + 10 * 60 * 1000,
    };
  }
  if (path.startsWith('/api/leaderboard')) {
    const params = new URLSearchParams(path.split('?')[1] || '');
    const mode = params.get('mode') || 'circuit';
    const track = params.get('track') || 'aurora';
    return {
      track,
      mode,
      entries: [
        { track, username: 'NEON_01', totalMs: 198450, bestLapMs: 64120, topSpeedKph: 946 },
        { track, username: 'APEX_R', totalMs: 205310, bestLapMs: 66280, topSpeedKph: 921 },
        { track, username: 'GLIDER', totalMs: 213880, bestLapMs: 68940, topSpeedKph: 905 },
      ],
    };
  }
  if (path.startsWith('/api/best')) {
    const params = new URLSearchParams(path.split('?')[1] || '');
    const mode = params.get('mode') || 'circuit';
    const track = params.get('track') || 'aurora';
    return { track, mode, best: null, bestLapMs: null };
  }
  return {};
}

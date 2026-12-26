// HexRush 入口：登录 → 大厅 → 手机配对 → 装载 HexGL → 竞速 → 结算上传。
import './styles.css';
import { CONFIG, TRACKS, resolveTrackId, getModeConfig } from './config.js';
import { InputManager } from './input/input.js';
import { UI } from './ui/ui.js';
import { NetClient } from './net/ws.js';
import { buildScorePayload } from './race.js';
import { getShip, normalizeShipId } from './ship-catalog.js';
import * as api from './net/api.js';

const SHIP_STORAGE_KEY = 'hexrush.ship';

// v9.0.1 首屏等待上限：在线后端不可达时不再无限等待（旧实现三批只读请求串行，最长可等 60 秒以上，页面只剩深色空屏）。
const LOBBY_BOOT_TIMEOUT_MS = 2500;

/** 给只读首屏请求加总时限：超时先按降级值渲染大厅，迟到的响应仍会回填到对象（不阻塞首屏）。 */
function withinBootTimeout(promise, fallback, ms = LOBBY_BOOT_TIMEOUT_MS) {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

const ZERO_INPUT = { steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 };
const ACTIVE_STATES = new Set(['countdown', 'racing', 'paused']);

class App {
  constructor() {
    this.root = document.getElementById('app');
    this.input = new InputManager();
    this.ui = new UI(this.root);
    this.frame = null;
    this.frameReady = false;
    this._frameLoaded = false;
    this._booting = false;
    this._pendingStart = null;
    this._inputAttached = false;
    this.net = null;
    this.modeKey = null;
    this.mode = null;
    this.shipId = this._loadShipId();
    this.raceState = 'idle'; // idle | loading | countdown | racing | paused | finished
    this.paused = false;
    this._prePauseState = 'racing';
    this._finishing = false;
    this._lastPayload = null;
    this._rafId = 0;
    this._pairStatusFn = null;
    this._lastCollisionCount = 0;
    this._lastItemNoticeSeq = 0;
    this._lastRaceStateAt = 0;
    this._raceStateArmedAt = 0;
    let savedTrack = '';
    try { savedTrack = localStorage.getItem('hexrush.track') || ''; } catch (e) { /* storage may be blocked */ }
    this.trackId = resolveTrackId(new URLSearchParams(location.search).get('track') || savedTrack);

    this.ui.onLogout = () => this._logout();
    this.ui.onPause = () => this._togglePause();
    this.ui.onUseItem = () => this._useItem();
    window.addEventListener('message', (event) => this._onFrameMessage(event));
  }

  // ------------------------------ 飞船选择（仅外观） ------------------------------
  _loadShipId() {
    // v9.1：离线与在线/网页统一——新账号 0★ 只拥有免费的 Feisar，其余飞艇须用成就星星兑换。
    // 不再给离线桌面版默认 Ship 03：已有解锁记录的用户仍从 localStorage 恢复上次座驾。
    const fallback = 'feisar';
    try { return normalizeShipId(localStorage.getItem(SHIP_STORAGE_KEY) || fallback); } catch (e) { return fallback; }
  }

  _setShipId(id) {
    this.shipId = normalizeShipId(id);
    try { localStorage.setItem(SHIP_STORAGE_KEY, this.shipId); } catch (e) { /* private mode */ }
  }

  start() {
    if (api.getToken()) {
      // 先给启动过渡画面，再异步拉取大厅数据（旧登录态 + 联机服务器不可达时不再长时间黑屏）
      this.ui.showBooting();
      this._enterLobby();
    } else {
      this._showLogin();
    }
  }

  // ------------------------------ 账号与大厅 ------------------------------
  _showLogin() {
    this.ui.hideModal();
    this.ui.showLogin(async (mode, username, password) => {
      if (mode === 'login') await api.login(username, password);
      else await api.register(username, password);
      await this._enterLobby();
    });
  }

  async _enterLobby() {
    this._stopHostLoop();
    this.inRace = false;
    this.ui.hideModal();
    if (this.frame) this.frame.classList.remove('is-live');
    this._abortEngine();
    this.input.detach();
    this._inputAttached = false;
    this.raceState = 'idle';
    this.modeKey = null;
    this.mode = null;
    this.paused = false;

    const modes = CONFIG.modes;
    const keys = Object.keys(modes);
    // v9.1：排行榜与个人最佳按「赛道 × 赛制」独立。预置 5 × 3 全量结构，再并行拉取；
    // 整体受首屏等待上限约束：服务器不可达时最多等 LOBBY_BOOT_TIMEOUT_MS，其余保持空榜/无最佳。
    const trackIds = TRACKS.map((t) => t.id);
    const leaderboards = {};
    const personalBest = {};
    for (const tid of trackIds) {
      leaderboards[tid] = {};
      personalBest[tid] = {};
      for (const key of keys) {
        leaderboards[tid][key] = { track: tid, mode: key, entries: [] };
        personalBest[tid][key] = { track: tid, mode: key, best: null };
      }
    }
    await withinBootTimeout(Promise.all(trackIds.flatMap((tid) => keys.map(async (key) => {
      const [leaderboard, best] = await Promise.all([
        api.getLeaderboard(tid, key).catch(() => null),
        api.getPersonalBest(tid, key).catch(() => ({ track: tid, mode: key, best: null })),
      ]);
      if (leaderboard) leaderboards[tid][key] = leaderboard;
      if (best) personalBest[tid][key] = best;
    }))), null);
    // v7.2：成就星星与皮肤商店状态（后端未升级/不可达时降级为 null，选船保持旧行为；成绩提交仍会如实报错）
    const [achievements, shop] = await withinBootTimeout(Promise.all([
      api.getAchievements().catch(() => null),
      api.getShop().catch(() => null),
    ]), [null, null]);
    this.achievements = achievements;
    this.shop = shop;
    this._syncOwnedShip(shop);
    this.ui.showLobby({
      user: api.getUser(),
      modes,
      leaderboards,
      personalBest,
      tracks: TRACKS,
      trackId: this.trackId,
      onTrack: (id) => this._switchTrack(id),
      achievements,
      shop,
      onPick: (key) => this._requestRace(key),
      onPair: () => this._startPair(),
      selectedShipId: this.shipId,
      onSelectShip: (id) => this._setShipId(id),
      onUnlockShip: (id) => this._unlockShip(id),
    });
  }

  /** 单人端大厅切换赛道：未开赛时允许，重置 iframe 让下一局加载新赛道包。 */
  _switchTrack(id) {
    const next = resolveTrackId(id);
    if (this.inRace || next === this.trackId) return;
    this.trackId = next;
    try { localStorage.setItem('hexrush.track', next); } catch (e) { /* ignore */ }
    this._disposeFrame();
    this._enterLobby();
  }

  _disposeFrame() {
    this._abortEngine();
    this.frameReady = false;
    this._frameLoaded = false;
    this._booting = false;
    this._pendingStart = null;
    if (this.frame) {
      this.frame.remove();
      this.frame = null;
    }
  }

  /** 本地记住的座驾若已不再拥有（例如换账号登录），回退到免费原厂艇 Feisar。 */
  _syncOwnedShip(shop) {
    if (!shop || !Array.isArray(shop.skins)) return;
    const st = shop.skins.find((s) => s.id === this.shipId);
    if (st && !st.owned) this._setShipId('feisar');
  }

  /** 用成就星星兑换皮肤；成功后自动换装并刷新大厅选船坞与星星钱包。 */
  async _unlockShip(skinId) {
    if (this._unlocking) return;
    this._unlocking = true;
    const id = normalizeShipId(skinId);
    try {
      const res = await api.unlockSkin(id);
      if (res?.progress) {
        this.shop = res.progress;
        this.achievements = { ...(this.achievements || {}), ...res.progress };
      }
      this._setShipId(id);
      this.ui.updateShopDock(this.shop, id);
      this.ui.updateStarWallet(this.shop);
      this.ui.toast(`已兑换 ${getShip(id).name} · 消耗 ${res.price} ★ · 剩余 ${this.shop?.balanceStars ?? 0} ★`, 'ok', 2800);
    } catch (e) {
      this.ui.toast(`兑换失败：${e.message || '未知错误'}`, 'error', 3400);
    } finally {
      this._unlocking = false;
    }
  }

  /** 成绩提交成功后，把本场（赛道, 赛制）的星级/余额同步到内存中的成就与商店快照（大厅下次进入会重新拉取）。 */
  _applyStarProgress(info) {
    if (!info || info.starsTotal == null) return;
    const track = info.track || this.trackId || 'aurora';
    const patch = { earnedStars: info.starsTotal, balanceStars: info.balanceStars ?? info.starsTotal };
    const merge = (prog) => {
      if (!prog) return prog;
      if (!Array.isArray(prog.modes)) return { ...prog, ...patch };
      // 只更新本场（track, mode）那一格，其余赛道/赛制保持不变（赛道层级互相独立）
      const modes = prog.modes.map((m) => {
        if ((m.track || 'aurora') !== track || m.mode !== info.mode) return m;
        const best = m.bestTotalMs == null ? info.bestTotalMs ?? info.best : Math.min(m.bestTotalMs, info.bestTotalMs ?? info.best);
        return { ...m, stars: Math.max(m.stars || 0, info.stars || 0), bestTotalMs: best };
      });
      const tracks = Array.isArray(prog.tracks)
        ? prog.tracks.map((t) => {
          if (t.track !== track) return t;
          const tModes = modes.filter((m) => (m.track || 'aurora') === track);
          return { ...t, modes: tModes, earnedStars: tModes.reduce((sum, m) => sum + (m.stars || 0), 0) };
        })
        : prog.tracks;
      return { ...prog, ...patch, modes, tracks };
    };
    if (this.shop) this.shop = merge(this.shop);
    if (this.achievements) this.achievements = merge(this.achievements);
  }

  _logout() {
    api.setToken(null);
    api.setUser(null);
    this._closeNet();
    this._stopHostLoop();
    this.inRace = false;
    this.input.detach();
    this._inputAttached = false;
    this._abortEngine();
    if (this.frame) this.frame.classList.remove('is-live');
    this.mode = null;
    this.modeKey = null;
    this.ui.hideModal();
    this._showLogin();
  }

  // ------------------------------ 手机配对与网关 ------------------------------
  async _startPair() {
    if (this.inRace) return;
    let pairInfo;
    try {
      pairInfo = await api.pair();
    } catch (e) {
      this.ui.toast(`配对请求失败：${e.message}`, 'error', 3800);
      return;
    }
    this._closeNet();
    this.net = new NetClient(
      (msg) => this._onNetMessage(msg),
      (status) => this._onNetStatus(status),
    );
    this._pairStatusFn = null;
    await this.ui.showPair({
      code: pairInfo.code,
      controllerUrl: pairInfo.controllerUrl,
      onStatus: (fn) => { this._pairStatusFn = fn; },
      onBack: () => this._enterLobby(),
    });
    try {
      this.net.connect({ role: 'player', code: pairInfo.code });
    } catch (e) {
      this._pairStatusFn?.('无法创建 WebSocket 连接', 'err');
    }
  }

  _onNetStatus(status) {
    if (status === 'connecting') {
      this._pairStatusFn?.('正在连接竞速网关…');
    } else if (status === 'open') {
      if (!this.net?.paired) this._pairStatusFn?.('网关已连接，等待手机手柄扫描二维码…');
    } else if (status === 'paired') {
      this._gatewayDropNotified = false;
      this.input.setMobileConnected(true);
      this._pairStatusFn?.('手机手柄已连接 ✓ 可以返回大厅选择赛制', 'ok');
      this.ui.toast('手机手柄已连接 · 陀螺仪转向 / 按键漂移', 'ok');
    } else if (status === 'reconnecting') {
      this.input.setMobileConnected(false);
      this._pairStatusFn?.('网关连接中断，正在自动重连…', 'err');
    } else if (status === 'closed') {
      this.input.setMobileConnected(false);
      this._pairStatusFn?.('网关连接中断，正在自动重连…', 'err');
      if (this.inRace && !this._gatewayDropNotified) {
        this._gatewayDropNotified = true;
        this.ui.toast('手机网关暂时抖动，正在自动重连；键盘仍可继续比赛', 'error', 3600);
      }
    }
  }

  _onNetMessage(msg) {
    if (msg.type === 'input') {
      this.input.applyMobileInput(msg);
    } else if (msg.type === 'event') {
      this.input.applyMobileEvent(msg);
    } else if (msg.type === 'error') {
      this.ui.toast(`网关：${msg.message || '未知错误'}`, 'error', 3200);
    }
  }

  _closeNet() {
    if (this.net) this.net.close();
    this.net = null;
    this.input.setMobileConnected(false);
  }

  // ------------------------------ HexGL iframe ------------------------------
  _ensureFrame() {
    if (this.frame) return;
    const frame = document.createElement('iframe');
    frame.id = 'race-frame';
    frame.title = 'HexGL racing runtime';
    frame.allow = 'autoplay';
    frame.addEventListener('load', () => {
      this._frameLoaded = true;
      this._bootEngine();
    });
    frame.src = `${CONFIG.engine.page}?v=8&track=${encodeURIComponent(this.trackId)}`;
    document.body.appendChild(frame);
    this.frame = frame;
  }

  _postFrame(message) {
    if (!this.frame || !this.frame.contentWindow) return;
    this.frame.contentWindow.postMessage({ source: 'hexrush-host', ...message }, '*');
  }

  _bootEngine() {
    if (this.frameReady || this._booting || !this._frameLoaded) return;
    this._booting = true;
    const fromQuery = Number(new URLSearchParams(location.search).get('quality'));
    const quality = Number.isFinite(fromQuery) && fromQuery >= 0 ? fromQuery : CONFIG.engine.quality;
    this._postFrame({ type: 'boot', quality, shipId: this.shipId, trackId: this.trackId });
  }

  _abortEngine() {
    if (this.frame && this.frameReady) this._postFrame({ type: 'abort' });
  }

  _requestRace(modeKey) {
    this.modeKey = modeKey;
    this.mode = getModeConfig(modeKey);
    this.paused = false;
    this._finishing = false;
    this.raceState = 'loading';
    this.ui.showLoading({ modeKey, mode: this.mode, percent: this.frameReady ? 100 : 0, ship: getShip(this.shipId) });
    this._ensureFrame();
    this.frame.classList.add('is-live');
    if (this.frameReady) {
      this._launchEngine();
    } else {
      this._pendingStart = modeKey;
      if (this._frameLoaded) this._bootEngine();
    }
  }

  _launchEngine() {
    if (!this.mode || !this.frameReady) return;
    this.ui.hideModal();
    this.ui.showHUD(this.mode, getShip(this.shipId), this.trackId);
    this.paused = false;
    this._finishing = false;
    this.raceState = 'countdown';
    this._lastPayload = null;
    this._lastCollisionCount = 0;
    this._lastRaceStateAt = 0;
    this._raceStateArmedAt = performance.now() + 180;
    this._lastItemNoticeSeq = 0;
    this.inRace = true;
    if (!this._inputAttached) {
      this.input.attach();
      this._inputAttached = true;
    }
    // v7.4: 单机发车携带训练幽灵船标记，供实时地图与 3D 场景展示各飞船位置。
    this._postFrame({ type: 'start', config: { laps: this.mode.laps, difficulty: this.mode.difficulty, shipId: normalizeShipId(this.shipId), ghosts: true } });
    this.ui.updateHUD({ mobileActive: this.input.isMobileActive(), wsConnected: !!this.net?.paired });
    this._startHostLoop();
  }

  _onFrameMessage(event) {
    if (!this.frame || event.source !== this.frame.contentWindow) return;
    const msg = event.data;
    if (!msg || msg.source !== 'hexgl-frame') return;
    if (msg.type === 'loading') {
      if (this.mode && this.raceState === 'loading') this.ui.updateLoading(Number(msg.data?.percent) || 0);
      return;
    }
    if (msg.type === 'ready') {
      this._booting = false;
      this.frameReady = true;
      if (this._pendingStart && this.modeKey) {
        const modeKey = this._pendingStart;
        this._pendingStart = null;
        if (modeKey === this.modeKey) this._launchEngine();
      }
      return;
    }
    if (msg.type === 'error') {
      this._failEngine(msg.data?.message || 'HexGL 引擎无法启动');
      return;
    }
    if (msg.type === 'telemetry') {
      const telemetry = msg.data || {};
      if (this.inRace) {
        if (!this.paused && telemetry.phase === 'racing' && this.raceState === 'countdown') this.raceState = 'racing';
        this.ui.updateHUD({
          mobileActive: this.input.isMobileActive(),
          wsConnected: !!this.net?.paired,
          dnf: telemetry.phase === 'finishing' && telemetry.shieldRatio === 0,
          telemetry,
        });
        this._relayRaceState(telemetry);
      }
      this._lastTelemetry = telemetry;
      return;
    }
    if (msg.type === 'finish') {
      if (this._finishing) return;
      this._finishing = true;
      this.raceState = 'finished';
      this._finishRace(msg.data || {});
    }
  }

  _failEngine(message) {
    this._booting = false;
    this.frameReady = false;
    this._pendingStart = null;
    console.error('[HexRush] engine error:', message);
    this.ui.toast(`${message}。请确认浏览器已启用 WebGL / 硬件加速。`, 'error', 5200);
    if (this.frame) {
      this.frame.remove();
      this.frame = null;
      this._frameLoaded = false;
    }
    if (this.inRace || this.raceState === 'loading') {
      this._stopHostLoop();
      this.inRace = false;
      this.raceState = 'idle';
      this.input.detach();
      this._inputAttached = false;
      if (api.getToken()) {
        this.ui.showBooting();
        this._enterLobby();
      } else this._showLogin();
    }
  }

  // ------------------------------ 本地输入循环 ------------------------------
  _startHostLoop() {
    this._stopHostLoop();
    const tick = () => {
      if (!this.inRace) return;
      const events = this.input.events;
      if (events.restart && ['countdown', 'racing', 'paused', 'finished'].includes(this.raceState)) {
        this.input.endFrame();
        this._restartRace();
        return;
      }
      if (events.pauseToggle) this._togglePause();
      if (events.itemUse && !this.paused && ['countdown', 'racing'].includes(this.raceState)) this._useItem();
      let state;
      if (this.paused || this.raceState !== 'countdown' && this.raceState !== 'racing') {
        state = ZERO_INPUT;
      } else {
        state = this.input.getState();
      }
      // 倒计时期间也允许把转向/推进状态送给孩子帧，HexGL 在 GO 前不会应用。
      if (!this.paused && this.raceState === 'countdown') state = this.input.getState();
      this._postFrame({ type: 'input', ...state });
      this.ui.updateHUD({ mobileActive: this.input.isMobileActive(), wsConnected: !!this.net?.paired });
      this.input.endFrame();
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  _stopHostLoop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = 0;
  }

  /** v10：请求引擎释放当前持有的道具（氮气 / 导弹 / 地雷 / 护盾）。 */
  _useItem() {
    if (!this.inRace || !this.frameReady || this.paused) return;
    this._postFrame({ type: 'use-item' });
  }

  /** 把遥测按 10Hz 同步到手机；碰撞计数上升沿立即发一帧撞击脉冲。 */
  _relayRaceState(telemetry) {
    const now = performance.now();
    const collisions = Math.max(0, Math.round(Number(telemetry.collisions) || 0));
    if (now < this._raceStateArmedAt) {
      this._lastCollisionCount = collisions;
      return;
    }
    const impact = collisions > this._lastCollisionCount;
    this._lastCollisionCount = collisions;
    if (!impact && now - this._lastRaceStateAt < 100) return;
    if (!this.net || !this.net.paired) return;
    const intensity = impact ? Math.max(0.25, Math.min(1, Number(telemetry.speedRatio) || 0)) : 0;
    const sent = this.net.sendRaceState({
      phase: telemetry.phase === 'countdown' ? 'countdown' : telemetry.phase === 'paused' ? 'paused' : telemetry.phase === 'finishing' ? 'finished' : 'racing',
      lap: telemetry.lap,
      maxLaps: telemetry.maxLaps,
      speed: telemetry.speed,
      shield: telemetry.shield,
      driftActive: telemetry.drifting,
      driftCharge: telemetry.driftCharge,
      impact,
      impactId: collisions,
      intensity,
    });
    if (sent) this._lastRaceStateAt = now;
  }

  _togglePause() {
    if (!this.inRace || !ACTIVE_STATES.has(this.raceState)) return;
    if (!this.paused) {
      this._prePauseState = this.raceState === 'paused' ? 'racing' : this.raceState;
      this.paused = true;
      this.raceState = 'paused';
      this._postFrame({ type: 'pause', paused: true });
      this.ui.showPause({
        onResume: () => this._resumeRace(),
        onRestart: () => this._restartRace(),
        onQuit: () => this._quitToLobby(),
      });
    } else {
      this._resumeRace();
    }
  }

  _resumeRace() {
    if (!this.paused) return;
    this.paused = false;
    this.raceState = this._prePauseState === 'countdown' ? 'countdown' : 'racing';
    this.ui.hideModal();
    this._postFrame({ type: 'pause', paused: false });
  }

  _restartRace() {
    if (!this.mode || !this.frameReady) return;
    this.ui.hideModal();
    this._launchEngine();
    this.ui.toast('重新发车 · 倒计时开始', 'info', 1600);
  }

  _quitToLobby() {
    this._enterLobby();
  }

  // ------------------------------ 结算与成绩上传 ------------------------------
  _buildPayload(result) {
    return buildScorePayload(this.modeKey, this.mode, result, this.trackId);
  }

  async _finishRace(result) {
    const finished = result.finished !== false;
    let payload = null;
    if (finished) {
      payload = this._buildPayload(result);
      this._lastPayload = payload;
      this.ui.showResult({
        mode: this.mode,
        result,
        rankInfo: { pending: true },
        onRetry: () => this._restartRace(),
        onRetryUpload: async () => {
          const res = await this._submitScore(this._lastPayload, true);
          this.ui.setResultRank(res);
        },
        onLobby: () => this._quitToLobby(),
      });
      this.ui.updateHUD({ mobileActive: false, wsConnected: !!this.net?.paired, dnf: false });
      const rankInfo = await this._submitScore(payload);
      this.ui.setResultRank(rankInfo);
      if (rankInfo?.ok) this._applyStarProgress(rankInfo);
    } else {
      this.ui.showResult({
        mode: this.mode,
        result: { ...result, finished: false },
        rankInfo: { ok: false, dnf: true },
        onRetry: () => this._restartRace(),
        onRetryUpload: () => {},
        onLobby: () => this._quitToLobby(),
      });
      this.ui.updateHUD({ mobileActive: false, wsConnected: !!this.net?.paired, dnf: true });
    }
  }

  /**
   * v7.2：成绩提交走登录态 REST（POST /api/scores），不再依赖手机配对/WebSocket 网关是否在线。
   * 旧实现要求 this.net.connected 为真，导致纯键盘单人跑完后成绩永远「未上传/未登记」。
   * 仅当登录态本身缺失（无 token）时才直接判失败；网络/服务端错误如实展示并允许「重传成绩」。
   */
  async _submitScore(payload, isRetry = false) {
    if (!payload) return { ok: false, error: '成绩数据不完整' };
    if (!api.getToken()) {
      if (isRetry) this.ui.toast('登录状态已失效，请返回大厅重新登录后再试', 'error', 3000);
      return { ok: false, error: '登录状态已失效，成绩未上传' };
    }
    try {
      const res = await api.submitScore(payload);
      if (res && res.ok !== false) {
        this.ui.toast(`成绩已上传 · 当前第 ${res.rank} 名`, 'ok', 2600);
        return { ...res, ok: true };
      }
      const error = res?.error || res?.message || '成绩上传失败';
      this.ui.toast(`成绩上传失败：${error}`, 'error', 3200);
      return { ok: false, error };
    } catch (e) {
      const error = e.message || '成绩上传异常';
      if (isRetry) this.ui.toast(`重传失败：${error}`, 'error', 3200);
      return { ok: false, error };
    }
  }
}

const app = new App();
app.start();

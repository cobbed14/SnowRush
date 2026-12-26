import { ServerClock, formatRaceTime } from './clock.js';
import { ControlModel, NEUTRAL_INPUT, bindKeyboard } from './controls.js';
import { TrackMap } from './map.js';
import { arenaApi, ArenaSocket } from './net.js';
import { EngineHost } from './engine-host.js';
import { SHIPS, getShip, normalizeShipId } from './ship-catalog.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, places = 2) => { const p = 10 ** places; return Math.round((Number(v) || 0) * p) / p; };
const EASE = (fn, ms) => new Promise((resolve) => setTimeout(() => resolve(fn()), ms));
const ROOM_RE = /^[A-HJ-NP-Z2-9]{6}$/;

class ArenaApp {
  constructor() {
    this.el = {};
    for (const node of document.querySelectorAll('[id]')) this.el[node.id] = node;
    this.screen = 'home';
    this.phase = 'home';
    this.clock = new ServerClock();
    this.controls = new ControlModel();
    this.session = null;
    this.room = null;
    this.track = null;
    this.tracks = [];
    this.tracksById = {};
    this.selectedTrackId = 'aurora';
    this.roomTrackId = '';
    this.heroMap = null;
    this.minimap = null;
    this.engine = null;
    this.engineReady = false;
    this.engineFailed = false;
    this.enginePercent = 0;
    this.ws = new ArenaSocket({
      onMessage: (msg) => this._onSocketMessage(msg),
      onOpen: () => this._onSocketOpen(),
      onClose: () => this._onSocketClose(),
      onError: () => this._onSocketError(),
    });
    this._socketHello = false;
    this._leaving = false;
    this._homeBusy = false;
    this._reconnectTimer = 0;
    this.reconnectAttempt = 0;
    this._heartbeatTimer = 0;
    this._sectorTimer = 0;
    this._unbindKeys = null;
    this._confirmResolve = null;
    this._heroRaf = 0;
    this._lastHeroDraw = 0;
    this.frameHandle = 0;
    this.race = this._blankRace();
    this.telemetry = null;
    this.livePlayers = [];
    this.shipId = this._loadShipId();
    this.phone = this._blankPhone();
    this._impactSequence = 0;
    this._lastCollisionCount = 0;
    this._lastItemNoticeSeq = 0;
    this._raceLoopBound = (ts) => this._raceLoop(ts);
    this._heroLoopBound = (ts) => this._heroLoop(ts);
    // v0.4.0：桌面版内置局域网联机（主菜单创建/加入）时的标识，用于把邀请文案切换为“同一 Wi-Fi 自动发现”。
    const desktop = typeof window !== 'undefined' ? window.hexrushDesktop : null;
    this.desktopLan = !!(desktop && desktop.runtime && desktop.runtime.lan);
    this.desktopLanRole = desktop && desktop.runtime ? String(desktop.runtime.lanRole || '') : '';
  }

  _blankRace() {
    return {
      id: null, startAt: 0, laps: 1, difficulty: 0, active: false, started: false,
      localFinished: false, localDnf: false, sequence: 0, finishPayload: null,
      serverPhase: 'waiting', results: [],
      lastControllerTelemetryAt: 0,
    };
  }

  _loadShipId() {
    try { return normalizeShipId(localStorage.getItem('hexrush.arena.ship')); } catch (e) { return 'feisar'; }
  }

  _saveShipId() {
    try { localStorage.setItem('hexrush.arena.ship', this.shipId); } catch (e) { /* private mode */ }
  }

  _renderShipPicker() {
    const grid = this.el.shipPickerGrid;
    if (!grid) return;
    grid.replaceChildren();
    for (const s of SHIPS) {
      const active = s.id === this.shipId;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ship-card${active ? ' is-active' : ''}`;
      btn.dataset.ship = s.id;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.style.setProperty('--ship-accent', s.accent);
      const thumb = document.createElement('span');
      thumb.className = 'ship-thumb';
      const img = document.createElement('img');
      img.src = `../hexgl/ships/thumbs/${s.id}.png`;
      img.alt = `${s.name} 高科技风格渲染图`;
      img.width = 288; img.height = 288; img.draggable = false;
      thumb.appendChild(img);
      const name = document.createElement('span');
      name.className = 'ship-name';
      const b = document.createElement('b'); b.textContent = s.name;
      const small = document.createElement('small'); small.textContent = s.tag;
      name.append(b, small);
      const pick = document.createElement('span');
      pick.className = 'ship-pick';
      pick.textContent = active ? '◆ 已选座驾' : '选择此船';
      btn.append(thumb, name, pick);
      btn.addEventListener('click', () => this._selectShip(s.id));
      grid.appendChild(btn);
    }
    const cur = getShip(this.shipId);
    if (this.el.shipPickerCurrent) {
      this.el.shipPickerCurrent.style.setProperty('--ship-accent', cur.accent);
      this.el.shipPickerCurrent.replaceChildren();
      const curLabel = document.createElement('span'); curLabel.textContent = '当前座驾：';
      const curName = document.createElement('b'); curName.textContent = `${cur.name} · ${cur.tag}`;
      const curDesc = document.createElement('small'); curDesc.textContent = cur.desc;
      this.el.shipPickerCurrent.append(curLabel, curName, curDesc);
    }
  }

  _selectShip(id) {
    const next = normalizeShipId(id);
    if (next === this.shipId) return;
    this.shipId = next;
    this._saveShipId();
    this._renderShipPicker();
    const cur = getShip(next);
    this._toast(`已选择 ${cur.name} · 五艘飞船操控一致，仅外观不同`, 'ok', 1800);
  }

  _blankPhone() {
    return { code: '', expiresAt: 0, controllerUrl: '', bootstrapUrl: '', connected: false, busy: false };
  }

  /** v0.4.0：桌面局域网模式下把当前房间码同步给房主 Beacon，供同一局域网的其它玩家一键预填加入。 */
  _reportLanRoom(code) {
    try {
      const desktop = typeof window !== 'undefined' ? window.hexrushDesktop : null;
      if (desktop && typeof desktop.reportLanRoom === 'function') desktop.reportLanRoom(code || '');
    } catch (e) { /* 普通网页/旧桌面版无此桥接 */ }
  }

  _adaptDesktopLanUi() {
    if (!this.desktopLan) return;
    document.body.classList.add('desktop-lan');
    const setText = (id, text) => { if (this.el[id]) this.el[id].textContent = text; };
    setText('inviteTitle', '同一 Wi-Fi 的朋友已自动发现这台主机');
    setText('inviteDesc', '让队友打开同一个 HexRush 安装包，在主菜单「发现的主机」里点击这台电脑即可。进入后会预填下方房间码，输入昵称就能入座；也可以把房间码直接告诉朋友。');
    setText('inviteMeta', 'HexRush 桌面版 · 局域网直连 · 免配置');
    setText('btnCopyLink', '复制邀请语');
    setText('lobbyWarning', '队友无需浏览器、无需安装 Java：打开 HexRush，在同一 Wi-Fi 的「发现的主机」里点击本机。若列表里没出现，请确认两台电脑连接同一个路由器/热点，并允许 HexRush 通过 Windows 专用网络防火墙。手机不从这里加入：请各自在候场区绑定体感手柄。');
  }

  async init() {
    this._bindEvents();
    this._adaptDesktopLanUi();
    const params = new URLSearchParams(location.search);
    const roomParam = String(params.get('room') || '').trim().toUpperCase();
    if (ROOM_RE.test(roomParam)) {
      this.el.joinCodeInput.value = roomParam;
      this._joinFromLink = true;
    }
    try {
      const saved = localStorage.getItem('hexrush.arena.name');
      if (saved) this.el.nameInput.value = saved.slice(0, 12);
    } catch (e) { /* storage may be blocked in private mode */ }
    this._setNet('offline', '未连接');
    this._formatJoinCode();
    try {
      await this._loadTracks();
      const fromQuery = new URLSearchParams(location.search).get('track');
      const initial = this.tracksById[fromQuery] ? fromQuery : (this.tracksById.aurora ? 'aurora' : this.tracks[0]?.id);
      this._selectTrack(initial, { rebuild: true });
    } catch (error) {
      console.error('[HexRush] track data', error);
      this._toast('赛道地图数据加载失败，请刷新页面重试', 'error', 4200);
    }
    this._heroRaf = requestAnimationFrame(this._heroLoopBound);
    this._renderShipPicker();
    if (this._joinFromLink) {
      this.el.nameInput.focus({ preventScroll: true });
      document.querySelector('.play-card')?.classList.add('is-invited');
    }
  }

  // ───────────────────────────── DOM events ─────────────────────────────
  _bindEvents() {
    const el = this.el;
    el.brandBtn.addEventListener('click', () => this._onBrand());
    el.btnCreate.addEventListener('click', () => this._onCreate());
    el.btnJoin.addEventListener('click', () => this._onJoin());
    el.nameInput.addEventListener('input', () => { el.homeError.hidden = true; });
    el.nameInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (el.joinCodeInput.value.length === 6) this._onJoin(); else this._onCreate();
    });
    el.joinCodeInput.addEventListener('input', () => { el.homeError.hidden = true; this._formatJoinCode(); });
    el.joinCodeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this._onJoin(); } });
    el.btnCopyCode.addEventListener('click', () => this._copy(this.room?.code || '', '房间码'));
    el.btnCopyLink.addEventListener('click', () => this._copy(this._inviteLink(), '邀请链接'));
    el.btnReady.addEventListener('click', () => this._toggleReady());
    el.btnStart.addEventListener('click', () => this._startRoom());
    el.btnLeave.addEventListener('click', () => this._leaveToHome());
    el.btnForfeit.addEventListener('click', () => this._requestForfeit());
    el.btnReconnectExit.addEventListener('click', () => this._leaveToHome());
    el.btnResultHome.addEventListener('click', () => this._leaveToHome());
    el.btnRematch.addEventListener('click', () => this._requestRematch());
    el.btnAuto.addEventListener('click', () => this._toggleAutoThrottle());
    if (el.hudItem) el.hudItem.addEventListener('click', () => this._useItem());
    el.btnPairPhone.addEventListener('click', () => this._onPairPhone());
    el.btnPhonePairRefresh.addEventListener('click', () => this._onPairPhone());
    el.btnPhonePairClose.addEventListener('click', () => { this.el.phonePairLayer.hidden = true; });
    el.phonePairLayer.addEventListener('click', (e) => { if (e.target === el.phonePairLayer) el.phonePairLayer.hidden = true; });
    el.confirmCancel.addEventListener('click', () => this._closeConfirm(false));
    el.confirmOk.addEventListener('click', () => this._closeConfirm(true));
    el.confirmLayer.addEventListener('click', (e) => { if (e.target === el.confirmLayer) this._closeConfirm(false); });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyF' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this.screen === 'race' && this.race.active) { e.preventDefault(); this._useItem(); }
        return;
      }
      if (e.key !== 'Escape') return;
      if (!el.phonePairLayer.hidden) { el.phonePairLayer.hidden = true; return; }
      if (!el.confirmLayer.hidden) this._closeConfirm(false);
    });
    window.addEventListener('pagehide', () => this._reportLanRoom(''));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        // Drop held keys/buttons when the tab is hidden so the car does not
        // keep steering when the player returns.
        this.controls.clear();
      } else if (this.engineReady && this.session) {
        this._sendPing();
      }
    });
  }

  _formatJoinCode() {
    const input = this.el.joinCodeInput;
    const formatted = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[01OI]/g, '').slice(0, 6);
    if (input.value !== formatted) input.value = formatted;
  }

  _heroLoop(ts) {
    this._heroRaf = requestAnimationFrame(this._heroLoopBound);
    if (document.hidden || this.screen !== 'home' || !this.heroMap) return;
    if (ts - this._lastHeroDraw < 32) return;
    this._lastHeroDraw = ts;
    this.heroMap.drawPreview(ts / 1000);
  }

  _buildCpPips() {
    const host = this.el.cpPips;
    host.replaceChildren();
    const total = this.track?.checkpoints?.length || 3;
    for (let i = 0; i < total; i++) {
      const pip = document.createElement('i');
      pip.className = 'cp-pip';
      host.appendChild(pip);
    }
  }

  // ───────────────────────────── helpers ─────────────────────────────
  _toast(message, type = 'info', duration = 2800) {
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.textContent = message;
    this.el.toastHost.appendChild(node);
    while (this.el.toastHost.children.length > 3) this.el.toastHost.firstElementChild.remove();
    setTimeout(() => node.remove(), duration);
  }

  _setNet(state, text) {
    this.el.netPill.dataset.state = state;
    this.el.netText.textContent = text;
  }

  _showHomeError(message) {
    this.el.homeError.textContent = message || '';
    this.el.homeError.hidden = !message;
  }

  _setHomeBusy(busy) {
    this._homeBusy = busy;
    this.el.btnCreate.disabled = busy;
    this.el.btnJoin.disabled = busy;
    this.el.btnCreate.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  _name() {
    const name = this.el.nameInput.value.trim().replace(/\s+/g, ' ');
    if (!name) {
      this._showHomeError('先取一个响亮的昵称，再创建或加入房间。');
      this.el.nameInput.focus();
      return null;
    }
    try { localStorage.setItem('hexrush.arena.name', name); } catch (e) { /* ignore */ }
    return name;
  }

  _showScreen(name) {
    this.screen = name;
    this.el.homeScreen.hidden = name !== 'home';
    this.el.lobbyScreen.hidden = name !== 'lobby';
    this.el.raceScreen.hidden = name !== 'race';
    document.body.classList.toggle('in-race', name === 'race');
    const app = $('app');
    if (app) app.dataset.screen = name;
    // Mobile browsers keep the previous page scroll offset across screen
    // switches; always start home and lobby at their top edge.
    if (name !== 'race') window.scrollTo(0, 0);
  }

  async _copy(text, label) {
    if (!text) return;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (e) { /* try legacy fallback below */ }
    if (!ok) {
      try {
        const area = document.createElement('textarea');
        area.value = text; area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(area); area.select(); area.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        area.remove();
      } catch (e) { ok = false; }
    }
    this._toast(ok ? `${label}已复制` : `复制失败，请长按选择${label}复制`, ok ? 'ok' : 'error', 2200);
  }

  _confirm({ title, text, confirmLabel = '确认', cancelLabel = '取消' }) {
    this.el.confirmTitle.textContent = title;
    this.el.confirmText.textContent = text;
    this.el.confirmOk.textContent = confirmLabel;
    this.el.confirmCancel.textContent = cancelLabel;
    this.el.confirmLayer.hidden = false;
    this.el.confirmCancel.focus();
    return new Promise((resolve) => { this._confirmResolve = resolve; });
  }

  _closeConfirm(result) {
    if (this.el.confirmLayer.hidden) return;
    this.el.confirmLayer.hidden = true;
    const resolve = this._confirmResolve;
    this._confirmResolve = null;
    if (resolve) resolve(result);
  }

  // ───────────────────────────── tracks / REST ─────────────────────────────
  async _loadTracks() {
    let list = null;
    try {
      const response = await fetch('../hexgl/data/arena-tracks.json', { cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data.order)) list = data.order.map((id) => data.tracks?.[id]).filter(Boolean);
        else if (Array.isArray(data.tracks)) list = data.tracks;
      }
    } catch (error) { /* fall back to the single legacy snapshot below */ }
    if (!list || !list.length) {
      const legacy = await fetch('../hexgl/data/arena-track.json', { cache: 'no-store' });
      if (!legacy.ok) throw new Error(`HTTP ${legacy.status}`);
      const t = await legacy.json();
      t.id = t.id || t.trackId || 'aurora';
      list = [t];
    }
    // Older payloads only carry `trackId`; the minimap / grid / room sync all key on `id`.
    for (const t of list) if (t && !t.id) t.id = t.trackId;
    this.tracks = list;
    this.tracksById = {};
    for (const t of list) if (t && t.id) this.tracksById[t.id] = t;
  }

  _trackName(id = this.track?.id) {
    const t = this.tracksById[id] || (this.track?.id === id ? this.track : null);
    if (!t) return 'AURORA SECTOR';
    return `${t.name || t.id}${t.nameZh ? ' · ' + t.nameZh : ''}`;
  }

  _mechanicLabel(t = this.track) {
    const m = t && t.mechanics;
    if (!m || !m.nameZh) return '';
    return `${m.nameZh}${m.nameEn ? ' · ' + m.nameEn : ''}`;
  }

  _count(value, fallback) {
    if (Array.isArray(value)) return value.length;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  _selectTrack(id, { rebuild = false } = {}) {
    const next = this.tracksById[id] || this.tracksById.aurora || this.tracks[0];
    if (!next) return;
    if (rebuild || !this.track || this.track.id !== next.id) {
      this.track = next;
      this.minimap = new TrackMap(this.el.minimap, this.track, { padding: 13, labels: false });
      this.heroMap = new TrackMap(this.el.heroMap, this.track, { hero: true, labels: true, padding: 10 });
      this._buildCpPips();
    }
    this.selectedTrackId = next.id;
    this._renderTrackMeta();
    this._renderTrackGrid();
  }

  _renderTrackMeta() {
    const t = this.track;
    if (!t) return;
    const set = (id, text) => { if (this.el[id]) this.el[id].textContent = text; };
    set('heroTrackName', t.name || t.id);
    set('heroTrackNameZh', t.nameZh || '');
    set('trackTagline', t.tagline || t.subtitle || '');
    set('minimapTrackName', t.name || t.id);
    const km = (Number(t.lapLength) || 0) / 1000;
    const sec = Math.round(Number(t.lapEstimateSec) || 0);
    const jumpN = this._count(t.jumps, 4), arrowN = this._count(t.arrows, 0);
    const mech = this._mechanicLabel(t);
    const patternTag = t.jumpPattern === 'legacy' ? (t.obstaclePattern === 'legacy_dividers' ? ' · 原版飞跃+分流岛' : ' · 原版飞跃') : '';
    set('trackStats', `全长 ${km.toFixed(1)} km · 单圈约 ${Math.floor(sec / 60)} 分 ${String(sec % 60).padStart(2, '0')} 秒 · ${jumpN} 处飞跃${arrowN > 0 ? ` · ${arrowN} 方向箭头` : ''}${patternTag}${mech ? ` · 机制 ${mech}` : ''}`);
    const tag = this.el.lobbyTrackTag;
    if (tag) tag.textContent = `${t.name || t.id}${t.nameZh ? ' · ' + t.nameZh : ''}`;
    const card = this.el.playCard;
    if (card) card.style.setProperty('--track-accent', t.accent || '#5ce8ff');
    const mechTag = this.el.lobbyMechanicTag;
    if (mechTag) {
      mechTag.textContent = mech || '标准竞速';
      mechTag.hidden = !mech;
    }
    // Hero-map legend only advertises features the selected circuit really has.
    const legend = {
      legendGate: this._count(t.barriers, 0),
      legendDivider: this._count(t.dividers, 0),
      legendBoost: this._count(t.boosts, 0),
      legendHazard: this._count(t.hazards, 0),
      legendPulse: this._count(t.pulseGates, 0),
    };
    for (const [id, n] of Object.entries(legend)) {
      if (this.el[id]) this.el[id].hidden = !(n > 0);
    }
    const legendHost = document.querySelector('.hero-map-legend');
    if (legendHost) legendHost.style.setProperty('--track-accent', t.accent || '#5ce8ff');
  }

  _renderTrackGrid() {
    const host = this.el.trackGrid;
    if (!host || !this.tracks.length) return;
    host.replaceChildren();
    for (const t of this.tracks) {
      const active = t.id === this.selectedTrackId;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `track-card${active ? ' is-active' : ''}`;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.dataset.trackId = t.id;
      btn.style.setProperty('--track-accent', t.accent || '#5ce8ff');
      btn.style.setProperty('--track-accent-2', (t.accents && t.accents[1]) || t.accent || '#7b6cff');
      const sec = Math.round(Number(t.lapEstimateSec) || 0);
      btn.innerHTML = '<span class="track-card-no"></span><b class="track-card-name"></b><span class="track-card-zh"></span><small class="track-card-sub"></small><span class="track-card-mech"></span><span class="track-card-meta"></span>';
      btn.querySelector('.track-card-no').textContent = `TRACK 0${t.order || 1} · ${String(t.style || 'future').toUpperCase()}`;
      btn.querySelector('.track-card-name').textContent = t.name || t.id;
      btn.querySelector('.track-card-zh').textContent = t.nameZh || '';
      btn.querySelector('.track-card-sub').textContent = t.subtitle || '';
      btn.querySelector('.track-card-mech').textContent = this._mechanicLabel(t);
      const arrowN = this._count(t.arrows, 0), pat = t.jumpPattern === 'legacy' ? ' · 原版模式' : '';
      btn.querySelector('.track-card-meta').textContent = `${((Number(t.lapLength) || 0) / 1000).toFixed(1)} km · 约 ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} · 飞跃 ${this._count(t.jumps, 4)}${arrowN > 0 ? ` · 箭头 ${arrowN}` : ''}${pat}`;
      btn.addEventListener('click', () => {
        if (this.phase !== 'home') return;
        this._selectTrack(t.id);
      });
      host.appendChild(btn);
    }
  }

  /** After joining a room (or on rematch), follow the track chosen by the host. */
  _syncRoomTrack(room = this.room) {
    const id = room?.trackId;
    if (!id || !this.tracksById[id]) return;
    if (this.roomTrackId === id && this.track?.id === id) return;
    this.roomTrackId = id;
    this._selectTrack(id);
    const engineTrack = this.engine?.trackId;
    if (engineTrack && engineTrack !== id) {
      // Rooms freeze their track when created; if this client preloaded another
      // pack, rebuild the iframe host with the room's pack instead.
      this._resetEngine();
      if (this.phase === 'lobby' || this.phase === 'countdown' || this.phase === 'racing') this._prepareEngine();
    }
  }

  _resetEngine() {
    if (this.engine) this.engine.destroy();
    this.engine = null;
    this.engineReady = false;
    this.engineFailed = false;
    this.enginePercent = 0;
    // Swap in a clean iframe so an in-flight load of the previous track pack
    // cannot deliver a stale 'ready' event for the new room.
    if (this.el.gameFrame && this.el.gameFrame.parentNode) {
      const fresh = this.el.gameFrame.cloneNode(false);
      this.el.gameFrame.replaceWith(fresh);
      this.el.gameFrame = fresh;
    }
  }

  async _onCreate() {
    if (this._homeBusy) return;
    const name = this._name();
    if (!name) return;
    const laps = Number(document.querySelector('input[name="laps"]:checked')?.value) === 3 ? 3 : 1;
    const difficulty = Number(document.querySelector('input[name="difficulty"]:checked')?.value) === 1 ? 1 : 0;
    this._showHomeError('');
    this._setHomeBusy(true);
    this._setNet('busy', '正在创建房间…');
    const sentAt = Date.now();
    try {
      const data = await arenaApi.createRoom({ name, laps, difficulty, trackId: this.selectedTrackId, shipId: normalizeShipId(this.shipId) });
      this.clock.sample(data.serverNow, sentAt, Date.now());
      this._enterSession(data);
    } catch (error) {
      this._setHomeBusy(false);
      this._showHomeError(error.message || '创建房间失败');
      this._setNet('error', '服务器连接失败');
    }
  }

  async _onJoin() {
    if (this._homeBusy) return;
    const name = this._name();
    if (!name) return;
    this._formatJoinCode();
    const code = this.el.joinCodeInput.value.trim();
    if (!ROOM_RE.test(code)) {
      this._showHomeError('请输入 6 位房间码（不含易混字符 0 / O / 1 / I）。');
      this.el.joinCodeInput.focus();
      return;
    }
    this._showHomeError('');
    this._setHomeBusy(true);
    this._setNet('busy', '正在加入房间…');
    const sentAt = Date.now();
    try {
      const data = await arenaApi.joinRoom(code, name, normalizeShipId(this.shipId));
      this.clock.sample(data.serverNow, sentAt, Date.now());
      this._enterSession(data);
    } catch (error) {
      this._setHomeBusy(false);
      this._showHomeError(error.message || '加入房间失败');
      this._setNet('error', '加入失败');
    }
  }

  _enterSession(data) {
    this._setHomeBusy(false);
    this._leaving = false;
    this.clock.bestRttMs = Infinity;
    this.shipId = normalizeShipId(data.player?.shipId || this.shipId);
    this._saveShipId();
    this.session = {
      wsUrl: data.wsUrl,
      inviteBaseUrl: data.inviteBaseUrl,
      self: { ...data.player },
    };
    this.room = data.room;
    this._reportLanRoom(this.room?.code || '');
    this.livePlayers = [];
    this.phone = this._blankPhone();
    this._impactSequence = 0;
    this._lastCollisionCount = 0;
    this.el.phonePairLayer.hidden = true;
    this.phase = 'lobby';
    this._socketHello = false;
    if (this.room?.trackId && this.tracksById[this.room.trackId]) {
      this.roomTrackId = this.room.trackId;
      this._selectTrack(this.room.trackId);
    }
    this._showScreen('lobby');
    this._prepareEngine();
    this._renderLobby();
    this._connectSocket();
  }

  // ───────────────────────────── lobby / socket ─────────────────────────────
  _inviteLink() {
    if (!this.session || !this.room) return '';
    if (this.desktopLan) {
      return `来 HexRush 和我同场竞速！打开 HexRush 桌面版，在同一 Wi-Fi 的「发现的主机」里点击加入，房间码：${this.room.code}`;
    }
    const base = this.session.inviteBaseUrl || `${location.origin}/game/arena/index.html`;
    return `${base}?room=${encodeURIComponent(this.room.code)}`;
  }

  _renderQr(text, canvas = this.el.qrCanvas) {
    if (!canvas || !text || typeof qrcode !== 'function') return false;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(text, 'Byte');
      qr.make();
      const count = qr.getModuleCount();
      const quiet = 4, scale = 8;
      const size = (count + quiet * 2) * scale;
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#eefcff'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#041322';
      for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
          if (qr.isDark(row, col)) ctx.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
        }
      }
      return true;
    } catch (e) { console.warn('[HexRush] QR', e); return false; }
  }

  // ───────────────────────── this PC's own gyro controller ─────────────────────────
  _syncControllerUi() {
    const connected = !!this.phone.connected;
    if (this.el.phonePairBar) {
      this.el.phonePairBar.dataset.state = connected ? 'connected' : (this.phone.code ? 'pending' : 'none');
    }
    if (this.el.phoneStatus) {
      this.el.phoneStatus.textContent = connected
        ? '已连接 · 陀螺仪转向与手机按键正控制这台电脑的飞船'
        : (this.phone.code ? `等待手机扫码连接 · 配对码 ${this.phone.code} · 首次需在手机上安装一次证书` : '未绑定 · 可点击右侧按钮扫码绑定，或直接用电脑键盘驾驶');
    }
    if (this.el.btnPairPhone) this.el.btnPairPhone.textContent = connected ? '查看 / 更换手柄' : '绑定手机手柄';
    if (this.el.hudController) this.el.hudController.dataset.connected = connected ? 'true' : 'false';
    if (this.el.hudControllerText) this.el.hudControllerText.textContent = connected ? '手机体感手柄' : '键盘操控';
  }

  _renderPhonePair() {
    if (!this.el.phonePairCode) return;
    const phone = this.phone;
    this.el.phonePairCode.textContent = phone.code || '----';
    const status = this.el.phonePairStatus;
    if (phone.busy) {
      status.dataset.state = 'loading';
      status.textContent = '正在生成这台电脑专属的配对码…';
    } else if (phone.connected) {
      status.dataset.state = 'connected';
      status.textContent = '已绑定并连接 · 手机只发送体感操控，不接收游戏画面';
    } else if (phone.code) {
      status.dataset.state = 'waiting';
      status.textContent = `等待手机扫码绑定…配对码 ${phone.code}（仅控制这台电脑，10 分钟内有效）`;
    }
    this.el.btnPhonePairRefresh.disabled = !!phone.busy;
    this.el.btnPhonePairRefresh.textContent = phone.code ? '刷新配对码' : '重新生成';
    // The plain-HTTP onboarding page is the reliable first entry point: phones
    // cannot load the HTTPS controller until they trust the local root CA.
    const handoffUrl = phone.bootstrapUrl || phone.controllerUrl;
    if (this.el.phoneSetupLink) this.el.phoneSetupLink.textContent = handoffUrl || '--';
    if (handoffUrl) this._renderQr(handoffUrl, this.el.phonePairQr);
  }

  async _onPairPhone() {
    if (!this.session || !this.room || this.phone.busy) return;
    this.phone.busy = true;
    this.el.phonePairLayer.hidden = false;
    this.el.phonePairStatus.dataset.state = 'loading';
    this._renderPhonePair();
    try {
      const data = await arenaApi.pairController({
        room: this.room.code, player: this.session.self.id, token: this.session.self.token,
      });
      if (!this.session || !this.room) return;
      this.phone.code = String(data.code || '');
      this.phone.expiresAt = Number(data.expiresAt) || 0;
      this.phone.controllerUrl = String(data.controllerUrl || '');
      this.phone.bootstrapUrl = String(data.bootstrapUrl || '');
      this.phone.connected = false;
      this.phone.busy = false;
      this._renderPhonePair();
      this._syncControllerUi();
    } catch (error) {
      this.phone.busy = false;
      this.phone.code = '';
      this.phone.controllerUrl = '';
      this.phone.bootstrapUrl = '';
      this.el.phonePairCode.textContent = '----';
      this.el.phonePairStatus.dataset.state = 'error';
      this.el.phonePairStatus.textContent = error.message || '生成配对码失败，请重试';
      this._syncControllerUi();
    }
  }

  _applyRoomPhoneState() {
    const me = this._selfPlayer();
    if (me && typeof me.controllerConnected === 'boolean') {
      if (this.phone.connected && !me.controllerConnected) this.controls.clearAnalog();
      this.phone.connected = !!me.controllerConnected;
    }
    this._syncControllerUi();
    this._renderPhonePair();
  }

  _onControllerStatus(msg) {
    const wasConnected = this.phone.connected;
    this.phone.connected = !!msg.connected;
    if (!msg.connected) this.controls.clearAnalog();
    this._syncControllerUi();
    this._renderPhonePair();
    if (this.phone.connected && !wasConnected) {
      this._toast('本机手机体感手柄已连接 · 倾斜转向，手机按键控制漂移与刹车', 'ok', 3000);
    } else if (!this.phone.connected && wasConnected && this.session) {
      this._toast('手机手柄已断开 · 可继续使用电脑键盘驾驶', 'info', 2800);
    }
  }

  _onControllerEvent(msg) {
    if (!msg) return;
    if (msg.event === 'use-item') { this._useItem(); return; }
    if (msg.event === 'restart' || msg.event === 'toggle-pause' || msg.event === 'pause') {
      this._toast('手机按键已送达；联机赛程由房主统一控制，继续用倾斜、推进、刹车和漂移驾驶', 'info', 2800);
    }
  }

  _sendControllerTelemetry(t, now = Date.now()) {
    const race = this.race;
    if (!race.active || !race.started || !this.phone.connected || !this.ws.isOpen || !this._socketHello) return;
    if (now - race.lastControllerTelemetryAt < 80) return;
    race.lastControllerTelemetryAt = now;
    const collisions = Math.max(0, Math.round(Number(t?.collisions) || 0));
    const impact = collisions > this._lastCollisionCount;
    if (impact) this._impactSequence += 1;
    this._lastCollisionCount = collisions;
    const phase = this.phase === 'countdown' ? 'countdown' : (race.localFinished ? 'finished' : 'racing');
    this.ws.send({
      type: 'telemetry', phase,
      lap: clamp(Math.round(Number(t?.lap) || 1), 0, 20),
      maxLaps: clamp(Number(race.laps) || 1, 1, 20),
      speed: clamp(Math.round(Number(t?.speed) || 0), 0, 2000),
      shield: clamp(Math.round(Number(t?.shield ?? 100)), 0, 100),
      driftActive: !!t?.drifting,
      driftCharge: clamp(Number(t?.driftCharge) || 0, 0, 1),
      impact, impactId: impact ? this._impactSequence : 0, intensity: impact ? 1 : 0,
    });
  }

  _selfPlayer() {
    return this.room?.players?.find((p) => p.id === this.session?.self?.id) || null;
  }

  _updateSessionHost() {
    if (this.room && this.session) this.session.self.isHost = this.session.self.id === this.room.hostId;
  }

  _prepareEngine() {
    const trackId = this.room?.trackId && this.tracksById[this.room.trackId] ? this.room.trackId : this.selectedTrackId;
    if (this.engine && this.engine.trackId !== trackId) this._resetEngine();
    if (!this.engine) {
      const param = Number(new URLSearchParams(location.search).get('quality'));
      const coarse = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      const quality = [0, 1, 2].includes(param) ? param : (coarse || innerWidth < 820 ? 1 : 2);
      this.engineReady = false;
      this.engineFailed = false;
      this.enginePercent = 0;
      this.engine = new EngineHost(this.el.gameFrame, {
        quality,
        trackId,
        onReady: () => this._onEngineReady(),
        onTelemetry: (t) => this._onEngineTelemetry(t),
        onFinish: (r) => this._onEngineFinish(r),
        onSector: (evt) => this._onSector(evt),
        onItemAction: (action) => this._onItemAction(action),
        onLoading: (percent) => this._onEngineLoading(percent),
        onError: (message) => this._onEngineError(message),
      });
    }
    if (!this.engine.loaded) this.engine.load();
  }

  _onEngineLoading(percent) {
    this.enginePercent = percent;
    if (this.screen === 'lobby') this._renderPreheat();
  }

  _onEngineReady() {
    this.engineReady = true;
    this.engineFailed = false;
    this.enginePercent = 100;
    if (this.screen === 'lobby') {
      this._renderLobby();
      this._maybeSendPrepared();
    } else if (this.screen === 'race' && this.race.active && !this.race.started) {
      this._startLocalRace();
    }
  }

  _onEngineError(message) {
    this.engineFailed = true;
    this.engineReady = false;
    this._toast(`${message}。请使用支持 WebGL 的 Chrome / Edge / Safari 浏览器。`, 'error', 5200);
    if (this.screen === 'lobby') this._renderLobby();
  }

  _renderPreheat() {
    const line = this.el.preheatStatus?.parentElement;
    if (!line) return;
    line.classList.toggle('is-ready', this.engineReady);
    line.classList.toggle('is-error', this.engineFailed);
    if (this.engineFailed) this.el.preheatStatus.textContent = '赛道引擎启动失败 · 请更换支持 WebGL 的浏览器';
    else if (this.engineReady) this.el.preheatStatus.textContent = `赛道预热完成 · ${this._trackName()} 起终点、3 个检查点与全局地图已就绪`;
    else this.el.preheatStatus.textContent = `正在预热 ${this._trackName()} 赛道资源 ${this.enginePercent || 0}%…`;
  }

  _connectSocket() {
    if (!this.session || !this.room) return;
    this._socketHello = false;
    try {
      this.ws.connect({
        wsUrl: this.session.wsUrl, room: this.room.code,
        player: this.session.self.id, token: this.session.self.token,
      });
      this._setNet('busy', '连接实时房间…');
    } catch (error) {
      this._onSocketError();
    }
  }

  _onSocketOpen() {
    this.reconnectAttempt = 0;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = 0; }
    this._setNet('online', '实时房间已连接');
    this._startHeartbeat();
    this._sendPing();
    // A finish packet produced while offline can be replayed as soon as the
    // authenticated channel is back (server ignores duplicates/stale states).
    if (this.race.finishPayload && this.race.active && !this.race.results.length) {
      this.ws.send(this.race.finishPayload);
    }
  }

  _onSocketMessage(msg) {
    switch (msg.type) {
      case 'pong':
        if (Number.isFinite(Number(msg.t))) this.clock.sample(msg.serverNow, Number(msg.t), Date.now());
        break;
      case 'arena_hello': this._onHello(msg); break;
      case 'room_state': this._onRoomState(msg); break;
      case 'race_started': this._onRaceStarted(msg); break;
      case 'race_live':
        if (this.race.active) { this.race.serverPhase = 'racing'; this.phase = 'racing'; }
        break;
      case 'snapshot': this._onSnapshot(msg); break;
      case 'race_finished': this._onRaceFinished(msg); break;
      case 'item_event': this._onItemEvent(msg); break;
      case 'controller_status': this._onControllerStatus(msg); break;
      case 'controller_input':
        if (this.session && msg) this.controls.setAnalog(msg);
        break;
      case 'controller_event': this._onControllerEvent(msg); break;
      case 'error':
        this._toast(msg.message || '联机操作失败', 'error', 3400);
        if (this.screen === 'lobby') {
          this.el.lobbyMessage.textContent = msg.message || '操作失败，请重试';
          this.el.btnStart.disabled = !this.room?.canStart || !this.session?.self?.isHost;
          this.el.btnStart.textContent = this.session?.self?.isHost ? '开始比赛' : '等待房主发车';
        }
        break;
      default: break;
    }
  }

  _onHello(msg) {
    if (!this.session || msg.selfPlayerId !== this.session.self.id) return;
    this._socketHello = true;
    if (!this.clock.synced) this.clock.sample(msg.serverNow, Date.now(), Date.now());
    this.room = msg.room;
    this._updateSessionHost();
    this._syncRoomTrack(this.room);
    this._applyRoomPhoneState();
    this._hideReconnect();
    this._setNet('online', '实时房间已连接');
    if (this.room.phase === 'waiting') {
      if (this.phase !== 'lobby') {
        this._cleanupRaceRuntime(false);
        this.race = this._blankRace();
        this.phase = 'lobby';
        this._showScreen('lobby');
      }
      this._renderLobby();
      this._maybeSendPrepared();
      return;
    }
    if (this.room.phase === 'finished') {
      if (this.room.results?.length) this._showResults(this.room.results);
      return;
    }
    if (this.room.phase === 'countdown' || this.room.phase === 'racing') {
      if (this.race.id !== this.room.raceId) {
        this._onRaceStarted({
          raceId: this.room.raceId, startAt: this.room.startAt, laps: this.room.laps,
          difficulty: this.room.difficulty, room: this.room,
        });
      } else if (this.race.active) {
        this.phase = this.room.phase;
        this.race.serverPhase = this.room.phase;
        if (!this.race.started && this.engineReady) this._startLocalRace();
        this.el.reconnectOverlay.hidden = true;
      }
      const me = this._selfPlayer();
      if (me?.status === 'dnf' && !this.race.localDnf) {
        this.race.localDnf = true;
        this._showFinishBanner('未完赛', this._reasonLabel(me.finishReason) + ' · 等待其他选手完赛…');
      } else if (me?.status === 'finished' && !this.race.localFinished) {
        this.race.localFinished = true;
        this._showFinishBanner('已冲线！', '等待其他选手完赛…');
      }
    }
  }

  _onRoomState(msg) {
    if (!this.session || !msg.room) return;
    this.room = msg.room;
    this._updateSessionHost();
    this._syncRoomTrack(this.room);
    this._applyRoomPhoneState();
    if (this.room.phase === 'waiting') {
      if (this.phase === 'lobby') {
        this._renderLobby();
      } else {
        // Host pressed "rematch": everyone returns to the same preloaded room.
        this._cleanupRaceRuntime(false);
        this.race = this._blankRace();
        this.telemetry = null;
        this.livePlayers = [];
        this._hideRaceOverlays();
        this.phase = 'lobby';
        this._showScreen('lobby');
        this._renderLobby();
      }
      this._maybeSendPrepared();
    } else if (this.room.phase === 'finished') {
      if (this.phase === 'result') {
        this.livePlayers = this.room.players || this.livePlayers;
        this._updateResultHostControls();
        this._renderResultRows(this.race.results.length ? this.race.results : this.room.results);
      }
    }
  }

  _onRaceStarted(msg) {
    if (!this.session || !msg.room?.players?.some((p) => p.id === this.session.self.id)) return;
    if (!msg.room.players.some((p) => p.status === 'racing')) return;
    this._cleanupRaceRuntime(false);
    this.room = msg.room;
    this._updateSessionHost();
    this._syncRoomTrack(this.room);
    this.race = {
      ...this._blankRace(), id: msg.raceId, startAt: Number(msg.startAt), laps: msg.laps, difficulty: msg.difficulty,
      active: true, serverPhase: 'countdown',
    };
    this.phase = 'countdown';
    this.telemetry = null;
    this.livePlayers = msg.room.players || [];
    this._impactSequence = 0;
    this._lastCollisionCount = 0;
    this._showScreen('race');
    this._prepareRaceVisuals();
    this._syncRivals();
    this._renderLeaderboard();
    this._updateRank();
    if (this.engineReady) this._startLocalRace();
    this._startRaceLoop();
  }

  _prepareRaceVisuals() {
    this._hideRaceOverlays();
    this.el.countdownOverlay.hidden = false;
    this.el.countdownOverlay.classList.remove('is-done');
    this.el.countdownOverlay.dataset.state = 'waiting';
    this.el.countdownText.textContent = '准备';
    this.el.countdownEyebrow.textContent = 'RACE START';
    this.el.countdownSub.textContent = '等待服务器统一发车信号…';
    this.el.finishBanner.hidden = true;
    this.el.sectorToast.hidden = true;
    this.el.resultsOverlay.hidden = true;
    this.el.reconnectOverlay.hidden = true;
    this.el.btnAuto.setAttribute('aria-pressed', this.controls.autoThrottle ? 'true' : 'false');
    this.controls.clear();
    this._unbindKeys = bindKeyboard(this.controls, window);
    this._updateHud(null);
    this._renderLeaderboard();
    this._syncControllerUi();
  }

  _hideRaceOverlays() {
    this.el.resultsOverlay.hidden = true;
    this.el.finishBanner.hidden = true;
    this.el.sectorToast.hidden = true;
    this.el.reconnectOverlay.hidden = true;
    this.el.countdownOverlay.classList.add('is-done');
  }

  _maybeSendPrepared() {
    if (!this.session || !this.room || this.room.phase !== 'waiting' || !this.engineReady || !this.ws.isOpen || !this._socketHello) return;
    const me = this._selfPlayer();
    if (!me || !me.connected || me.prepared) return;
    if (this.ws.send({ type: 'prepared', ready: true })) me.prepared = true;
  }

  _onSocketError() {
    if (!this.session || this._leaving) return;
    this._setNet('error', '连接异常');
    if (this.screen === 'race' && ['countdown', 'racing'].includes(this.phase)) this._enterReconnect();
    this._scheduleReconnect();
  }

  _onSocketClose() {
    clearInterval(this._heartbeatTimer); this._heartbeatTimer = 0;
    this._socketHello = false;
    if (!this.session || this._leaving) return;
    this._setNet('error', '连接中断');
    if (this.screen === 'lobby') this._renderLobby();
    if (this.screen === 'race' && ['countdown', 'racing'].includes(this.phase)) this._enterReconnect();
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (!this.session || this._leaving || this._reconnectTimer) return;
    this.reconnectAttempt++;
    const delay = Math.min(5000, 400 * (2 ** Math.min(4, this.reconnectAttempt - 1)));
    this._setNet('busy', `重连中 · 第 ${this.reconnectAttempt} 次`);
    if (this.el.reconnectOverlay && !this.el.reconnectOverlay.hidden) {
      this.el.reconnectText.textContent = `第 ${this.reconnectAttempt} 次尝试 · 请保持页面打开`;
    }
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = 0;
      this._connectSocket();
    }, delay);
  }

  _enterReconnect() {
    this.el.reconnectOverlay.hidden = false;
    this.el.reconnectText.textContent = `第 ${this.reconnectAttempt} 次尝试 · 请保持页面打开`;
    this.controls.clear();
  }

  _hideReconnect() { this.el.reconnectOverlay.hidden = true; }

  _startHeartbeat() {
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = setInterval(() => this._sendPing(), 2500);
  }

  _sendPing() {
    if (this.ws.isOpen) this.ws.send({ type: 'ping', t: Date.now() });
  }

  // ───────────────────────────── lobby actions ─────────────────────────────
  _toggleReady() {
    const me = this._selfPlayer();
    if (!me || !this.ws.isOpen) return;
    if (!this.engineReady) { this._toast('赛道仍在预热，请稍候…', 'info', 1800); return; }
    this.el.btnReady.disabled = true;
    this.ws.send({ type: 'ready', ready: !me.ready });
  }

  _startRoom() {
    if (!this.room?.canStart || !this.session?.self?.isHost) return;
    this.el.btnStart.disabled = true;
    this.el.btnStart.textContent = '同步发车中…';
    this.ws.send({ type: 'start' });
  }

  _renderLobby() {
    if (!this.room || !this.session) return;
    const room = this.room;
    const self = this.session.self;
    const me = this._selfPlayer();
    const players = [...(room.players || [])].sort((a, b) => Number(b.isHost) - Number(a.isHost));
    const online = players.filter((p) => p.connected).length;
    this.el.roomCode.textContent = room.code;
    this.el.roomMetaTag.textContent = `${room.laps} 圈${room.laps === 1 ? '冲刺' : '正赛'} · ${room.difficulty === 1 ? '专业调校' : '新秀调校'} · ${this._trackName(room.trackId || this.track?.id)}`;
    this.el.roomMetaTag.dataset.track = room.trackId || this.track?.id || 'aurora';
    const link = this._inviteLink();
    this.el.inviteLink.textContent = link;
    this._renderQr(link);
    this.el.rosterCount.textContent = String(players.length);
    this._renderRoster(players);

    const connected = this.ws.isOpen && this._socketHello;
    const allPrepared = online > 0 && players.filter((p) => p.connected).every((p) => p.prepared);
    const allReady = online > 0 && players.filter((p) => p.connected).every((p) => p.ready);
    this.el.roomState.classList.toggle('ready', !!room.canStart);
    this.el.roomState.textContent = room.canStart ? '全员就绪' : (online < 2 ? '等待选手' : '候场中');
    this._renderPreheat();
    this._applyRoomPhoneState();

    let message;
    if (!connected) message = '实时连接中断，正在重新接入房间…';
    else if (this.engineFailed) message = '这台电脑无法启动 WebGL 赛道引擎，请更换支持 WebGL 的 Chrome / Edge 浏览器。';
    else if (!this.engineReady) message = '这台电脑正在预热赛道资源；完成后才能点击准备。';
    else if (online < 2) message = '等待其他电脑加入 · 至少 2 台电脑的选手到场才能发车；可先绑定本机手机体感手柄。';
    else if (!allPrepared) message = '还有电脑正在预热赛道，全员完成即可准备。';
    else if (!allReady) message = self.isHost ? '等待所有在线选手点击“准备”，之后即可开始比赛。' : '点击“准备”，等待房主发车。';
    else if (room.canStart) message = self.isHost ? '全员就绪！点击“开始比赛”，3、2、1 后同步放行。' : '全员就绪，等待房主发车…';
    else message = '等待所有在线选手完成准备。';
    this.el.lobbyMessage.textContent = message;
    this.el.btnReady.disabled = !connected || !this.engineReady || !me?.connected;
    this.el.btnPairPhone.disabled = !connected || !me?.connected;
    this.el.btnReady.textContent = me?.ready ? '取消准备' : '准备';
    this.el.btnReady.setAttribute('aria-pressed', me?.ready ? 'true' : 'false');
    this.el.btnStart.disabled = !connected || !self.isHost || !room.canStart;
    this.el.btnStart.textContent = self.isHost ? '开始比赛' : '等待房主发车';
  }

  _renderRoster(players) {
    const hostEl = this.el.roster;
    hostEl.replaceChildren();
    const selfId = this.session.self.id;
    for (const p of players) {
      const card = document.createElement('div');
      card.className = `pilot-card${p.id === selfId ? ' is-self' : ''}${p.ready ? ' is-ready' : ''}${p.connected ? '' : ' is-offline'}`;
      card.style.setProperty('--pilot', /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#5ce8ff');
      const avatar = document.createElement('span'); avatar.className = 'pilot-avatar';
      avatar.textContent = Array.from(p.name || '?')[0].toUpperCase();
      const info = document.createElement('div'); info.className = 'pilot-info';
      const name = document.createElement('div'); name.className = 'pilot-name';
      const nameText = document.createElement('span'); nameText.textContent = p.name + (p.id === selfId ? '（你）' : '');
      name.appendChild(nameText);
      if (p.isHost) { const tag = document.createElement('i'); tag.textContent = '房主'; name.appendChild(tag); }
      const ship = getShip(p.shipId);
      const shipChip = document.createElement('span');
      shipChip.className = 'pilot-ship';
      shipChip.style.setProperty('--ship-accent', ship.accent);
      const shipImg = document.createElement('img');
      shipImg.src = `../hexgl/ships/thumbs/${ship.id}.png`;
      shipImg.alt = `${ship.name} 缩略图`; shipImg.width = 32; shipImg.height = 32; shipImg.draggable = false;
      const shipTxt = document.createElement('span'); shipTxt.textContent = `座驾 · ${ship.name}`;
      shipChip.append(shipImg, shipTxt);
      const sub = document.createElement('div'); sub.className = 'pilot-sub';
      const dot = document.createElement('i');
      let status;
      if (!p.connected) status = '离线 · 等待重连';
      else if (!p.prepared) status = '赛道预热中…';
      else if (p.ready) status = '已准备 · 等待发车';
      else status = '已就绪 · 待准备';
      if (p.connected && p.controllerConnected) status += ' · 手机体感手柄已连接';
      sub.appendChild(dot); sub.appendChild(document.createTextNode(status));
      info.appendChild(name); info.appendChild(shipChip); info.appendChild(sub);
      const state = document.createElement('span'); state.className = 'pilot-state';
      state.textContent = !p.connected ? 'OFFLINE' : p.ready ? 'READY' : p.prepared ? 'STANDBY' : 'LOADING';
      card.append(avatar, info, state);
      hostEl.appendChild(card);
    }
    const max = Number(this.room.maxPlayers) || 8;
    for (let i = players.length; i < max; i++) {
      const empty = document.createElement('div'); empty.className = 'pilot-card empty';
      empty.textContent = `空位 ${String(i + 1).padStart(2, '0')} · 等待加入`;
      hostEl.appendChild(empty);
    }
  }

  // ───────────────────────────── engine / race loop ─────────────────────────────
  _startLocalRace() {
    if (!this.engineReady || !this.engine || !this.race.active || this.race.started) return;
    this.race.started = true;
    this._lastItemNoticeSeq = 0;
    this.controls.clear();
    this.engine.start({
      laps: this.race.laps, difficulty: this.race.difficulty, sync: true,
      goAt: this.race.startAt, clockOffsetMs: this.clock.offsetMs, gridSlot: this._selfPlayer()?.slot || 0,
      shipId: normalizeShipId(this._selfPlayer()?.shipId || this.shipId),
    });
  }

  _startRaceLoop() {
    if (!this.frameHandle) this.frameHandle = requestAnimationFrame(this._raceLoopBound);
  }

  _raceLoop(ts) {
    if (!this.race.active || this.screen !== 'race' || this.phase === 'result') {
      this.frameHandle = 0;
      return;
    }
    const race = this.race;
    const remaining = this.clock.remaining(race.startAt);
    const online = this.ws.isOpen;
    // During the countdown steering/throttle may already be staged; HexGL
    // ignores it until the synced GO. While reconnecting or after finishing,
    // explicitly release the ship instead of leaving a key stuck down.
    if (this.engine) {
      if (online && !race.localFinished && !race.localDnf) this.engine.input(this.controls.snapshot());
      else this.engine.input(NEUTRAL_INPUT);
    }
    this._renderCountdown(remaining);
    if (this.minimap) this.minimap.draw(this._mapPlayers(), ts / 1000);
    this.frameHandle = requestAnimationFrame(this._raceLoopBound);
  }

  _renderCountdown(remaining) {
    const overlay = this.el.countdownOverlay;
    if (!this.race.active) return;
    if (remaining > 3000) {
      this._setCountdown('waiting', '准备', 'RACE START', `服务器同步发车 · ${Math.ceil((remaining - 3000) / 1000)} 秒后开始倒数`);
    } else if (remaining > 0) {
      const n = Math.max(1, Math.ceil(remaining / 1000));
      this._setCountdown('tick', String(n), 'LAUNCH SEQUENCE', '3 · 2 · 1 · 全速出发！');
    } else if (remaining > -1000) {
      if (!this.race.localFinished && !this.race.localDnf) this.phase = 'racing';
      const goHint = this.phone.connected
        ? '本机手机体感手柄已接管 · 倾斜转向 · 漂移键过弯'
        : (this.controls.autoThrottle ? '自动推进已开启 · 转向键控制走线 · 漂移过弯' : '全速出发！');
      this._setCountdown('go', 'GO!', 'GREEN LIGHTS', goHint);
    } else {
      overlay.classList.add('is-done');
    }
  }

  _setCountdown(state, text, eyebrow, sub) {
    const overlay = this.el.countdownOverlay;
    if (overlay.classList.contains('is-done') && state !== 'go') overlay.classList.remove('is-done');
    const changed = overlay.dataset.state !== state || this.el.countdownText.textContent !== text;
    overlay.dataset.state = state;
    this.el.countdownEyebrow.textContent = eyebrow;
    this.el.countdownSub.textContent = sub;
    if (!changed) return;
    this.el.countdownText.textContent = text;
    if (state === 'tick' || state === 'go') {
      this.el.countdownText.style.animation = 'none';
      void this.el.countdownText.offsetWidth;
      this.el.countdownText.style.animation = '';
    }
  }

  _onEngineTelemetry(t) {
    this.telemetry = t;
    if (this.screen !== 'race') return;
    this._updateHud(t);
    if (this.race.active) {
      if (this._socketHello && this.ws.isOpen) {
        this._sendRaceState(t);
        this._sendControllerTelemetry(t);
      }
    }
  }

  _useItem() {
    if (!this.engine || !this.engineReady || !this.race.active || this.race.localFinished || this.race.localDnf) return;
    this.engine.useItem();
  }

  /** 引擎侧释放导弹/地雷后上报服务端；服务端负责选目标与命中广播。 */
  _onItemAction(action) {
    if (!action || !this.race.active || !this.ws.isOpen) return;
    if (action.item === 'missile') {
      this.ws.send({ type: 'item', item: 'missile' });
    } else if (action.item === 'mine') {
      this.ws.send({ type: 'item', item: 'mine', x: round(action.x, 2), y: round(action.y, 2), z: round(action.z, 2) });
    }
  }

  _onItemEvent(msg) {
    if (!msg || !this.engine || !this.engineReady || !this.race.active) return;
    const selfId = this.session?.self?.id;
    this.engine.itemEvent({
      ...msg,
      actorSelf: msg.actorId === selfId,
      targetSelf: msg.targetId === selfId,
    });
  }

  _sendRaceState(t) {
    const race = this.race;
    if (!race.active || !race.started || race.localFinished || race.localDnf) return;
    // During the server countdown this sends only the grid pose; progress and
    // timing are ignored by the server until GO. Every computer can therefore
    // draw all rival ships before the lights turn green.
    const payload = {
      type: 'state', seq: ++race.sequence,
      x: round(t.x, 2), y: round(t.y, 2), z: round(t.z, 2),
      yaw: round(t.yaw, 4), roll: round(t.roll, 3),
      speedKph: Math.max(0, Math.round(Number(t.speed) || 0)),
      shield: Math.max(0, Math.min(100, Math.round(Number(t.shield) || 0))),
      lap: clamp(Math.round(Number(t.lap) || 1), 1, race.laps),
      checkpoint: clamp(Math.round(Number(t.checkpoint) || 0), 0, this.track?.checkpoints?.length || 3),
      drifting: !!t.drifting,
      progress: Number.isFinite(Number(t?.item?.progress)) ? round(Number(t.item.progress), 4) : undefined,
    };
    if (this.ws.send(payload)) race.lastStateAt = Date.now();
  }

  _updateHud(t) {
    const race = this.race;
    const laps = race.laps || t?.maxLaps || 1;
    const speed = clamp(Math.round(Number(t?.speed) || 0), 0, 999);
    this.el.hudSpeed.textContent = String(speed).padStart(3, '0');
    this.el.hudLap.textContent = `${clamp(Math.round(Number(t?.lap) || 1), 1, laps)}/${laps}`;
    this.el.hudTime.textContent = formatRaceTime(t?.timeMs || 0);
    const shield = clamp(Math.round(Number(t?.shield ?? 100)), 0, 100);
    this.el.hudShieldBar.style.width = `${shield}%`;
    this.el.hudShieldText.textContent = String(shield);
    const drift = clamp(Number(t?.driftCharge) || 0, 0, 1);
    this.el.hudDriftBar.style.width = `${Math.round(drift * 100)}%`;
    this.el.hudDriftText.textContent = `${Math.round(drift * 100)}%`;
    const total = this.track?.checkpoints?.length || 3;
    const passed = clamp(Math.round(Number(t?.checkpoint) || 0), 0, total);
    this.el.cpText.textContent = `${passed}/${total}`;
    Array.from(this.el.cpPips.children).forEach((pip, i) => {
      pip.classList.toggle('is-done', i < passed);
      pip.classList.toggle('is-next', i === passed);
    });
    this._updateItemHud(t?.item);
  }

  _updateItemHud(item) {
    const slot = this.el.hudItem;
    if (!slot) return;
    const held = !!(item && item.held);
    slot.dataset.item = held ? item.held : '';
    slot.classList.toggle('is-ready', held);
    slot.style.setProperty('--item-color', (item && item.color) || '#8fa9c2');
    if (this.el.itemName) this.el.itemName.textContent = held ? item.short : '道具';
    if (this.el.itemDesc) this.el.itemDesc.textContent = held ? item.desc : (item && item.shieldMs > 0 ? `护盾 ${Math.ceil(item.shieldMs / 1000)}s` : '撞道具箱获取');
    slot.title = held ? `按 F 或点击释放：${item.name}` : '赛道上的发光道具箱可拾取随机道具';
    if (item && item.noticeSeq && item.noticeSeq !== this._lastItemNoticeSeq) {
      this._lastItemNoticeSeq = item.noticeSeq;
      if (item.notice) this._toast(item.notice, 'info', 2300);
    }
  }

  _mapPlayers() {
    const base = this.livePlayers.length ? this.livePlayers : (this.room?.players || []);
    const selfId = this.session?.self?.id;
    const t = this.telemetry;
    return base.map((p) => {
      const local = p.id === selfId;
      if (local && t && Number.isFinite(Number(t.x)) && Number.isFinite(Number(t.z))) {
        return { ...p, x: t.x, z: t.z, yaw: t.yaw, local: true, status: this.race.localDnf ? 'dnf' : (this.race.localFinished ? 'finished' : 'racing') };
      }
      return { ...p, local };
    });
  }

  _syncRivals() {
    if (!this.engine || !this.engineReady || !this.session) return;
    const selfId = this.session.self.id;
    const all = this.livePlayers.length ? this.livePlayers : (this.room?.players || []);
    const me = all.find((p) => p.id === selfId);
    const list = all
      .filter((p) => p.id !== selfId && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z)))
      .map((p) => ({ id: p.id, name: p.name, color: p.color, shipId: normalizeShipId(p.shipId), x: p.x, y: p.y, z: p.z, yaw: p.yaw || 0, status: p.status, connected: p.connected, rank: p.rank, progress: p.progress }));
    this.engine.rivals(list, { rank: me?.rank || 1, total: all.length || 1 });
  }

  _renderLeaderboard() {
    const host = this.el.leaders;
    host.replaceChildren();
    const players = [...(this.livePlayers.length ? this.livePlayers : (this.room?.players || []))]
      .filter((p) => ['racing', 'finished', 'dnf'].includes(p.status))
      .sort((a, b) => (a.rank || 99) - (b.rank || 99));
    if (!players.length) return;
    const selfId = this.session?.self?.id;
    const maxProgress = Math.max(0, ...players.filter((p) => p.status === 'racing').map((p) => p.progress || 0));
    for (const p of players.slice(0, 8)) {
      const li = document.createElement('li');
      const local = p.id === selfId;
      li.className = `${local ? 'is-self' : ''} ${p.status === 'finished' ? 'is-finished' : ''}`.trim();
      const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = String(p.rank || '–');
      const dot = document.createElement('i'); dot.className = 'rival-dot'; dot.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#5ce8ff'; dot.style.color = dot.style.backgroundColor;
      const name = document.createElement('span'); name.className = 'rival-name'; name.textContent = local ? `${p.name} · 你` : p.name;
      const gap = document.createElement('span'); gap.className = 'rival-gap';
      if (p.status === 'finished') gap.textContent = '完赛';
      else if (p.status === 'dnf') gap.textContent = 'DNF';
      else if (local) gap.textContent = 'YOU';
      else if ((p.rank || 99) === 1 && (p.progress || 0) >= maxProgress) gap.textContent = 'LEAD';
      else if (maxProgress > (p.progress || 0)) gap.textContent = `+${maxProgress - (p.progress || 0)}段`;
      else gap.textContent = '同段';
      li.append(rank, dot, name, gap);
      host.appendChild(li);
    }
  }

  _updateRank() {
    const selfId = this.session?.self?.id;
    const players = this.livePlayers.length ? this.livePlayers : (this.room?.players || []);
    const me = players.find((p) => p.id === selfId);
    this.el.rankNumber.textContent = String(me?.rank || 1);
    this.el.rankTotal.textContent = String(players.length || 1);
    this.el.mapCount.textContent = `${players.length || 1} 艘`;
  }

  _onSector(evt) {
    if (!this.race.active || !this.track) return;
    const total = this.track.checkpoints.length;
    let eyebrow, title, sub;
    if (evt.type === 'checkpoint') {
      const cp = this.track.checkpoints[evt.index];
      const next = evt.checkpoint < total ? `下一目标 · 检查点 0${evt.checkpoint + 1}` : '下一目标 · 终点 FINISH';
      eyebrow = `CHECKPOINT 0${evt.checkpoint} / 0${total}`;
      title = `检查点 0${evt.checkpoint} 已通过`;
      sub = `${cp.nameZh} ${cp.nameEn} · ${next}`;
    } else if (evt.type === 'lap') {
      eyebrow = 'LAP COMPLETE';
      title = `第 ${Math.min(evt.lap, this.race.laps)} 圈完成`;
      sub = evt.lap >= this.race.laps ? '冲线计时中…' : '下一圈继续按序通过 01 → 02 → 03，再冲过 FINISH';
    } else return;
    this.el.sectorToast.replaceChildren();
    const small = document.createElement('small'); small.textContent = eyebrow;
    const strong = document.createElement('b'); strong.textContent = title;
    const span = document.createElement('span'); span.textContent = sub;
    this.el.sectorToast.append(small, strong, span);
    this.el.sectorToast.hidden = true;
    void this.el.sectorToast.offsetWidth;
    this.el.sectorToast.hidden = false;
    clearTimeout(this._sectorTimer);
    this._sectorTimer = setTimeout(() => { this.el.sectorToast.hidden = true; }, 1900);
  }

  _onEngineFinish(result) {
    if (!this.race.active || this.race.localFinished || this.race.localDnf) return;
    if (result.finished !== false) {
      this.race.localFinished = true;
      this.race.finishPayload = {
        type: 'finish', totalMs: Math.max(0, Math.round(Number(result.totalMs) || 0)),
        bestLapMs: Math.max(0, Math.round(Number(result.bestLapMs) || 0)),
        topSpeedKph: clamp(Math.round(Number(result.topSpeedKph) || 0), 0, 1000),
        collisions: Math.max(0, Math.round(Number(result.collisions) || 0)),
        lapTimesMs: (result.lapTimesMs || []).slice(0, 3).map((v) => Math.max(0, Math.round(Number(v) || 0))),
      };
      this.controls.clear();
      this._showFinishBanner('已冲线！', '等待其他选手完赛…');
      this._toast(`完赛用时 ${formatRaceTime(result.totalMs)} · 正在确认名次`, 'ok', 3000);
    } else {
      this.race.localDnf = true;
      this.race.finishPayload = { type: 'retire', reason: 'SHIELD' };
      this.controls.clear();
      this._showFinishBanner('护盾耗尽', '本局未完赛 · 等待其他选手完赛…');
    }
    if (this.ws.isOpen) this.ws.send(this.race.finishPayload);
  }

  _showFinishBanner(title, text) {
    this.el.finishBannerTitle.textContent = title;
    this.el.finishBannerText.textContent = text;
    this.el.finishBanner.hidden = false;
    this.el.countdownOverlay.classList.add('is-done');
  }

  _onSnapshot(msg) {
    if (!this.session) return;
    if (this.race.id && msg.raceId && msg.raceId !== this.race.id) return;
    if (Array.isArray(msg.players)) this.livePlayers = msg.players;
    if (msg.phase) this.race.serverPhase = msg.phase;
    if (this.race.active) this.phase = this.race.serverPhase === 'racing' || this.phase === 'racing' ? 'racing' : this.phase;
    const me = this.livePlayers.find((p) => p.id === this.session.self.id);
    if (me && typeof me.controllerConnected === 'boolean') {
      if (this.phone.connected && !me.controllerConnected) this.controls.clearAnalog();
      this.phone.connected = !!me.controllerConnected;
      this._syncControllerUi();
    }
    if (me?.status === 'finished' && !this.race.localFinished) {
      this.race.localFinished = true;
      this._showFinishBanner('已冲线！', `实时第 ${me.rank || 1} 名 · 等待其他选手完赛…`);
    } else if (me?.status === 'dnf' && !this.race.localDnf) {
      this.race.localDnf = true;
      this._showFinishBanner('未完赛', `${this._reasonLabel(me.finishReason)} · 等待其他选手完赛…`);
    } else if (this.race.localFinished && this.el.finishBanner.hidden === false && me?.status === 'finished') {
      this.el.finishBannerTitle.textContent = '已冲线！';
      this.el.finishBannerText.textContent = `实时第 ${me.rank || 1} 名 · 等待其他选手完赛…`;
    }
    if (this.race.active || this.phase === 'countdown') {
      this._syncRivals();
      this._renderLeaderboard();
      this._updateRank();
    }
    if (msg.phase === 'finished' && Array.isArray(msg.results) && msg.results.length) {
      this._showResults(msg.results);
    }
  }

  _onRaceFinished(msg) {
    if (!msg || !Array.isArray(msg.results)) return;
    if (msg.room) { this.room = msg.room; this._updateSessionHost(); }
    this._showResults(msg.results);
  }

  _reasonLabel(reason) {
    switch (reason) {
      case 'SHIELD': return '护盾耗尽';
      case 'DISCONNECTED': return '连接中断超时';
      case 'TIMEOUT': return '超过本局时限';
      case 'LEFT': case 'FORFEIT': return '主动退出比赛';
      default: return '未完赛';
    }
  }

  _showResults(results) {
    if (!Array.isArray(results) || !results.length || !this.session) return;
    this.el.toastHost.replaceChildren();
    this.phase = 'result';
    this.race.active = false;
    this.race.results = results;
    this.frameHandle = 0;
    if (this._unbindKeys) { this._unbindKeys(); this._unbindKeys = null; }
    this.controls.clear();
    if (this.engine) this.engine.input(NEUTRAL_INPUT);
    clearTimeout(this._sectorTimer);
    this.el.finishBanner.hidden = true;
    this.el.sectorToast.hidden = true;
    this.el.reconnectOverlay.hidden = true;
    this.el.countdownOverlay.classList.add('is-done');
    this.el.resultsOverlay.hidden = false;
    const selfId = this.session.self.id;
    const mine = results.find((r) => r.id === selfId) || results[results.length - 1];
    const finished = mine.status === 'finished';
    let title;
    if (!finished) title = '未完赛';
    else if (mine.rank === 1) title = '冠军冲线！';
    else if (mine.rank === 2) title = '银翼登台';
    else if (mine.rank === 3) title = '铜色锋芒';
    else title = `第 ${mine.rank} 名完赛`;
    this.el.resultTitle.textContent = title;
    this.el.resultTitle.classList.toggle('is-win', mine.rank === 1 && finished);
    this.el.resultSubtitle.textContent = `${this.room?.laps || this.race.laps || 1} 圈${(this.room?.laps || this.race.laps) === 1 ? '冲刺' : '正赛'} · ${this.room?.difficulty === 1 ? '专业调校' : '新秀调校'} · ${this._trackName(this.room?.trackId || this.track?.id)}`;
    this._renderResultRows(results);
    this.el.resultMeta.replaceChildren();
    const finishedCount = results.filter((r) => r.status === 'finished').length;
    const items = [
      ['参赛', `${results.length} 人`], ['完赛', `${finishedCount} 人`],
      ['你的最快圈', mine.bestLapMs ? formatRaceTime(mine.bestLapMs) : '—'],
      ['你的极速', mine.topSpeedKph ? `${mine.topSpeedKph} km/h` : '—'],
    ];
    for (const [label, value] of items) {
      const span = document.createElement('span');
      span.append(document.createTextNode(`${label} `));
      const b = document.createElement('b'); b.textContent = value; span.appendChild(b); this.el.resultMeta.appendChild(span);
    }
    this._updateResultHostControls();
  }

  _renderResultRows(results) {
    if (!Array.isArray(results)) return;
    const selfId = this.session?.self?.id;
    this.el.resultRows.replaceChildren();
    for (const r of results) {
      const row = document.createElement('div');
      row.className = `result-row${r.id === selfId ? ' is-self' : ''}${r.rank === 1 && r.status === 'finished' ? ' is-first' : ''}${r.status !== 'finished' ? ' is-dnf' : ''}`;
      const rank = document.createElement('span'); rank.className = 'res-rank'; rank.textContent = String(r.rank);
      const pilot = document.createElement('div'); pilot.className = 'res-pilot';
      const dot = document.createElement('i'); dot.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#5ce8ff';
      const name = document.createElement('b'); name.textContent = r.name + (r.id === selfId ? '（你）' : '');
      pilot.append(dot, name);
      const isHost = this.room?.players?.find((p) => p.id === r.id)?.isHost;
      if (isHost) { const badge = document.createElement('em'); badge.textContent = '房主'; pilot.appendChild(badge); }
      const time = document.createElement('div'); time.className = 'res-time';
      const main = document.createElement('b');
      if (r.status === 'finished') main.textContent = formatRaceTime(r.totalMs);
      else main.textContent = r.status === 'dnf' ? `DNF · ${this._reasonLabel(r.reason)}` : '未完赛';
      const sub = document.createElement('span');
      sub.textContent = r.status === 'finished'
        ? `最快圈 ${formatRaceTime(r.bestLapMs)} · 极速 ${r.topSpeedKph || 0} km/h`
        : `完成 ${r.lapsCompleted || 0} 圈${r.collisions != null ? ` · 碰撞 ${r.collisions}` : ''}`;
      time.append(main, sub);
      row.append(rank, pilot, time);
      this.el.resultRows.appendChild(row);
    }
  }

  _updateResultHostControls() {
    const isHost = !!this.session && this.session.self.id === this.room?.hostId;
    this.session.self.isHost = isHost;
    this.el.btnRematch.hidden = !isHost;
    this.el.btnRematch.disabled = !isHost;
    this.el.btnRematch.textContent = '再来一局';
    this.el.resultWait.hidden = isHost;
    if (!isHost) {
      const host = this.room?.players?.find((p) => p.id === this.room.hostId);
      this.el.resultWait.textContent = host ? `等待房主 ${host.name} 发起下一局…` : '等待房主发起下一局…';
    }
  }

  _requestRematch() {
    if (!this.session?.self?.isHost || this.phase !== 'result') return;
    this.el.btnRematch.disabled = true;
    this.el.btnRematch.textContent = '正在重置房间…';
    if (!this.ws.send({ type: 'rematch' })) {
      this.el.btnRematch.disabled = false;
      this.el.btnRematch.textContent = '再来一局';
      this._toast('连接尚未恢复，请稍后重试', 'error', 2400);
    }
  }

  _toggleAutoThrottle() {
    this.controls.setAutoThrottle(!this.controls.autoThrottle);
    this.el.btnAuto.setAttribute('aria-pressed', this.controls.autoThrottle ? 'true' : 'false');
    this._toast(this.controls.autoThrottle ? '自动推进已开启：无需一直按住推进键' : '自动推进已关闭：请按住键盘 W、手机“推进”按钮或前倾手机', 'info', 2100);
  }

  // ───────────────────────────── exit / cleanup ─────────────────────────────
  async _requestForfeit() {
    if (!this.race.active) return;
    const ok = await this._confirm({
      title: '退出本局比赛？', text: '现在退出将按未完赛处理，其他电脑上的玩家会继续比赛。',
      confirmLabel: '确认退出', cancelLabel: '继续比赛',
    });
    if (ok) this._leaveToHome();
  }

  async _onBrand() {
    if (this.screen === 'home') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (this.phase === 'lobby') { this._leaveToHome(); return; }
    if (this.screen === 'race' && ['countdown', 'racing'].includes(this.phase)) { await this._requestForfeit(); return; }
    if (this.phase === 'result') this._leaveToHome();
  }

  _cleanupRaceRuntime(forfeit = false) {
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
    if (this._unbindKeys) { this._unbindKeys(); this._unbindKeys = null; }
    if (this._sectorTimer) { clearTimeout(this._sectorTimer); this._sectorTimer = 0; }
    this.controls.clear();
    if (this.engine) {
      if (forfeit && this.race.active) this.engine.abort();
      this.engine.input(NEUTRAL_INPUT);
    }
  }

  _leaveToHome() {
    if (this._leaving) return;
    this._leaving = true;
    const hadActiveRace = this.race.active;
    if (this.ws.isOpen) this.ws.send({ type: 'leave' });
    this.ws.disconnect();
    clearInterval(this._heartbeatTimer); this._heartbeatTimer = 0;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = 0; }
    this._cleanupRaceRuntime(hadActiveRace);
    this.session = null;
    this.room = null;
    this._reportLanRoom('');
    this.roomTrackId = '';
    this.phase = 'home';
    this.race = this._blankRace();
    this.telemetry = null;
    this.livePlayers = [];
    this.phone = this._blankPhone();
    this._socketHello = false;
    this.reconnectAttempt = 0;
    this.el.resultsOverlay.hidden = true;
    this.el.finishBanner.hidden = true;
    this.el.reconnectOverlay.hidden = true;
    this.el.confirmLayer.hidden = true;
    this.el.phonePairLayer.hidden = true;
    this.el.btnStart.textContent = '开始比赛';
    this.el.btnRematch.hidden = false;
    this.el.btnRematch.disabled = false;
    this.el.btnRematch.textContent = '再来一局';
    this.el.resultWait.hidden = true;
    this._setHomeBusy(false);
    this._showHomeError('');
    this._setNet('offline', '未连接');
    this._showScreen('home');
    this._leaving = false;
    if (this._heroRaf) this._lastHeroDraw = 0;
  }
}

const app = new ArenaApp();
window.__hexRushArena = app;
app.init();

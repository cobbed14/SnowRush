/*!
 * HexRush 极速光轨 · 手机竞速手柄 —— 页面交互（协议 v3）
 * 依赖：config.js（可选）、js/core.js、js/ws-client.js
 * 负责：DOM 绑定、陀螺仪体感权限与采样、校准、无摇杆的大按钮（推进/刹车/漂移）、
 *       连接状态、响应电脑端遥测并在撞击时振动、重连恢复、Wake Lock、调试面板与遮罩。
 */
(function () {
  'use strict';

  const Core = window.ControllerCore;
  const Net = window.ControllerNet;
  if (!Core || !Net || !Net.ControllerConnection) {
    document.body.innerHTML = '<div style="padding:32px;color:#fff;font-size:15px;line-height:1.8;">手柄脚本加载失败：未找到 core.js / ws-client.js。请通过 <code>/controller/</code> 访问本页面。</div>';
    return;
  }
  const ControllerConnection = Net.ControllerConnection;

  const CFG = Object.assign({ wsBase: '', inputHz: 30 }, window.CONTROLLER_CONFIG || {});
  const params = Core.parseQuery(window.location.search);
  const flagOn = function (v) { return /^(1|true|yes|on)$/i.test(String(v == null ? '' : v)); };

  // 无手机时的键盘映射：W/↑ 推进、S/↓ 刹车、A/D 转向、Space 漂移、Q/E 空气制动。
  const KEY_ACTIONS = {
    KeyW: 'up', ArrowUp: 'up',
    KeyA: 'left', ArrowLeft: 'left',
    KeyS: 'down', ArrowDown: 'down',
    KeyD: 'right', ArrowRight: 'right',
    Space: 'drift',
    KeyQ: 'airLeft',
    KeyE: 'airRight'
  };

  /**
   * 输入方式：
   *   touch    —— 手机/平板/触屏设备：仅陀螺仪体感转向 + 推进/刹车/漂移大按钮
   *   keyboard —— 无触摸能力的桌面浏览器：W/A/S/D/Q/E 替代手柄
   * 可用 URL 参数强制覆盖：?input=keyboard 或 ?input=touch（亦支持 ?kb=1 / ?touch=1）
   */
  function detectInputMode() {
    const forced = String(params.input || '').toLowerCase();
    if (forced === 'keyboard' || forced === 'key' || forced === 'kb') return 'keyboard';
    if (forced === 'touch' || forced === 'phone') return 'touch';
    if (flagOn(params.keyboard) || flagOn(params.kb)) return 'keyboard';
    if (flagOn(params.touch)) return 'touch';
    const touchPoints = (typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0) || Number(navigator.msMaxTouchPoints) || 0;
    if (touchPoints > 0 || 'ontouchstart' in window) return 'touch';
    return 'keyboard';
  }

  const $ = function (id) { return document.getElementById(id); };

  const el = {
    app: $('app'),
    codeText: $('codeText'),
    statusPill: $('statusPill'),
    statusText: $('statusText'),
    rttPill: $('rttPill'),
    rttText: $('rttText'),
    tiltPill: $('tiltPill'),
    tiltText: $('tiltText'),
    hapticPill: $('hapticPill'),
    hapticText: $('hapticText'),
    wakePill: $('wakePill'),
    wakeText: $('wakeText'),
    btnTilt: $('btnTilt'),
    btnCalibrate: $('btnCalibrate'),
    btnItem: $('btnItem'),
    btnPause: $('btnPause'),
    btnRestart: $('btnRestart'),
    banner: $('banner'),
    stage: $('stage'),
    gyroHud: $('gyroHud'),
    gyroEnvWarning: $('gyroEnvWarning'),
    gyroLinkText: $('gyroLinkText'),
    gyroAngle: $('gyroAngle'),
    gyroDot: $('gyroDot'),
    raceReadout: $('raceReadout'),
    raceSpeed: $('raceSpeed'),
    raceLap: $('raceLap'),
    racePhase: $('racePhase'),
    raceShieldFill: $('raceShieldFill'),
    raceDrift: $('raceDrift'),
    raceDriftFill: $('raceDriftFill'),
    btnBrake: $('btnBrake'),
    btnDrift: $('btnDrift'),
    btnThrottle: $('btnThrottle'),
    hintBar: $('hintBar'),
    debugPanel: $('debugPanel'),
    dbgActive: $('dbgActive'),
    dbgSteer: $('dbgSteer'),
    dbgThrottle: $('dbgThrottle'),
    dbgBrake: $('dbgBrake'),
    dbgSteerOut: $('dbgSteerOut'),
    dbgThrottleOut: $('dbgThrottleOut'),
    dbgBrakeOut: $('dbgBrakeOut'),
    dbgDrift: $('dbgDrift'),
    dbgStats: $('dbgStats'),
    toast: $('toast'),
    overlayStart: $('overlayStart'),
    overlayCode: $('overlayCode'),
    overlayRejected: $('overlayRejected'),
    overlayConfirm: $('overlayConfirm'),
    startCode: $('startCode'),
    startTitle: $('startTitle'),
    keypad: $('keypad'),
    btnStartTilt: $('btnStartTilt'),
    btnStartKeyboard: $('btnStartKeyboard'),
    codeHint: $('codeHint'),
    codeInput: $('codeInput'),
    codeGo: $('codeGo'),
    codeError: $('codeError'),
    rejectedMsg: $('rejectedMsg'),
    btnRetryPair: $('btnRetryPair'),
    btnChangeCode: $('btnChangeCode'),
    confirmCancel: $('confirmCancel'),
    confirmOk: $('confirmOk')
  };

  const OVERLAYS = {
    start: el.overlayStart,
    code: el.overlayCode,
    rejected: el.overlayRejected,
    confirm: el.overlayConfirm
  };

  const state = {
    code: '',
    wsParam: String(params.ws || CFG.wsBase || '').trim(),
    debug: flagOn(params.debug),
    autostart: flagOn(params.autostart),
    started: false,
    starting: false,
    inputMode: detectInputMode(), // touch | keyboard
    mode: 'idle', // idle | tilt | keyboard
    connState: 'idle',
    connDetail: {},
    conn: null,
    wsUrl: '',
    everPaired: false,
    seq: 0,
    sendCount: 0,
    sendTimes: [],
    lastInput: null,
    lastSentAt: 0,
    ticker: null,
    paused: false,
    buttons: { brake: false, throttle: false, drift: false },
    keys: { up: false, left: false, down: false, right: false, airLeft: false, airRight: false, drift: false },
    debugInput: { active: false, steer: 0, throttle: 0, brake: 0, drift: false, kbSteer: 0, kbThrottle: 0, kbBrake: 0 },
    rtt: null,
    latencySnap: null,
    flash: null,
    rejectedMessage: '',
    wakeLock: null,
    wakeEnabled: true,
    hiddenAt: 0,
    recalTimer: null,
    lastAngle: null,
    // v3.0.2 仅手柄页生效的横屏保护：原生 Screen Orientation 锁 + 不支持时的页面内旋转兜底。
    orientationLocked: false,
    pageLandscape: false,
    landscapeResumePending: false,
    telemetry: null,
    hapticGate: Core.createHapticGate(),
    hapticsSupported: typeof navigator.vibrate === 'function',
    hapticCount: 0,
    lastHapticPattern: null,
    lastHapticAt: 0,
    hapticFlashUntil: 0,
    lastItemEventAt: 0
  };

  /* ==================================================================== *
   * 小工具：提示、横幅、遮罩
   * ==================================================================== */

  let toastTimer = null;
  let toastPending = null;
  const toastState = { kind: null, until: 0 };

  function showToastNow(text, kind, ms) {
    const dur = ms || 1800;
    el.toast.textContent = text;
    el.toast.dataset.kind = kind || 'info';
    el.toast.hidden = false;
    el.toast.style.animation = 'none';
    void el.toast.offsetWidth; // 重启动画
    el.toast.style.animation = '';
    clearTimeout(toastTimer);
    toastState.kind = kind || 'info';
    toastState.until = performance.now() + dur;
    toastTimer = setTimeout(function () {
      // 排队中的普通提示（如「配对成功」）在重要提示结束后再显示，避免关键信息被瞬间覆盖
      if (toastPending) {
        const p = toastPending;
        toastPending = null;
        showToastNow(p.text, p.kind, p.ms);
        return;
      }
      toastState.kind = null;
      toastState.until = 0;
      el.toast.hidden = true;
    }, dur);
  }

  function toast(text, opts) {
    const o = typeof opts === 'string' ? { kind: opts } : (opts || {});
    const kind = o.kind || 'info';
    // 警告/错误提示（如「体感权限被拒绝」）展示期间不被普通提示立即覆盖，而是让普通提示排队
    if (kind === 'info' && toastState.kind && toastState.kind !== 'info' && performance.now() < toastState.until) {
      toastPending = { text: text, kind: kind, ms: o.ms };
      return;
    }
    if (kind !== 'info') toastPending = null;
    showToastNow(text, kind, o.ms);
  }

  function setBanner(text, kind) {
    if (!text) {
      el.banner.hidden = true;
      return;
    }
    el.banner.hidden = false;
    el.banner.dataset.kind = kind || 'warn';
    el.banner.textContent = text;
  }

  function flashBanner(text, kind, ms) {
    state.flash = { text: text, kind: kind || 'warn', until: performance.now() + (ms || 3500) };
    updateBanner();
  }

  function updateBanner() {
    if (state.flash) {
      if (state.flash.until > performance.now()) {
        setBanner(state.flash.text, state.flash.kind);
        return;
      }
      state.flash = null;
    }
    if (state.connState === 'reconnecting') {
      const d = state.connDetail || {};
      const secs = d.delayMs != null ? Math.max(1, Math.round(d.delayMs / 1000)) : 1;
      const attempt = d.attempt || 1;
      setBanner('连接已断开，正在重连…（第 ' + attempt + ' 次，约 ' + secs + ' 秒后重试）', 'warn');
      return;
    }
    if (state.connState === 'connecting' || state.connState === 'pairing') {
      setBanner('正在连接电脑端网关并配对…', 'info');
      return;
    }
    if (state.connState === 'paired' && state.latencySnap && state.latencySnap.quality === 'poor') {
      setBanner('网络较差：往返延迟约 ' + Math.round(state.latencySnap.ema) + ' ms，操作可能滞后', 'warn');
      return;
    }
    if (state.inputMode === 'touch' && state.mode === 'tilt') {
      if (tilt.status === 'insecure') {
        setBanner('陀螺仪被浏览器拦截：当前是 HTTP 页面。请改用手机上已信任的 HTTPS 手柄地址，并用系统浏览器打开（不要用微信内置浏览器）。', 'bad');
        return;
      }
      if (tilt.status === 'denied') {
        setBanner('体感权限被拒绝：请在系统浏览器中允许“动作与方向”访问后点顶部「启用体感」重试；或改用电脑键盘。', 'bad');
        return;
      }
      if (tilt.status === 'unavailable' || tilt.status === 'error') {
        setBanner('没有收到陀螺仪数据：请改用系统 Chrome / Edge / Safari（不要用微信或内置浏览器），确认设备有方向传感器后重试；或改用电脑键盘。', 'bad');
        return;
      }
    }
    setBanner('', 'info');
  }

  function hideAllOverlays() {
    Object.keys(OVERLAYS).forEach(function (k) { OVERLAYS[k].hidden = true; });
  }

  function showOverlay(name) {
    hideAllOverlays();
    if (name && OVERLAYS[name]) OVERLAYS[name].hidden = false;
  }

  function hideOverlay(name) {
    if (OVERLAYS[name]) OVERLAYS[name].hidden = true;
  }

  /* ==================================================================== *
   * 状态展示
   * ==================================================================== */

  function setStatus(stateName, text) {
    el.statusPill.dataset.state = stateName;
    el.statusText.textContent = text;
  }

  function updateHint() {
    let text;
    if (state.mode === 'keyboard') {
      text = state.paused
        ? '已暂停 · 按 P 或点击「继续」恢复'
        : '键盘：W 推进 · A/D 转向 · S 刹车 · Space 漂移 · Q/E 空气制动';
    } else if (state.paused) text = '已暂停 · 点击「继续」恢复';
    else if (state.mode === 'tilt') {
      if (tilt.status === 'active') text = '陀螺仪转向 · 前倾推进 · 后仰刹车 · 按住漂移过弯 · 松开喷射';
      else if (tilt.status === 'insecure') text = '需要 HTTPS：当前页面被浏览器禁止访问陀螺仪 · 请改用受信任的 HTTPS 手柄地址';
      else if (tilt.status === 'requesting' || tilt.status === 'waiting') text = '正在等待体感权限 / 传感器数据…';
      else text = '陀螺仪不可用 · 请改用支持体感的浏览器或电脑键盘（不提供摇杆）';
    } else {
      text = '横屏握持 · 等待开始';
    }
    if (state.debugInput.active) text += ' · 调试输入接管中';
    el.hintBar.textContent = text;
  }

  function applyModeUI() {
    const mode = (state.mode === 'tilt' || state.mode === 'keyboard') ? state.mode : 'idle';
    document.body.dataset.mode = mode;
    updateHint();
  }

  function setTiltStatus(status) {
    tilt.status = status;
    const labels = { off: '关', requesting: '请求中', waiting: '等待数据', active: '开', denied: '被拒绝', unavailable: '不可用', error: '异常', insecure: '需 HTTPS' };
    el.tiltText.textContent = labels[status] || status;
    el.tiltPill.dataset.on = status === 'active' ? 'true' : 'false';
    const activeish = status === 'active' || status === 'waiting' || status === 'requesting';
    el.btnTilt.setAttribute('aria-pressed', activeish ? 'true' : 'false');
    el.btnTilt.classList.toggle('on', status === 'active');
    el.btnTilt.textContent = status === 'active' ? '陀螺仪已启用' : (activeish ? '请求体感…' : '启用体感');
    if (el.gyroHud) {
      el.gyroHud.dataset.state = status;
      el.gyroLinkText.textContent = status === 'active' ? '已锁定 · 倾斜即可转向' : status === 'insecure' ? '被 HTTP 安全策略拦截' : (labels[status] || status);
    }
    updateBanner();
    updateHint();
  }

  function setWake(key, label) {
    el.wakePill.dataset.on = key === 'on' ? 'true' : 'false';
    el.wakeText.textContent = label;
  }

  /* ==================================================================== *
   * 触觉反馈与大按钮
   * ==================================================================== */

  function vibrate(pattern) {
    if (!state.hapticsSupported) return false;
    try {
      return navigator.vibrate(pattern) !== false;
    } catch (e) {
      return false;
    }
  }

  function bindHoldButton(elm, onChange) {
    let activePointer = null;
    const down = function (e) {
      if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
      if (activePointer !== null) return;
      e.preventDefault();
      activePointer = e.pointerId != null ? e.pointerId : 0;
      try { elm.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件可能无活动指针 */ }
      elm.classList.add('pressed');
      onChange(true);
      sendInput(true);
    };
    const up = function (e) {
      if (activePointer === null) return;
      if (e && e.pointerId != null && e.pointerId !== activePointer) return;
      activePointer = null;
      elm.classList.remove('pressed');
      onChange(false);
      sendInput(true);
    };
    elm.addEventListener('pointerdown', down);
    elm.addEventListener('pointerup', up);
    elm.addEventListener('pointercancel', up);
    elm.addEventListener('lostpointercapture', up);
    elm.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  /* ==================================================================== *
   * 键盘控制（无手机时的桌面浏览器）
   * ==================================================================== */

  function renderKeys() {
    if (!el.keypad) return;
    Object.keys(state.keys).forEach(function (k) {
      const node = el.keypad.querySelector('[data-key="' + k + '"]');
      if (node) {
        node.classList.toggle('down', !!state.keys[k]);
        node.setAttribute('aria-pressed', state.keys[k] ? 'true' : 'false');
      }
    });
  }

  function releaseAllKeys(send) {
    let changed = false;
    Object.keys(state.keys).forEach(function (k) {
      if (state.keys[k]) {
        state.keys[k] = false;
        changed = true;
      }
    });
    if (changed) {
      renderKeys();
      if (send) sendInput(true);
    }
    return changed;
  }

  /* ==================================================================== *
   * 体感：权限、采样、校准
   * ==================================================================== */

  const tilt = {
    status: 'off', // off | requesting | waiting | active | denied | unavailable | error
    want: false,
    mapper: Core.createTiltMapper(),
    listening: false,
    samples: 0,
    last: null,
    lastAt: 0,
    watchTimer: null
  };

  /** 清空仍在缓存的体感姿态，防止传感器停更/旋转后把旧的后仰刹车当成实时输入继续重发。 */
  function neutralizeTiltOutput() {
    if (!tilt.last) return;
    tilt.last = Object.assign({}, tilt.last, { steer: 0, throttle: 0, brake: 0, deltaX: 0, deltaY: 0 });
    tilt.lastAt = performance.now();
  }

  function readAngle() {
    return Core.virtualOrientationAngle(Core.readOrientationAngle(window), state.pageLandscape);
  }

  /**
   * 体感 API 的两道门槛：1) 必须是安全上下文（HTTPS，localhost 例外）；
   * 2) 浏览器必须暴露 DeviceOrientationEvent。HTTP 局域网地址会被 Chrome/Safari
   * 直接屏蔽传感器，这不是手机硬件坏了，也不是摇杆可以替代的权限。
   */
  function gyroEnvironment() {
    const hasEvent = typeof window.DeviceOrientationEvent !== 'undefined';
    return {
      secure: window.isSecureContext !== false,
      hasDeviceOrientationEvent: hasEvent,
      needsPermissionPrompt: hasEvent && typeof window.DeviceOrientationEvent.requestPermission === 'function',
      protocol: window.location.protocol,
      origin: window.location.origin
    };
  }

  function onOrientation(ev) {
    if (!tilt.want) return;
    const out = tilt.mapper.feed({ beta: ev.beta, gamma: ev.gamma, angle: readAngle() });
    if (!out) return;
    tilt.samples += 1;
    tilt.last = out;
    tilt.lastAt = performance.now();
    if (tilt.status === 'waiting') {
      if (tilt.watchTimer) { clearTimeout(tilt.watchTimer); tilt.watchTimer = null; }
      setTiltStatus('active');
      state.mode = 'tilt';
      applyModeUI();
      toast('体感已启用，当前姿态已设为中立位');
    }
  }

  function addOrientationListener() {
    if (tilt.listening) return;
    window.addEventListener('deviceorientation', onOrientation, { passive: true });
    tilt.listening = true;
  }

  function removeOrientationListener() {
    if (!tilt.listening) return;
    window.removeEventListener('deviceorientation', onOrientation);
    tilt.listening = false;
  }

  function failTilt(status, message) {
    tilt.want = false;
    if (tilt.watchTimer) { clearTimeout(tilt.watchTimer); tilt.watchTimer = null; }
    removeOrientationListener();
    tilt.mapper.reset();
    tilt.last = null;
    tilt.samples = 0;
    setTiltStatus(status);
    // 手机端没有虚拟摇杆可降级：保留 tilt 模式、方向输入归零，等待用户重试传感器。
    if (state.started) applyModeUI();
    if (message) toast(message, { kind: 'warn', ms: 3200 });
  }

  function disableTilt(message) {
    tilt.want = false;
    if (tilt.watchTimer) { clearTimeout(tilt.watchTimer); tilt.watchTimer = null; }
    removeOrientationListener();
    tilt.mapper.reset();
    tilt.last = null;
    tilt.samples = 0;
    setTiltStatus('off');
    updateHint();
    if (message !== false) toast(message || '陀螺仪已停用', { ms: 2000 });
  }

  /**
   * 启用体感。iOS 13+ 的 requestPermission() 必须在用户手势的同步调用栈内发起，
   * 因此本函数在第一个 await 之前就直接调用 DeviceOrientationEvent.requestPermission()。
   * 返回 Promise<boolean>：是否成功进入监听（最终是否 active 由首个有效样本或超时判定）。
   */
  async function enableTilt() {
    if (tilt.status === 'active' || tilt.status === 'waiting' || tilt.status === 'requesting') {
      return tilt.status === 'active';
    }
    tilt.want = true;
    const env = gyroEnvironment();
    if (!env.secure) {
      failTilt('insecure', '当前是 HTTP 不安全页面，手机浏览器已禁用陀螺仪。请改用受信任的 HTTPS 手柄地址，并用系统浏览器打开；或改用电脑键盘。');
      return false;
    }
    if (!env.hasDeviceOrientationEvent) {
      failTilt('unavailable', '此浏览器不提供陀螺仪体感接口，请改用系统浏览器或电脑键盘');
      return false;
    }
    setTiltStatus('requesting');
    let permission = 'granted';
    try {
      if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
        permission = await window.DeviceOrientationEvent.requestPermission();
      }
    } catch (err) {
      console.warn('[tilt] requestPermission 失败', err);
      permission = 'error';
    }
    if (!tilt.want) { setTiltStatus('off'); return false; }
    if (permission !== 'granted') {
      if (permission === 'denied') failTilt('denied', '体感权限被拒绝，请在浏览器设置中允许后重试，或改用电脑键盘');
      else failTilt('error', '无法获取体感权限（需要 HTTPS 与用户点击），请用系统浏览器重试或改用电脑键盘');
      return false;
    }
    tilt.samples = 0;
    tilt.last = null;
    tilt.mapper.reset();
    setTiltStatus('waiting');
    addOrientationListener();
    if (tilt.watchTimer) clearTimeout(tilt.watchTimer);
    tilt.watchTimer = setTimeout(function () {
      tilt.watchTimer = null;
      if (tilt.want && tilt.status === 'waiting' && tilt.samples === 0) {
        failTilt('unavailable', '未检测到陀螺仪数据（设备无传感器或浏览器限制），请改用系统浏览器或电脑键盘');
      }
    }, 1800);
    return true;
  }

  function calibrateNow(fromButton) {
    if (tilt.status === 'active' && tilt.last) {
      tilt.mapper.calibrate();
      // 立即把输出归零，避免传感器事件暂停时仍沿用旧姿态；后续样本到达后由映射器继续计算
      neutralizeTiltOutput();
      sendInput(true);
      toast('已校准：当前姿态设为中立位');
      return true;
    }
    if (fromButton !== false) {
      toast(tilt.status === 'requesting' || tilt.status === 'waiting' ? '体感尚未就绪，请稍候' : '体感未启用，无法校准；可点击「启用体感」', { kind: 'warn' });
    }
    return false;
  }

  function scheduleRecalibrate(delay, why) {
    if (state.recalTimer) clearTimeout(state.recalTimer);
    state.recalTimer = setTimeout(function () {
      state.recalTimer = null;
      if (tilt.status === 'active' && tilt.want) {
        tilt.mapper.calibrate();
        neutralizeTiltOutput();
        sendInput(true);
        if (why) toast(why, { ms: 1600 });
      }
    }, delay);
  }

  function pageIsVisible() {
    return document.visibilityState !== 'hidden';
  }

  function viewportIsPortrait() {
    try {
      if (typeof window.matchMedia === 'function') return window.matchMedia('(orientation: portrait)').matches;
    } catch (e) { /* ignore */ }
    return window.innerHeight > window.innerWidth;
  }

  /**
   * v3.0.2：只有「触屏手柄页 + 已开始操控 + 页面在前台 + 物理视口为竖屏」时，
   * 才加 html.hr-page-landscape 用 CSS 将界面顺时针旋转 90°；不改手机任何系统设置。
   * 一旦真实横屏、手柄页切后台、离开页面或回到桌面，这个 class 立即移除。
   */
  function updatePageLandscape() {
    const want = Core.shouldHoldPageLandscape({
      inputMode: state.inputMode,
      started: state.started,
      visible: pageIsVisible(),
      portrait: viewportIsPortrait()
    });
    if (state.pageLandscape === want) return false;
    state.pageLandscape = want;
    try { document.documentElement.classList.toggle('hr-page-landscape', want); } catch (e) { /* ignore */ }
    return true;
  }

  function onOrientationChange() {
    updatePageLandscape();
    const angle = readAngle();
    if (state.lastAngle === angle) return;
    state.lastAngle = angle;
    if (tilt.want && (tilt.status === 'active' || tilt.status === 'waiting')) {
      neutralizeTiltOutput();
      sendInput(true);
      scheduleRecalibrate(450, '屏幕方向变化，已重新校准');
    }
  }

  function syncViewportState() {
    onOrientationChange();
    updateLiveUI();
  }

  function bindOrientationEvents() {
    try {
      if (screen.orientation && typeof screen.orientation.addEventListener === 'function') {
        screen.orientation.addEventListener('change', syncViewportState);
      }
    } catch (e) { /* ignore */ }
    window.addEventListener('orientationchange', function () {
      setTimeout(syncViewportState, 60);
    });
    window.addEventListener('resize', function () {
      setTimeout(syncViewportState, 60);
      updateLiveUI();
    });
  }

  /* ==================================================================== *
   * 全屏 / 方向锁定 / Wake Lock
   * ==================================================================== */

  /** 返回 Promise<boolean>：是否真正进入全屏（iOS Safari 等不支持时 false）。 */
  function requestFullscreenSafe() {
    return new Promise(function (resolve) {
      try {
        const de = document.documentElement;
        if (document.fullscreenElement) { resolve(true); return; }
        if (!de || typeof de.requestFullscreen !== 'function') { resolve(false); return; }
        let p = null;
        try {
          p = de.requestFullscreen({ navigationUI: 'hide' });
        } catch (e) {
          try { p = de.requestFullscreen(); } catch (e2) { resolve(false); return; }
        }
        if (p && typeof p.then === 'function') {
          p.then(function () { resolve(true); }).catch(function () {
            // options 形式在个别旧内核上可能被拒绝，退回无参数调用再试一次。
            try {
              const retry = de.requestFullscreen();
              if (retry && typeof retry.then === 'function') {
                retry.then(function () { resolve(true); }).catch(function () { resolve(false); });
              } else resolve(!!document.fullscreenElement);
            } catch (e2) { resolve(false); }
          });
        } else resolve(!!document.fullscreenElement);
      } catch (e) { resolve(false); }
    });
  }

  /** 返回 Promise<boolean>：浏览器是否接受原生横屏锁定（需全屏 + 支持 Screen Orientation API）。 */
  function lockLandscapeSafe() {
    return new Promise(function (resolve) {
      try {
        if (!screen.orientation || typeof screen.orientation.lock !== 'function') { resolve(false); return; }
        const p = screen.orientation.lock('landscape');
        if (p && typeof p.then === 'function') {
          p.then(function () { resolve(true); }).catch(function () { resolve(false); });
        } else resolve(true);
      } catch (e) { resolve(false); }
    });
  }

  function orientationDelay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * 只在「已开始操控的触屏手柄页且在前台」申请锁：先全屏，再锁横屏，失败短暂重试一次。
   * 无论原生锁是否成功，只要视口仍为竖屏就由 updatePageLandscape() 的页面内旋转兜底，
   * 因此不支持 orientation.lock 的浏览器（如 iOS Safari）也不会被竖屏遮罩打断。
   */
  function acquireLandscapeHold() {
    if (state.inputMode !== 'touch' || !state.started || !pageIsVisible()) return Promise.resolve(false);
    updatePageLandscape();
    const fullscreenReady = document.fullscreenElement ? Promise.resolve(true) : requestFullscreenSafe();
    return fullscreenReady.then(function (fs) {
      if (!fs || !state.started || state.inputMode !== 'touch' || !pageIsVisible()) return false;
      return lockLandscapeSafe().then(function (locked) {
        if (locked) return true;
        return orientationDelay(180).then(function () {
          if (!state.started || !pageIsVisible()) return false;
          return lockLandscapeSafe();
        });
      });
    }).then(function (locked) {
      state.orientationLocked = !!locked;
      if (locked) state.landscapeResumePending = false;
      updatePageLandscape();
      return !!locked;
    }).catch(function () {
      state.orientationLocked = false;
      updatePageLandscape();
      return false;
    });
  }

  /** 页面切后台/离开时主动释放原生方向锁；页面内 CSS 保护只随页面隐藏自动撤掉。 */
  function releaseLandscapeHold() {
    state.orientationLocked = false;
    try {
      if (screen.orientation && typeof screen.orientation.unlock === 'function') screen.orientation.unlock();
    } catch (e) { /* ignore */ }
    updatePageLandscape();
  }

  async function requestWakeLock() {
    if (!state.wakeEnabled) return;
    if (!('wakeLock' in navigator) || !navigator.wakeLock) {
      setWake('unsupported', '不支持');
      return;
    }
    if (state.wakeLock) return;
    if (document.visibilityState !== 'visible') return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (document.visibilityState !== 'visible') {
        try { sentinel.release(); } catch (e) { /* ignore */ }
        return;
      }
      state.wakeLock = sentinel;
      setWake('on', '开');
      sentinel.addEventListener('release', function () {
        if (state.wakeLock === sentinel) {
          state.wakeLock = null;
          // Some Android browsers release a screen wake lock after a while or
          // during a transient visibility change. Keep the controller awake by
          // re-acquiring it while the page is visibly paired, instead of silently
          // letting the screen sleep and freezing the sensor/WebSocket timers.
          if (document.visibilityState === 'visible' && state.started && state.wakeEnabled) {
            setWake('off', '重新获取…');
            setTimeout(function () {
              if (state.started && state.wakeEnabled && !state.wakeLock && document.visibilityState === 'visible') {
                requestWakeLock();
              }
            }, 600);
          } else {
            setWake('off', '关');
          }
        }
      });
    } catch (err) {
      console.warn('[wakelock] 申请失败：' + (err && err.message));
      setWake('denied', '未授权');
    }
  }

  function releaseWakeLock() {
    const s = state.wakeLock;
    state.wakeLock = null;
    if (s) {
      try {
        const p = s.release();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) { /* ignore */ }
    }
    setWake('off', '关');
  }

  /* ==================================================================== *
   * 连接管理
   * ==================================================================== */

  function buildConnUrl() {
    return Core.buildWsUrl({
      pageProtocol: window.location.protocol,
      pageHost: window.location.host,
      hostname: window.location.hostname,
      code: state.code,
      wsParam: state.wsParam
    });
  }

  function isPaired() {
    return !!(state.conn && state.conn.state === 'paired');
  }

  function startConnection() {
    if (state.conn) {
      try { state.conn.stop(); } catch (e) { /* ignore */ }
      state.conn = null;
    }
    stopTicker();
    let url;
    try {
      url = buildConnUrl();
    } catch (err) {
      state.connState = 'invalid';
      setStatus('rejected', '地址无效');
      showRejected('连接地址无效：' + err.message);
      return;
    }
    state.wsUrl = url;
    hideOverlay('rejected');
    const conn = new ControllerConnection({
      url: url,
      onState: onConnState,
      onMessage: onServerMessage,
      onLatency: onLatency,
      log: function (t) { if (state.debug) console.log('[conn] ' + t); }
    });
    state.conn = conn;
    conn.start();
  }

  function onConnState(s, detail) {
    const d = detail || {};
    state.connState = s;
    state.connDetail = d;

    switch (s) {
      case 'idle': setStatus('idle', '未连接'); break;
      case 'connecting': setStatus('connecting', d.reconnect ? '重连中…' : '连接中…'); break;
      case 'pairing': setStatus('pairing', '配对中…'); break;
      case 'paired': setStatus('paired', '已连接'); break;
      case 'reconnecting': {
        const secs = Math.max(1, Math.round((d.delayMs || 0) / 1000));
        setStatus('reconnecting', '重连 ' + secs + 's');
        break;
      }
      case 'rejected': setStatus('rejected', '配对失败'); break;
      case 'stopped': setStatus('idle', '未连接'); break;
      default: setStatus('idle', s);
    }

    if (s === 'paired') {
      hideAllOverlays();
      startTicker();
      requestWakeLock();
      if (state.everPaired) toast('已重新连接');
      else toast('配对成功，开始控制');
      state.everPaired = true;
      sendInput(true); // 配对成功后立即上报当前状态
    } else {
      stopTicker();
      if (s === 'rejected') {
        showRejected(d.message || '配对失败');
      }
      if (s === 'stopped' || s === 'idle') {
        if (state.everPaired) setStatus('idle', '未连接');
      }
    }
    updateBanner();
    updateLiveUI();
  }

  function onServerMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'paired') return;
    if (msg.type === 'error') {
      const text = typeof msg.message === 'string' && msg.message ? msg.message : '服务端返回错误';
      if (state.connState === 'rejected' || !state.everPaired) {
        showRejected(text);
      } else {
        flashBanner('服务端错误：' + text, 'bad', 3500);
        toast('服务端错误：' + text, { kind: 'bad', ms: 2200 });
      }
      return;
    }
    if (msg.type === 'race_state') {
      state.telemetry = msg;
      // 新一局倒计时：清除上一局撞击计数门控。
      if (msg.phase === 'countdown' && Number(msg.lap) <= 1) {
        state.hapticGate.reset();
        el.raceReadout.classList.remove('is-impact');
      }
      if (msg.impact === true) {
        const now = performance.now();
        const pattern = state.hapticGate.accept(msg, now);
        if (pattern) {
          vibrate(pattern);
          state.hapticCount += 1;
          state.lastHapticPattern = pattern;
          state.lastHapticAt = Date.now();
          state.hapticFlashUntil = now + 320;
        }
      }
      updateLiveUI();
      return;
    }
    if (msg.type === 'event' || msg.type === 'ack' || msg.type === 'state') {
      if (state.debug) console.log('[server]', msg);
    }
  }

  function onLatency(rtt, snap) {
    state.rtt = rtt;
    state.latencySnap = snap;
    const shown = snap && snap.ema != null ? Math.round(snap.ema) : Math.round(rtt);
    el.rttText.textContent = String(shown);
    el.rttPill.dataset.quality = snap ? snap.quality : 'unknown';
    updateBanner();
  }

  function showRejected(message) {
    state.rejectedMessage = message || '配对失败';
    el.rejectedMsg.textContent = state.rejectedMessage;
    showOverlay('rejected');
  }

  /* ==================================================================== *
   * 输入合成与 30Hz 发送
   * ==================================================================== */

  function computeInput() {
    const dbg = state.debugInput;
    const throttleButton = state.buttons.throttle || state.keys.up;
    const brakeButton = state.buttons.brake || state.keys.down;
    let base;
    if (dbg.active) {
      base = {
        steer: Core.clamp(dbg.steer + dbg.kbSteer, -1, 1),
        throttle: Core.clamp(dbg.throttle + dbg.kbThrottle, 0, 1),
        brake: Core.clamp(dbg.brake + dbg.kbBrake, 0, 1),
        drift: dbg.drift ? 1 : 0
      };
    } else if (state.mode === 'tilt' && Core.isTiltSampleFresh(tilt, performance.now())) {
      base = { steer: tilt.last.steer, throttle: tilt.last.throttle, brake: tilt.last.brake };
      // 明确的“推进”按钮必须能覆盖体感误判出的刹车；若同时按住刹车按钮/键盘 S，
      // 仍由显式刹车优先。这样旋转瞬间的旧姿态不会让手机油门静默失效。
      if (throttleButton && !brakeButton) base.brake = 0;
    } else if (state.mode === 'keyboard') {
      const k = state.keys;
      base = {
        steer: (k.right ? 1 : 0) - (k.left ? 1 : 0),
        throttle: k.up ? 1 : 0,
        brake: k.down ? 1 : 0
      };
    } else {
      base = { steer: 0, throttle: 0, brake: 0 };
    }
    return Core.composeInput({
      base: base,
      throttleButton: throttleButton,
      brakeButton: brakeButton,
      driftButton: state.buttons.drift || state.keys.drift,
      airbrakeLeft: state.keys.airLeft,
      airbrakeRight: state.keys.airRight
    });
  }

  function recordSendTime(now) {
    const arr = state.sendTimes;
    arr.push(now);
    while (arr.length && now - arr[0] > 1000) arr.shift();
  }

  function sendInput(immediate) {
    const conn = state.conn;
    if (!conn || conn.state !== 'paired') return false;
    const seq = state.seq + 1;
    const msg = Core.buildInputMessage(seq, computeInput());
    const ok = conn.send(msg);
    if (!ok) return false;
    state.seq = seq;
    state.sendCount += 1;
    state.lastInput = msg;
    state.lastSentAt = performance.now();
    recordSendTime(state.lastSentAt);
    return true;
  }

  function startTicker() {
    if (state.ticker) return;
    const period = 1000 / (Number(CFG.inputHz) > 0 ? Number(CFG.inputHz) : 30);
    let next = performance.now() + period;
    const loop = function () {
      state.ticker = null;
      const conn = state.conn;
      if (!conn || conn.state !== 'paired') return;
      const now = performance.now();
      if (next < now - period) next = now; // 页面被节流后重整相位，不突发补发
      sendInput(false);
      next += period;
      const delay = Math.max(0, next - performance.now());
      state.ticker = setTimeout(loop, delay);
    };
    state.ticker = setTimeout(loop, period);
  }

  function stopTicker() {
    if (state.ticker) {
      clearTimeout(state.ticker);
      state.ticker = null;
    }
  }

  /* ==================================================================== *
   * 操作：暂停、重开、校准、体感开关
   * ==================================================================== */

  function updatePauseUI() {
    el.btnPause.setAttribute('aria-pressed', state.paused ? 'true' : 'false');
    el.btnPause.textContent = state.paused ? '继续' : '暂停';
    el.btnPause.classList.toggle('on', state.paused);
    updateHint();
  }

  function togglePause(force) {
    state.paused = typeof force === 'boolean' ? force : !state.paused;
    updatePauseUI();
    // 暂停为显式白名单事件，主机据此冻结/恢复 HexGL；输入帧继续以 30Hz 上报操控状态。
    if (state.conn && state.conn.state === 'paired') state.conn.send(Core.buildPauseToggleEvent());
    sendInput(true);
    return state.paused;
  }

  function askRestart() {
    if (!isPaired()) {
      toast('尚未连接电脑端，无法重开', { kind: 'warn' });
      return false;
    }
    releaseAllKeys(true); // 打开确认框时松开仍按住的键盘按键，避免重开后角色继续前进/转向
    showOverlay('confirm');
    return true;
  }

  /** v10：通知电脑端释放当前持有的道具；未持有时由赛车端安全忽略。 */
  function useItem() {
    if (!isPaired()) {
      toast('尚未连接电脑端，无法使用道具', { kind: 'warn' });
      return false;
    }
    const sent = state.conn.send(Core.buildUseItemEvent());
    if (sent) {
      state.lastItemEventAt = performance.now();
      if (el.btnItem) {
        el.btnItem.classList.add('is-used');
        setTimeout(function () { if (el.btnItem) el.btnItem.classList.remove('is-used'); }, 180);
      }
    } else {
      toast('道具指令发送失败，请确认连接', { kind: 'warn' });
    }
    return sent;
  }

  function doRestart() {
    hideOverlay('confirm');
    const conn = state.conn;
    if (!conn || conn.state !== 'paired') {
      toast('尚未连接电脑端，无法重开', { kind: 'warn' });
      return false;
    }
    state.paused = false;
    updatePauseUI();
    const ok = conn.send(Core.buildRestartEvent());
    if (ok) {
      toast('已发送重开指令');
      sendInput(true);
    } else {
      toast('发送失败，请检查连接', { kind: 'bad' });
    }
    return ok;
  }

  function onTiltButton() {
    if (tilt.status === 'active') {
      calibrateNow(true);
      return;
    }
    if (tilt.status === 'waiting' || tilt.status === 'requesting') {
      toast('正在等待陀螺仪数据，请稍候', { ms: 1400 });
      return;
    }
    enableTilt().then(function (ok) {
      if (!ok) return;
      if (tilt.status === 'waiting') toast('正在等待传感器数据…', { ms: 1400 });
    }).catch(function () {
      failTilt('error', '启用陀螺仪失败，请改用支持体感的系统浏览器或电脑键盘');
    });
  }

  /* ==================================================================== *
   * 开始流程
   * ==================================================================== */

  function beginSession() {
    if (state.started) return;
    state.started = true;
    updatePageLandscape();
    hideAllOverlays();
    applyModeUI();
    startConnection();
    requestWakeLock();
  }

  function onStartTilt() {
    if (state.starting) return;
    state.starting = true;
    state.mode = 'tilt';
    hideAllOverlays();
    applyModeUI();
    // 必须在点击手势的同步调用栈中发起权限请求（iOS 13+ 要求）
    const enabling = enableTilt();
    beginSession();
    // 全屏请求同样在本次点击手势内同步发出；成功后才会申请原生横屏锁，失败由页面内旋转兜底。
    acquireLandscapeHold();
    enabling.then(function () {
      state.starting = false;
    }).catch(function () {
      state.starting = false;
      failTilt('error', '启用陀螺仪失败，请改用支持体感的系统浏览器或电脑键盘');
    });
  }

  function onStartKeyboard() {
    if (state.started) return;
    if (state.inputMode === 'keyboard') {
      // 桌面无手机：不进入全屏/横屏锁定，直接进入键盘控制
      state.mode = 'keyboard';
      if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
      beginSession();
      return;
    }
    // 手机端只允许陀螺仪操控，不存在虚拟摇杆分支。
    onStartTilt();
  }

  function autostartGo() {
    state.mode = state.inputMode === 'keyboard' ? 'keyboard' : 'tilt';
    beginSession();
    if (state.mode === 'tilt') enableTilt().catch(function () { failTilt('error', '启用陀螺仪失败'); });
  }

  /* ==================================================================== *
   * 配对码输入
   * ==================================================================== */

  function applyCode(raw, fromOverlaySubmit) {
    const v = Core.validateCode(raw);
    if (!v.ok) {
      el.codeError.textContent = v.error;
      return false;
    }
    el.codeError.textContent = '';
    state.code = v.code;
    el.codeText.textContent = v.code;
    el.startCode.textContent = v.code;
    if (fromOverlaySubmit) {
      if (state.started) {
        // 已在运行中更换配对码：重建连接（内部会停止旧连接）
        hideAllOverlays();
        startConnection();
      } else {
        showOverlay('start');
      }
      return true;
    }
    // 页面初始化时调用
    if (state.autostart) {
      autostartGo();
    } else {
      showOverlay('start');
    }
    return true;
  }

  function submitCode() {
    const raw = el.codeInput.value;
    if (raw && /^\d{4}$/.test(raw)) {
      const ok = applyCode(raw, true);
      if (ok) el.codeInput.blur();
    } else {
      el.codeError.textContent = Core.validateCode(raw).error;
      el.codeInput.focus();
    }
  }

  /* ==================================================================== *
   * 桌面调试面板与键盘模拟（?debug=1）
   * ==================================================================== */

  function setDebugActive(on) {
    state.debugInput.active = !!on;
    el.dbgActive.checked = state.debugInput.active;
    updateHint();
  }

  function syncDebugSliders() {
    const d = state.debugInput;
    d.steer = Number(el.dbgSteer.value) || 0;
    d.throttle = Number(el.dbgThrottle.value) || 0;
    d.brake = Number(el.dbgBrake.value) || 0;
    d.drift = !!(el.dbgDrift && el.dbgDrift.checked);
    el.dbgSteerOut.textContent = d.steer.toFixed(2);
    el.dbgThrottleOut.textContent = d.throttle.toFixed(2);
    el.dbgBrakeOut.textContent = d.brake.toFixed(2);
  }

  function setupDebug() {
    if (!state.debug) return;
    el.debugPanel.hidden = false;
    syncDebugSliders();
    [el.dbgSteer, el.dbgThrottle, el.dbgBrake].forEach(function (r) {
      r.addEventListener('input', function () {
        syncDebugSliders();
        if (!state.debugInput.active) setDebugActive(true);
      });
    });
    el.dbgActive.addEventListener('change', function () {
      setDebugActive(el.dbgActive.checked);
    });
    if (el.dbgDrift) {
      el.dbgDrift.addEventListener('change', function () {
        state.debugInput.drift = el.dbgDrift.checked;
        if (el.dbgDrift.checked && !state.debugInput.active) setDebugActive(true);
        sendInput(true);
      });
    }
  }

  function resetDebugKey(code) {
    const d = state.debugInput;
    switch (code) {
      case 'ArrowLeft': case 'KeyA': if (d.kbSteer < 0) d.kbSteer = 0; break;
      case 'ArrowRight': case 'KeyD': if (d.kbSteer > 0) d.kbSteer = 0; break;
      case 'ArrowUp': case 'KeyW': d.kbThrottle = 0; break;
      case 'ArrowDown': case 'KeyS': d.kbBrake = 0; break;
      case 'Space': d.drift = false; break;
      default: break;
    }
  }

  function onKeyDown(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) {
      if (t === el.codeInput && e.key === 'Enter') {
        submitCode();
      }
      return;
    }
    if (state.debug) {
      const d = state.debugInput;
      let handled = true;
      let analog = true;
      switch (e.code) {
        case 'ArrowLeft': case 'KeyA': d.kbSteer = -1; break;
        case 'ArrowRight': case 'KeyD': d.kbSteer = 1; break;
        case 'ArrowUp': case 'KeyW': d.kbThrottle = 1; break;
        case 'ArrowDown': case 'KeyS': d.kbBrake = 1; break;
        case 'Space': d.drift = true; break;
        case 'KeyP': analog = false; if (!e.repeat) togglePause(); break;
        case 'KeyC': analog = false; if (!e.repeat) calibrateNow(true); break;
        case 'KeyR': analog = false; if (!e.repeat) askRestart(); break;
        case 'KeyF': analog = false; if (!e.repeat) useItem(); break;
        case 'Escape': analog = false; hideOverlay('confirm'); break;
        default: handled = false;
      }
      if (!handled) return;
      e.preventDefault();
      if (analog && !d.active) setDebugActive(true);
      return;
    }
    if (state.inputMode !== 'keyboard') return;

    // ---------- 无手机时的键盘控制：W 推进 A/D 转向 S 刹车 Space 漂移 Q/E 空气制动 ----------
    if (e.code === 'Escape') {
      if (!el.overlayConfirm.hidden) {
        e.preventDefault();
        hideOverlay('confirm');
      }
      return;
    }
    if (!state.started) {
      // 开始说明页：Enter 直接开始（与点击「用键盘开始」等价）
      if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !el.overlayStart.hidden && !e.repeat) {
        e.preventDefault();
        onStartKeyboard();
      }
      return;
    }
    if (!el.overlayConfirm.hidden) {
      if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !e.repeat) {
        e.preventDefault();
        doRestart();
      } else if (KEY_ACTIONS[e.code] || e.code === 'KeyP' || e.code === 'KeyR') {
        e.preventDefault(); // 确认框打开期间不产生驾驶输入
      }
      return;
    }
    if (e.code === 'KeyP') {
      e.preventDefault();
      if (!e.repeat) togglePause();
      return;
    }
    if (e.code === 'KeyR') {
      e.preventDefault();
      if (!e.repeat) askRestart();
      return;
    }
    if (e.code === 'KeyF') {
      e.preventDefault();
      if (!e.repeat) useItem();
      return;
    }
    const action = KEY_ACTIONS[e.code];
    if (!action) return;
    e.preventDefault();
    if (!state.keys[action]) {
      state.keys[action] = true;
      renderKeys();
      sendInput(true); // 按键变化立即发送，不等 33ms 节拍
    }
  }

  function onKeyUp(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (state.debug) {
      const analog = ['ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD', 'ArrowUp', 'KeyW', 'ArrowDown', 'KeyS', 'Space'].indexOf(e.code) >= 0;
      if (!analog) return;
      e.preventDefault();
      resetDebugKey(e.code);
      return;
    }
    if (state.inputMode !== 'keyboard') return;
    const action = KEY_ACTIONS[e.code];
    if (!action) return;
    if (state.keys[action]) {
      e.preventDefault();
      state.keys[action] = false;
      renderKeys();
      sendInput(true);
    } else if (state.started) {
      e.preventDefault(); // 避免焦点在按钮上时空格触发按钮点击
    }
  }

  /* ==================================================================== *
   * 周期性 UI 刷新（10Hz）
   * ==================================================================== */

  function sendRateHz() {
    const now = performance.now();
    while (state.sendTimes.length && now - state.sendTimes[0] > 1000) state.sendTimes.shift();
    return state.sendTimes.length;
  }

  function updateLiveUI() {
    if (state.flash) updateBanner();
    const now = performance.now();

    // 陀螺仪姿态仪只做可视化，不接收任何触摸输入。
    const steer = (tilt.status === 'active' && tilt.last) ? Core.clamp(tilt.last.steer, -1, 1) : 0;
    if (el.gyroDot) el.gyroDot.style.left = (50 + steer * 39).toFixed(1) + '%';
    if (el.gyroAngle) {
      const degrees = (tilt.status === 'active' && tilt.last) ? Math.asin(Core.clamp(tilt.last.deltaX, -1, 1)) * 180 / Math.PI : 0;
      el.gyroAngle.textContent = (degrees > 0 ? '+' : '') + Math.round(degrees) + '°';
    }

    // 电脑端遥测：速度 / 圈数 / 护盾 / 漂移充能 / 撞击反馈。
    const tm = state.telemetry;
    if (tm) {
      el.raceSpeed.textContent = String(Math.max(0, Math.round(Number(tm.speed) || 0)));
      el.raceLap.textContent = (Number(tm.lap) || 1) + ' / ' + (Number(tm.maxLaps) || 3);
      const phaseNames = { countdown: '倒计时', racing: '竞速中', paused: '已暂停', finished: '已冲线' };
      el.racePhase.textContent = phaseNames[tm.phase] || '竞速中';
      el.raceShieldFill.style.width = Math.round(Core.clamp(Number(tm.shield) == null ? 100 : Number(tm.shield), 0, 100)) + '%';
      el.raceShieldFill.style.background = Number(tm.shield) < 30 ? 'linear-gradient(90deg,#ff634f,#ffb547)' : '';
      const charge = Core.clamp(Number(tm.driftCharge) || 0, 0, 1);
      el.raceDriftFill.style.width = Math.round(charge * 100) + '%';
      el.raceDrift.classList.toggle('active', tm.driftActive === true);
    }
    const impact = now < state.hapticFlashUntil;
    el.app.classList.toggle('impact-flash', impact);
    el.raceReadout.classList.toggle('is-impact', impact);
    if (el.hapticPill) {
      el.hapticPill.dataset.on = state.hapticsSupported ? 'true' : 'false';
      el.hapticText.textContent = state.hapticsSupported ? (state.hapticCount > 0 ? '已触发 ' + state.hapticCount : '就绪') : '不支持';
    }
    if (!state.debug) return;
    const li = state.lastInput;
    const parts = [
      'state=' + state.connState,
      'seq=' + state.seq,
      'tx=' + sendRateHz() + 'Hz',
      'rtt=' + (state.rtt == null ? '--' : Math.round(state.rtt) + 'ms'),
      'mode=' + state.mode,
      'tilt=' + tilt.status + (tilt.status === 'active' ? '#' + tilt.samples : ''),
      'haptic=' + state.hapticCount + (state.hapticsSupported ? '' : '(unsupported)')
    ];
    if (li) {
      parts.push('out={s:' + li.steer.toFixed(2) + ',t:' + li.throttle.toFixed(2) + ',b:' + li.brake.toFixed(2) + ',a:' + li.airbrake.toFixed(2) + ',d:' + li.drift.toFixed(2) + '}');
    }
    el.dbgStats.textContent = parts.join(' ');
  }

  /* ==================================================================== *
   * 事件绑定与初始化
   * ==================================================================== */

  function bindUI() {
    bindHoldButton(el.btnBrake, function (down) { state.buttons.brake = down; });
    bindHoldButton(el.btnThrottle, function (down) { state.buttons.throttle = down; });
    bindHoldButton(el.btnDrift, function (down) { state.buttons.drift = down; });

    el.btnTilt.addEventListener('click', onTiltButton);
    el.btnCalibrate.addEventListener('click', function () { calibrateNow(true); });
    if (el.btnItem) el.btnItem.addEventListener('click', function () { useItem(); });
    el.btnPause.addEventListener('click', function () { togglePause(); });
    el.btnRestart.addEventListener('click', function () { askRestart(); });

    el.btnStartTilt.addEventListener('click', onStartTilt);
    el.btnStartKeyboard.addEventListener('click', onStartKeyboard);

    el.codeGo.addEventListener('click', submitCode);
    el.codeInput.addEventListener('input', function () {
      const digits = el.codeInput.value.replace(/\D/g, '').slice(0, 4);
      if (digits !== el.codeInput.value) el.codeInput.value = digits;
      el.codeError.textContent = '';
    });

    el.btnRetryPair.addEventListener('click', function () {
      hideOverlay('rejected');
      if (state.conn && (state.conn.state === 'rejected' || state.conn.state === 'stopped')) {
        setStatus('connecting', '连接中…');
        state.conn.retry();
      } else {
        startConnection();
      }
    });

    el.btnChangeCode.addEventListener('click', function () {
      if (state.conn) {
        try { state.conn.stop(); } catch (e) { /* ignore */ }
        state.conn = null;
      }
      stopTicker();
      state.everPaired = false;
      state.connState = 'idle';
      setStatus('idle', '未连接');
      el.codeInput.value = state.code || '';
      el.codeError.textContent = '';
      showOverlay('code');
      setTimeout(function () { try { el.codeInput.focus(); } catch (e) {} }, 60);
    });

    el.confirmCancel.addEventListener('click', function () { hideOverlay('confirm'); });
    el.confirmOk.addEventListener('click', function () { doRestart(); });

    // Hotspot hand-off, screen unlock and bfcache restore may resume timers late.
    // Ask the connection manager to probe/accelerate reconnect and push a fresh
    // input immediately instead of waiting for the next frozen timer tick.
    const resumeLink = function () {
      if (!state.conn || state.conn.state === 'rejected' || state.conn.state === 'stopped') return;
      state.conn.resume();
      if (isPaired()) {
        startTicker();
        sendInput(true);
      }
      if (state.started) requestWakeLock();
    };
    window.addEventListener('online', resumeLink);
    window.addEventListener('pageshow', resumeLink);
    window.addEventListener('focus', resumeLink);

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    // 失焦（切换窗口 / Alt+Tab）时松开所有键盘按键，避免角色持续前进或转向
    window.addEventListener('blur', function () { releaseAllKeys(true); });

    // 阻止页面滚动、缩放、长按菜单、文字选择
    document.addEventListener('touchmove', function (e) {
      if (e.target && e.target.closest && e.target.closest('.card')) return; // 允许卡片内部滚动
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    document.addEventListener('selectstart', function (e) {
      if (e.target && e.target.tagName === 'INPUT') return;
      e.preventDefault();
    });
    document.addEventListener('dblclick', function (e) { e.preventDefault(); }, { passive: false });

    // 页面切后台 / 回前台
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        state.hiddenAt = performance.now();
        // 离开手柄页/切到其他 App/锁屏：立刻解除原生方向锁并撤掉页面横屏保护。
        releaseLandscapeHold();
        if (state.mode === 'tilt') {
          neutralizeTiltOutput();
          sendInput(true);
        }
        releaseAllKeys(true);
        releaseWakeLock();
      } else {
        // 回到手柄页：若操控会话仍在，重新尝试原生横屏锁定（不支持时自动用页面内旋转兜底）。
        syncViewportState();
        if (state.started && state.inputMode === 'touch') {
          acquireLandscapeHold().then(function (locked) {
            // 从后台回来时浏览器要求下一次真实触摸才能重新进入全屏；先记下，首次触摸再补原生锁定。
            state.landscapeResumePending = !locked && pageIsVisible();
          });
        }
        requestWakeLock();
        if (state.conn && state.conn.state !== 'rejected' && state.conn.state !== 'stopped') {
          state.conn.resume();
        }
        if (isPaired()) {
          startTicker();
          sendInput(true);
        }
        if (tilt.status === 'active' && tilt.want) {
          scheduleRecalibrate(350, '已回到前台，已重新校准');
        }
        updateLiveUI();
      }
    });

    // 全屏状态变化：进入全屏后补一次原生横屏锁；用户主动退出全屏时只撤销原生锁，
    // 若此时物理视口变回竖屏，页面内旋转兜底仍会保持手柄界面为横屏。
    document.addEventListener('fullscreenchange', function () {
      if (document.fullscreenElement) {
        if (state.started && state.inputMode === 'touch' && pageIsVisible()) {
          lockLandscapeSafe().then(function (locked) {
            state.orientationLocked = !!locked;
            updatePageLandscape();
          });
        }
      } else {
        state.orientationLocked = false;
        updatePageLandscape();
      }
    });

    // 关闭标签页、跳转离开或从 bfcache 返回：确保方向锁不会带到其他页面。
    window.addEventListener('pagehide', function () {
      releaseLandscapeHold();
    });
    window.addEventListener('pageshow', function () {
      syncViewportState();
      if (state.started && state.inputMode === 'touch' && pageIsVisible()) {
        acquireLandscapeHold().then(function (locked) { state.landscapeResumePending = !locked && pageIsVisible(); });
      }
    });
    // 仅当「从后台回来、原生锁还需用户手势恢复」时，在首次真实触摸上补一次全屏+原生横屏锁定；
    // 不支持原生锁的浏览器不会在此反复请求（页面内旋转兜底一直有效）。
    document.addEventListener('pointerdown', function () {
      if (!state.landscapeResumePending || !state.started || state.inputMode !== 'touch' || !pageIsVisible()) return;
      state.landscapeResumePending = false;
      acquireLandscapeHold();
    }, { capture: true, passive: true });
  }

  function init() {
    state.lastAngle = readAngle();
    document.body.dataset.input = state.inputMode;
    if (state.inputMode === 'keyboard') {
      document.title = 'HexRush 极速光轨 · 键盘手柄（无手机）';
      if (el.startTitle) el.startTitle.textContent = '键盘操作说明';
      if (el.btnStartKeyboard) el.btnStartKeyboard.textContent = '用键盘开始（W / A / S / D + Space）';
    } else {
      const env = gyroEnvironment();
      if (!env.secure) {
        if (el.gyroEnvWarning) {
          el.gyroEnvWarning.hidden = false;
          el.gyroEnvWarning.innerHTML = '<b>当前是 HTTP 页面，浏览器会禁用陀螺仪。</b> 请把手机手柄地址改为<b>受信任的 HTTPS</b>（例如 <code>https://电脑IP:8443/controller?...&amp;ws=wss://...</code>，并在手机上信任证书），用系统 Chrome / Edge / Safari 打开。不要使用微信内置浏览器。';
        }
        setTiltStatus('insecure');
      } else if (!env.hasDeviceOrientationEvent) {
        if (el.gyroEnvWarning) {
          el.gyroEnvWarning.hidden = false;
          el.gyroEnvWarning.innerHTML = '<b>此浏览器没有提供方向传感器接口。</b> 请改用系统 Chrome / Edge / Safari；若仍无数据，请检查手机传感器，或暂时改用电脑键盘。';
        }
        setTiltStatus('unavailable');
      }
    }
    bindUI();
    bindOrientationEvents();
    setupDebug();
    renderKeys();
    console.log('[controller] core ' + Core.VERSION + ' · protocol v' + Core.PROTOCOL_VERSION + ' · input=' + state.inputMode);

    setWake('off', '--');
    updatePauseUI();
    updateHint();
    updateLiveUI();

    const v = Core.validateCode(params.code);
    if (v.ok) {
      applyCode(v.code, false);
    } else {
      el.codeText.textContent = '----';
      if (!Core.normalizeCode(params.code)) {
        el.codeHint.textContent = '未找到配对码。请扫描电脑端二维码打开本页（链接中应带 code 参数），或手动输入 4 位配对码。';
        el.codeError.textContent = '';
      } else {
        el.codeHint.textContent = '链接中的配对码格式不正确，请重新输入 4 位数字配对码。';
        el.codeError.textContent = v.error;
        el.codeInput.value = Core.normalizeCode(params.code).replace(/\D/g, '').slice(0, 4);
      }
      showOverlay('code');
    }

    // 调试/自动化钩子（只读快照 + 驱动现有操作，不绕过正常逻辑）
    window.__controller = {
      version: Core.VERSION,
      getSnapshot: getSnapshot,
      enableTilt: enableTilt,
      disableTilt: disableTilt,
      calibrate: function () { return calibrateNow(false); },
      togglePause: togglePause,
      askRestart: askRestart,
      doRestart: doRestart,
      sendInput: sendInput,
      /** 仅用于离线页面/自动化：将一条真实的网关 race_state 下发行送入同一业务处理函数。 */
      simulateRaceState: function (msg) { onServerMessage(msg); },
      feedOrientation: function (beta, gamma, angle) {
        // 合成传感器事件（桌面无传感器时用于验证映射逻辑，真机不需要）
        const Ctor = window.DeviceOrientationEvent;
        if (typeof Ctor !== 'function') return false;
        let ev;
        try {
          ev = new Ctor('deviceorientation', { alpha: 0, beta: beta, gamma: gamma, absolute: false });
        } catch (err) {
          ev = new Event('deviceorientation');
          ev.beta = beta;
          ev.gamma = gamma;
        }
        window.dispatchEvent(ev);
        return true;
      }
    };
  }

  function getSnapshot() {
    const connStats = state.conn ? state.conn.getStats() : null;
    return {
      version: Core.VERSION,
      code: state.code,
      wsParam: state.wsParam,
      wsUrl: state.wsUrl,
      debug: state.debug,
      inputMode: state.inputMode,
      mode: state.mode,
      keys: { up: state.keys.up, left: state.keys.left, down: state.keys.down, right: state.keys.right, airLeft: state.keys.airLeft, airRight: state.keys.airRight, drift: state.keys.drift },
      started: state.started,
      connState: state.connState,
      connDetail: state.connDetail,
      statusText: el.statusText.textContent,
      rtt: state.rtt,
      seq: state.seq,
      sendCount: state.sendCount,
      sendRateHz: sendRateHz(),
      paused: state.paused,
      buttons: { brake: state.buttons.brake, throttle: state.buttons.throttle, drift: state.buttons.drift },
      hasVirtualJoystick: false,
      gyroEnvironment: gyroEnvironment(),
      debugInput: { active: state.debugInput.active, steer: state.debugInput.steer, throttle: state.debugInput.throttle, brake: state.debugInput.brake, drift: state.debugInput.drift },
      telemetry: state.telemetry,
      haptics: {
        supported: state.hapticsSupported,
        count: state.hapticCount,
        lastPattern: state.lastHapticPattern,
        lastAt: state.lastHapticAt,
        flashUntil: state.hapticFlashUntil
      },
      gyroHud: { steer: tilt.last ? tilt.last.steer : 0, dotLeft: el.gyroDot ? el.gyroDot.style.left : '' },
      tilt: {
        status: tilt.status,
        samples: tilt.samples,
        lastAt: tilt.lastAt,
        fresh: Core.isTiltSampleFresh(tilt, performance.now()),
        last: tilt.last ? { steer: tilt.last.steer, throttle: tilt.last.throttle, brake: tilt.last.brake, deltaX: tilt.last.deltaX, deltaY: tilt.last.deltaY, angle: tilt.last.angle } : null
      },
      angle: readAngle(),
      landscapeGuard: {
        // 仅手柄页的横屏保护：native=已获全屏并原生锁定；page-css=浏览器不支持/拒绝时页面内旋转兜底；none=未接管。
        mode: state.pageLandscape ? 'page-css' : (state.orientationLocked ? 'native' : 'none'),
        orientationLocked: state.orientationLocked,
        pageCss: state.pageLandscape,
        gestureRetryPending: state.landscapeResumePending,
        physicalAngle: Core.readOrientationAngle(window),
        virtualAngle: readAngle(),
        viewport: { width: window.innerWidth, height: window.innerHeight, portrait: viewportIsPortrait() },
        visible: pageIsVisible()
      },
      wakeText: el.wakeText.textContent,
      overlays: {
        start: !el.overlayStart.hidden,
        code: !el.overlayCode.hidden,
        rejected: !el.overlayRejected.hidden,
        confirm: !el.overlayConfirm.hidden
      },
      rejectedMessage: state.rejectedMessage,
      banner: el.banner.hidden ? '' : el.banner.textContent,
      lastInput: state.lastInput,
      lastInputAt: state.lastSentAt,
      connStats: connStats,
      serverError: state.flash ? state.flash.text : null
    };
  }

  setInterval(updateLiveUI, 100);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

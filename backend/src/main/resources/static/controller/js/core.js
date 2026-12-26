/*!
 * HexRush 极速光轨 · 手机竞速手柄 —— 核心逻辑（协议 v3）
 * 无 DOM 依赖的纯函数 + 小型状态对象，浏览器（window.ControllerCore）与 Node（require）均可使用。
 * 包含：陀螺仪姿态换算（重力向量投影）、校准/死区/范围映射、按键+输入合成、
 *       漂移字段、撞击触觉模式、协议编解码、重连退避、延迟统计、参数解析。
 */
(function (root, factory) {
  if (typeof module === 'object' && module && module.exports) module.exports = factory();
  else root.ControllerCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '3.0.4';
  const PROTOCOL_VERSION = 3;

  /** 时间约定（毫秒）。与 docs/controller-protocol.md 保持一致。 */
  const TIMING = Object.freeze({
    inputHz: 30,
    heartbeatMs: 5000,
    offlineMs: 20000,
    pairTimeoutMs: 5000,
    reconnectBaseMs: 1000,
    reconnectMaxMs: 5000,
    watchdogMs: 1000
  });

  const LIMITS = Object.freeze({
    maxMessageBytes: 4096
  });

  /** 体感样本超过该时长未更新时视为失效；旧姿态绝不能再被 30Hz ticker 当成实时输入重发。 */
  const TILT_SAMPLE_TTL_MS = 250;

  /** 体感映射默认参数，单位为重力加速度 g（1g ≈ 9.8 m/s²）。 */
  const TILT_DEFAULTS = Object.freeze({
    deadzoneSteer: 0.07,
    rangeSteer: 0.42,
    deadzonePitch: 0.08,
    rangeThrottle: 0.36,
    rangeBrake: 0.40,
    smoothing: 0.30
  });

  const TWO_PI = Math.PI * 2;
  const DEG = Math.PI / 180;
  const ZERO_CONTROL = Object.freeze({ steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 });

  /* ------------------------------------------------------------------ *
   * 基础数学
   * ------------------------------------------------------------------ */

  function clamp(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return min;
    return n < min ? min : n > max ? max : n;
  }

  /** 四舍五入到指定小数位，并消除 -0。NaN/Infinity 归零。 */
  function round(v, digits) {
    const d = digits == null ? 4 : digits;
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    const m = Math.pow(10, d);
    const r = Math.round((n + Number.EPSILON) * m) / m;
    return Object.is(r, -0) ? 0 : r;
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  /**
   * 软死区 + 量程归一化：
   * |v| <= dz → 0；|v| >= range → ±1；中间线性过渡（保证死区边缘连续、无跳变）。
   */
  function softDeadzone(v, dz, range) {
    if (!Number.isFinite(v)) return 0;
    const mag = Math.abs(v);
    if (mag <= dz) return 0;
    const span = Math.max(range - dz, 1e-6);
    const out = Math.min(1, (mag - dz) / span);
    return out * (v < 0 ? -1 : 1);
  }

  /**
   * 归一化屏幕方向角：取最接近的 90° 整数倍并映射到 [0, 90, 180, 270]。
   * 输入可来自 screen.orientation.angle（0/90/180/270）或 window.orientation（0/90/-90/180）。
   */
  function normalizeAngle(deg) {
    const n = Number(deg);
    if (!Number.isFinite(n)) return 0;
    const snapped = Math.round(n / 90) * 90;
    return ((snapped % 360) + 360) % 360;
  }

  /* ------------------------------------------------------------------ *
   * 体感：重力向量与屏幕坐标投影
   * ------------------------------------------------------------------ */

  /**
   * 把 DeviceOrientationEvent 的 beta / gamma（度）换算为重力方向在设备自然坐标系
   * （x 右、y 上、z 垂直屏幕向外，单位 g）的投影。
   * 推导：R = Rz(alpha)·Rx(beta)·Ry(gamma)，g_dev = R^T·(0,0,-g)
   *   gx =  sin(gamma)·cos(beta)
   *   gy = -sin(beta)
   *   gz = -cos(gamma)·cos(beta)
   */
  function gravityComponents(betaDeg, gammaDeg) {
    const b = Number(betaDeg) * DEG;
    const c = Number(gammaDeg) * DEG;
    const gx = Math.sin(c) * Math.cos(b);
    const gy = -Math.sin(b);
    const gz = -Math.cos(c) * Math.cos(b);
    return { gx: gx, gy: gy, gz: gz };
  }

  /**
   * 屏幕坐标轴在设备自然坐标系中的方向（angle 为设备相对自然方向的逆时针旋转角）：
   *   屏幕右方向 r = ( cos a, -sin a )
   *   屏幕上方向 u = ( sin a,  cos a )
   * 屏幕坐标中的重力分量：
   *   sx = gx·cos a - gy·sin a
   *   sy = gx·sin a + gy·cos a
   * 物理意义：sx > 0 表示重力偏向屏幕右侧（设备右侧压低）；sy > 0 表示重力偏向屏幕上方向（远侧压低 = 前倾）。
   */
  function screenProjection(gx, gy, angleDeg) {
    const a = normalizeAngle(angleDeg) * DEG;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { sx: gx * c - gy * s, sy: gx * s + gy * c };
  }

  /**
   * v3.0.2 页面横屏保护：浏览器不支持/拒绝原生锁横屏且视口回到竖屏时，手柄页用 CSS 把界面
   * 顺时针旋转 90° 当作横屏显示。此时逻辑屏幕相对真实屏幕多转了 +90°，体感投影必须使用
   * 同一个虚拟角度，否则左右转向/前后俯仰会整体错位 90°。不涉及任何系统旋转设置。
   */
  function virtualOrientationAngle(actualAngle, pageLandscape) {
    const a = normalizeAngle(actualAngle);
    return pageLandscape ? (a + 90) % 360 : a;
  }

  /**
   * 是否由页面自身保持横屏。只对「触屏手柄页 + 已开始操控 + 页面在前台可见 + 当前视口竖屏」生效；
   * 键盘模式、未开始的引导页、已切到后台/其他 App 的页面都不接管方向。
   */
  function shouldHoldPageLandscape(flags) {
    const f = flags || {};
    return f.inputMode === 'touch' && !!f.started && !!f.visible && !!f.portrait;
  }

  /** 读取当前屏幕方向角（度）。优先 screen.orientation.angle，回退 window.orientation。 */
  function readOrientationAngle(win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    if (!w) return 0;
    try {
      if (w.screen && w.screen.orientation && Number.isFinite(w.screen.orientation.angle)) {
        return w.screen.orientation.angle;
      }
    } catch (e) { /* 某些旧浏览器访问会抛错，忽略并回退 */ }
    try {
      if (typeof w.orientation === 'number' && Number.isFinite(w.orientation)) {
        return w.orientation;
      }
    } catch (e) { /* ignore */ }
    return 0;
  }

  /**
   * 创建体感映射器（有状态）。
   *  - 低通滤波：对设备坐标系中的重力分量做指数平滑，抑制传感器噪声；
   *  - 校准：记录中立姿态的重力向量 n0（设备坐标系），之后按当前屏幕方向把
   *    (g - n0) 投影到屏幕右/上方向得到转向与俯仰量；
   *  - 死区 + 量程映射到 steer ∈ [-1,1]、throttle ∈ [0,1]、brake ∈ [0,1]。
   *
   * 输出符号约定（与屏幕方向无关）：
   *   steer > 0：设备右侧压低（右转）；steer < 0：左侧压低（左转）
   *   throttle  > 0：设备远侧（屏幕上方）压低（前倾）
   *   brake > 0：设备近侧压低（后仰）
   */
  function createTiltMapper(opts) {
    const cfg = Object.assign({}, TILT_DEFAULTS, opts || {});
    let hasFilter = false;
    let fx = 0;
    let fy = 0;
    let calibrated = false;
    let n0x = 0;
    let n0y = 0;
    let pendingCalibrate = true;
    let calAngle = null;
    let samples = 0;
    let lastAngle = 0;

    function feed(sample) {
      if (!sample) return null;
      const beta = sample.beta;
      const gamma = sample.gamma;
      // 仅接受数值类型：不同浏览器在传感器不可用时可能给出 null / undefined / NaN
      if (typeof beta !== 'number' || typeof gamma !== 'number') return null;
      if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return null;

      const g = gravityComponents(beta, gamma);
      if (!hasFilter) {
        fx = g.gx;
        fy = g.gy;
        hasFilter = true;
      } else {
        const a = cfg.smoothing;
        fx += (g.gx - fx) * a;
        fy += (g.gy - fy) * a;
      }
      const angle = normalizeAngle(sample.angle);
      samples += 1;
      lastAngle = angle;

      if (pendingCalibrate || !calibrated) {
        n0x = fx;
        n0y = fy;
        calibrated = true;
        calAngle = angle;
        pendingCalibrate = false;
      }

      const cur = screenProjection(fx, fy, angle);
      const ref = screenProjection(n0x, n0y, angle);
      const dx = cur.sx - ref.sx; // 屏幕右方向上的倾斜增量（g）
      const dy = cur.sy - ref.sy; // 屏幕上方向上的倾斜增量（g）

      const steer = clamp(softDeadzone(dx, cfg.deadzoneSteer, cfg.rangeSteer), -1, 1);
      const throttleRaw = softDeadzone(dy, cfg.deadzonePitch, cfg.rangeThrottle);
      const brakeRaw = softDeadzone(-dy, cfg.deadzonePitch, cfg.rangeBrake);
      const throttle = clamp(throttleRaw > 0 ? throttleRaw : 0, 0, 1);
      const brake = clamp(brakeRaw > 0 ? brakeRaw : 0, 0, 1);

      return {
        gx: fx,
        gy: fy,
        deltaX: dx,
        deltaY: dy,
        steer: steer,
        throttle: throttle,
        brake: brake,
        angle: angle,
        calibrated: calibrated,
        samples: samples
      };
    }

    /** 把当前姿态记为中立位；若尚无滤波状态，则在下一帧样本到达时生效。 */
    function calibrate() {
      if (hasFilter) {
        n0x = fx;
        n0y = fy;
        calibrated = true;
        pendingCalibrate = false;
        calAngle = lastAngle;
      } else {
        pendingCalibrate = true;
      }
    }

    function reset() {
      hasFilter = false;
      fx = 0;
      fy = 0;
      calibrated = false;
      n0x = 0;
      n0y = 0;
      pendingCalibrate = true;
      calAngle = null;
      samples = 0;
      lastAngle = 0;
    }

    function getConfig() {
      return {
        deadzoneSteer: cfg.deadzoneSteer,
        rangeSteer: cfg.rangeSteer,
        deadzonePitch: cfg.deadzonePitch,
        rangeThrottle: cfg.rangeThrottle,
        rangeBrake: cfg.rangeBrake,
        smoothing: cfg.smoothing,
        calibrated: calibrated,
        calAngle: calAngle,
        samples: samples,
        neutral: { gx: n0x, gy: n0y }
      };
    }

    return { feed: feed, calibrate: calibrate, reset: reset, getConfig: getConfig };
  }

  /* ------------------------------------------------------------------ *
   * 输入合成与协议消息
   * ------------------------------------------------------------------ */

  /**
   * 合成最终输入：
   *  - base：{ steer, throttle, brake }，来自当前激活的控制源（体感 / 键盘 / 调试）
   *  - throttleButton：按住右侧推进大按钮时 throttle 强制为 1
   *  - brakeButton：按住刹车时 brake 强制为 1（不影响转向，支持边转边刹）
   *  - driftButton：按住漂移大按钮时 drift 强制为 1（0..1，可模拟压力）
   *  - airbrakeLeft / airbrakeRight：可选空气制动（HexGL Q/E），输出 -1 / +1
   */
  function composeInput(opts) {
    const o = opts || {};
    const base = o.base || ZERO_CONTROL;
    const steer = clamp(base.steer, -1, 1);
    let throttle = clamp(base.throttle, 0, 1);
    let brake = clamp(base.brake, 0, 1);
    let airbrake = clamp(base.airbrake == null ? 0 : base.airbrake, -1, 1);
    let drift = clamp(base.drift == null ? 0 : base.drift, 0, 1);
    if (o.throttleButton) throttle = 1;
    if (o.brakeButton) brake = 1;
    if (o.driftButton) drift = 1;
    if (o.airbrakeLeft) airbrake = -1;
    if (o.airbrakeRight) airbrake = 1;
    return {
      steer: round(steer, 4),
      throttle: round(throttle, 4),
      brake: round(brake, 4),
      airbrake: round(airbrake, 4),
      drift: round(drift, 4)
    };
  }

  /**
   * 只有 active 且最近真的收到过方向事件的姿态才可驱动飞船。
   * 屏幕旋转、切后台或传感器暂停时，tilt.last 可能停在“后仰刹车”等旧值；
   * ticker 仍会周期发送按钮状态，因此这里必须按样本年龄截断，而不是按连接状态判断。
   */
  function isTiltSampleFresh(tiltState, now, ttlMs) {
    if (!tiltState || tiltState.status !== 'active' || !tiltState.last) return false;
    const at = Number(tiltState.lastAt);
    const t = Number(now);
    if (!Number.isFinite(at) || !Number.isFinite(t)) return false;
    const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? Number(ttlMs) : TILT_SAMPLE_TTL_MS;
    const age = t - at;
    return age >= 0 && age <= ttl;
  }

  /** 构造输入消息对象（字段及顺序与协议文档一致）。seq 必须为 >=0 的整数。 */
  function buildInputMessage(seq, input) {
    const n = Number(seq);
    const s = Number.isInteger(n) && n >= 0 ? n : 0;
    const p = input || {};
    return {
      type: 'input',
      seq: s,
      steer: clamp(round(p.steer, 4), -1, 1),
      throttle: clamp(round(p.throttle, 4), 0, 1),
      brake: clamp(round(p.brake, 4), 0, 1),
      airbrake: clamp(round(p.airbrake, 4), -1, 1),
      drift: clamp(round(p.drift, 4), 0, 1)
    };
  }

  /**
   * 撞击振动波形（毫秒）：轻擦为短促双脉冲，重撞为更长、更强的双脉冲。
   * Android Chrome / Edge 的 navigator.vibrate 可直接使用；不支持的浏览器
   * 由页面用屏幕闪红作为视觉兜底。
   */
  function buildHapticPattern(intensity) {
    const i = clamp(intensity == null ? 1 : intensity, 0, 1);
    const primary = Math.round(38 + 54 * i);
    return i >= 0.6
      ? [primary, 36, Math.round(primary * 1.45)]
      : [primary, 26, Math.round(primary * 0.62)];
  }

  /** 同一撞击计数只触发一次；重开新一局时调用 reset()。 */
  function createHapticGate() {
    let lastId = -1;
    let lastAt = -Infinity;
    return {
      accept: function (msg, now) {
        if (!msg || msg.type !== 'race_state' || msg.impact !== true) return null;
        const t = Number.isFinite(now) ? now : Date.now();
        const id = Number.isInteger(msg.impactId) ? msg.impactId : 0;
        if (id === lastId && t - lastAt < 2500) return null;
        if (t - lastAt < 180) return null;
        lastId = id;
        lastAt = t;
        return buildHapticPattern(msg.intensity);
      },
      reset: function () { lastId = -1; lastAt = -Infinity; },
      snapshot: function () { return { lastId: lastId, lastAt: lastAt }; }
    };
  }

  function buildPingMessage(t) {
    const n = Number(t);
    return { type: 'ping', t: Number.isFinite(n) ? Math.round(n) : 0 };
  }

  function buildRestartEvent() {
    return { type: 'event', event: 'restart' };
  }

  /** 暂停/继续采用无状态切换事件，主机与手机各自状态不会因丢帧而要求同步。 */
  function buildPauseToggleEvent() {
    return { type: 'event', event: 'toggle-pause' };
  }

  /** v10：释放当前道具（氮气/导弹/地雷/护盾），由电脑端引擎按持有道具处理。 */
  function buildUseItemEvent() {
    return { type: 'event', event: 'use-item' };
  }

  /** 构造白名单手柄事件；未知事件返回 null，避免把任意字符串发到网关。 */
  function buildEventMessage(event) {
    if (event === 'restart' || event === 'toggle-pause') return { type: 'event', event: event };
    return null;
  }

  /** 估算字符串的 UTF-8 字节长度（用于限制入站消息大小）。 */
  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).length;
    }
    if (typeof Buffer !== 'undefined') return Buffer.byteLength(str, 'utf8');
    return str.length * 3;
  }

  /**
   * 解析服务端下发的文本消息。始终返回 {ok, ...}，不抛异常。
   * 超长（> maxMessageBytes）、非文本、非法 JSON、缺 type 的对象均视为无效。
   */
  function parseServerMessage(raw) {
    if (typeof raw !== 'string') return { ok: false, reason: 'not-string' };
    if (raw.length > LIMITS.maxMessageBytes) return { ok: false, reason: 'too-large' };
    if (raw.length === 0) return { ok: false, reason: 'empty' };
    let data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: 'bad-json' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-object' };
    if (typeof data.type !== 'string' || !data.type) return { ok: false, reason: 'no-type' };
    return { ok: true, data: data };
  }

  /* ------------------------------------------------------------------ *
   * 配对码与连接地址
   * ------------------------------------------------------------------ */

  const CODE_PATTERN = /^\d{4}$/;

  function normalizeCode(raw) {
    return String(raw == null ? '' : raw).trim();
  }

  function validateCode(raw) {
    const code = normalizeCode(raw);
    if (!code) return { ok: false, code: '', error: '缺少配对码' };
    if (!CODE_PATTERN.test(code)) return { ok: false, code: code, error: '配对码应为 4 位数字' };
    return { ok: true, code: code, error: '' };
  }

  /** 解析 URL 查询串为普通对象（同名参数取第一个）。 */
  function parseQuery(search) {
    const out = {};
    const s = String(search || '');
    const trimmed = s.charAt(0) === '?' ? s.slice(1) : s;
    if (!trimmed) return out;
    const usp = new URLSearchParams(trimmed);
    usp.forEach(function (value, key) {
      if (!(key in out)) out[key] = value;
    });
    return out;
  }

  /**
   * 构造控制器 WebSocket 地址。
   * 参数：{ pageProtocol, pageHost, hostname, code, wsParam, wsBase }
   *  - 无覆盖：wss://<hostname>:9443/ws?role=controller&code=<code>
   *  - wsParam === 'same' | 'auto'：与页面同源协议/主机端口的 /ws（本地联调）
   *  - wsParam 以 'ws://' / 'wss://' 开头：直接作为基地址（缺 path 时补 /ws）
   *  - wsParam 以 '/' 开头：同源 + 指定路径
   * 返回值始终带 role=controller&code=<code>；非法覆盖抛出 Error。
   */
  function buildWsUrl(opts) {
    const o = opts || {};
    const code = normalizeCode(o.code);
    let override = o.wsParam != null && String(o.wsParam).trim() !== '' ? String(o.wsParam).trim() : '';
    if (!override && o.wsBase) override = String(o.wsBase).trim();

    let base;
    if (!override) {
      const host = String(o.hostname || 'localhost').replace(/^\[|\]$/g, '');
      const hostPart = host.indexOf(':') >= 0 ? '[' + host + ']' : host;
      // 生产 HTTPS 页面走 wss://host:9443；本地明文 HTTP 开发 profile 则走 ws://host:9443。
      base = (o.pageProtocol === 'http:' ? 'ws://' : 'wss://') + hostPart + ':9443/ws';
    } else if (override === 'same' || override === 'auto') {
      const proto = o.pageProtocol === 'https:' ? 'wss://' : 'ws://';
      base = proto + o.pageHost + '/ws';
    } else if (/^wss?:\/\//i.test(override)) {
      base = override;
    } else if (override.charAt(0) === '/') {
      const proto = o.pageProtocol === 'https:' ? 'wss://' : 'ws://';
      base = proto + o.pageHost + override;
    } else {
      throw new Error('无效的 ws 参数：' + override + '（应为 same、/path 或 ws(s):// 地址）');
    }

    let url;
    try {
      url = new URL(base);
    } catch (e) {
      throw new Error('无效的 ws 地址：' + base);
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      throw new Error('无效的 ws 协议：' + url.protocol);
    }
    if (!url.pathname || url.pathname === '/') {
      if (!override || /^wss?:\/\//i.test(override)) url.pathname = '/ws';
    }
    url.searchParams.set('role', 'controller');
    url.searchParams.set('code', code);
    return url.toString();
  }

  /** 生成便于人类阅读的双向地址说明（不含敏感信息）。 */
  function describePageUrl(loc, code) {
    const protocol = loc && loc.protocol ? loc.protocol : 'https:';
    const host = loc && loc.host ? loc.host : 'localhost';
    return protocol + '//' + host + '/controller?code=' + normalizeCode(code);
  }

  /* ------------------------------------------------------------------ *
   * 重连退避 / 延迟统计
   * ------------------------------------------------------------------ */

  /** 退避：第 n 次失败后等待 min(max, base·2^(n-1)) → 1s, 2s, 4s, 5s, 5s … */
  function createBackoff(opts) {
    const o = opts || {};
    const base = Number.isFinite(o.baseMs) ? o.baseMs : TIMING.reconnectBaseMs;
    const max = Number.isFinite(o.maxMs) ? o.maxMs : TIMING.reconnectMaxMs;
    let attempt = 0;
    return {
      next: function () {
        attempt += 1;
        return Math.min(max, base * Math.pow(2, attempt - 1));
      },
      reset: function () { attempt = 0; },
      peek: function () { return attempt; },
      get attempt() { return attempt; }
    };
  }

  /** 往返延迟统计：最近值、EMA、最小/最大值、质量分级（good/fair/poor）。 */
  function createLatencyEstimator(opts) {
    const o = opts || {};
    const goodMax = Number.isFinite(o.goodMax) ? o.goodMax : 80;
    const fairMax = Number.isFinite(o.fairMax) ? o.fairMax : 200;
    const alpha = Number.isFinite(o.alpha) ? o.alpha : 0.3;
    let last = null;
    let ema = null;
    let min = Infinity;
    let max = 0;
    let count = 0;
    let lastAt = 0;

    function reset() {
      last = null;
      ema = null;
      min = Infinity;
      max = 0;
      count = 0;
      lastAt = 0;
    }

    return {
      push: function (rtt, now) {
        if (!Number.isFinite(rtt) || rtt < 0) return;
        last = rtt;
        ema = ema == null ? rtt : ema + (rtt - ema) * alpha;
        if (rtt < min) min = rtt;
        if (rtt > max) max = rtt;
        count += 1;
        lastAt = Number.isFinite(now) ? now : Date.now();
      },
      reset: reset,
      quality: function () {
        if (ema == null) return 'unknown';
        if (ema <= goodMax) return 'good';
        if (ema <= fairMax) return 'fair';
        return 'poor';
      },
      get last() { return last; },
      get ema() { return ema; },
      get min() { return count ? min : null; },
      get max() { return count ? max : null; },
      get count() { return count; },
      get lastAt() { return lastAt; },
      snapshot: function () {
        return {
          last: last == null ? null : round(last, 1),
          ema: ema == null ? null : round(ema, 1),
          min: count ? round(min, 1) : null,
          max: count ? round(max, 1) : null,
          count: count,
          quality: this.quality()
        };
      }
    };
  }

  return {
    VERSION: VERSION,
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    TIMING: TIMING,
    LIMITS: LIMITS,
    TILT_SAMPLE_TTL_MS: TILT_SAMPLE_TTL_MS,
    TILT_DEFAULTS: TILT_DEFAULTS,
    clamp: clamp,
    round: round,
    isFiniteNumber: isFiniteNumber,
    softDeadzone: softDeadzone,
    normalizeAngle: normalizeAngle,
    gravityComponents: gravityComponents,
    screenProjection: screenProjection,
    virtualOrientationAngle: virtualOrientationAngle,
    shouldHoldPageLandscape: shouldHoldPageLandscape,
    readOrientationAngle: readOrientationAngle,
    createTiltMapper: createTiltMapper,
    composeInput: composeInput,
    isTiltSampleFresh: isTiltSampleFresh,
    buildInputMessage: buildInputMessage,
    buildHapticPattern: buildHapticPattern,
    createHapticGate: createHapticGate,
    buildPingMessage: buildPingMessage,
    buildRestartEvent: buildRestartEvent,
    buildPauseToggleEvent: buildPauseToggleEvent,
    buildUseItemEvent: buildUseItemEvent,
    buildEventMessage: buildEventMessage,
    utf8ByteLength: utf8ByteLength,
    parseServerMessage: parseServerMessage,
    normalizeCode: normalizeCode,
    validateCode: validateCode,
    parseQuery: parseQuery,
    buildWsUrl: buildWsUrl,
    describePageUrl: describePageUrl,
    createBackoff: createBackoff,
    createLatencyEstimator: createLatencyEstimator
  };
});

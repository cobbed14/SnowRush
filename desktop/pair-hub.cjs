'use strict';

// HexRush 独立离线版 · 单机手机手柄配对会话
//
// 与后端 PairService + GatewayHandler 的旧单人配对协议保持兼容，但不依赖 Java / Netty：
//   - 4 位配对码（5000–9999，沿用旧单人码段），10 分钟有效期，活跃通道滑动续期；
//   - PC 玩家通道必须携带离线登录 token，且配对码必须属于同一用户；
//   - 双方就绪后各收到一次 {type:'paired',ok:true,code}；
//   - 手柄 → PC：只转发白名单 input 数值（钳制范围并丢弃多余字段）与 event（restart/toggle-pause/pause）；
//   - PC → 手柄：只下发白名单 race_state 遥测（钳制数字/枚举）；
//   - 通道断开只解绑自己，配对码在有效期内允许自动重连。

const TTL_MS = 10 * 60 * 1000;
const CONTROLLER_EVENTS = new Set(['restart', 'toggle-pause', 'pause', 'use-item']);
const RACE_PHASES = new Set(['countdown', 'racing', 'paused', 'finished']);

class PairError extends Error {
  constructor(message, { fatal = false, status = 0 } = {}) {
    super(message);
    this.name = 'PairError';
    this.fatal = !!fatal; // true：握手阶段直接拒绝连接；false：仅对当前消息返回 error
    this.status = status;
  }
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function num(node, field, fallback) {
  const value = node[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

function clampInt(value, lo, hi) {
  return Math.max(lo, Math.min(hi, Math.trunc(value)));
}

function asInt(node, field, fallback) {
  const value = num(node, field, fallback);
  return value === fallback ? fallback : Math.trunc(value);
}

function sanitizeInput(node) {
  return {
    type: 'input',
    seq: Math.max(0, clampInt(num(node, 'seq', 0), 0, 2_147_483_647)),
    steer: round4(clamp(num(node, 'steer', 0), -1, 1)),
    throttle: round4(clamp(num(node, 'throttle', 0), 0, 1)),
    brake: round4(clamp(num(node, 'brake', 0), 0, 1)),
    airbrake: round4(clamp(num(node, 'airbrake', 0), -1, 1)),
    drift: round4(clamp(num(node, 'drift', 0), 0, 1)),
  };
}

function sanitizeRaceState(node) {
  const rawPhase = typeof node.phase === 'string' ? node.phase : '';
  const phase = RACE_PHASES.has(rawPhase) ? rawPhase : 'racing';
  return {
    type: 'race_state',
    phase,
    lap: clampInt(asInt(node, 'lap', 0), 0, 20),
    maxLaps: clampInt(asInt(node, 'maxLaps', 3), 1, 20),
    speed: Math.round(clamp(num(node, 'speed', 0), 0, 2000)),
    shield: Math.round(clamp(num(node, 'shield', 100), 0, 100)),
    driftActive: node.driftActive === true,
    driftCharge: round4(clamp(num(node, 'driftCharge', 0), 0, 1)),
    impact: node.impact === true,
    impactId: clampInt(asInt(node, 'impactId', 0), 0, 1_000_000),
    intensity: round4(clamp(num(node, 'intensity', 0), 0, 1)),
  };
}

class PairHub {
  /**
   * @param {{ store: { authenticate: (token: string) => { id: number } }, ttlMs?: number, now?: () => number, random?: () => number, sweepMs?: number }} options
   */
  constructor({ store, ttlMs = TTL_MS, now = () => Date.now(), random = Math.random, sweepMs = 30_000 } = {}) {
    if (!store || typeof store.authenticate !== 'function') throw new Error('PairHub 需要离线 store');
    this.store = store;
    this.ttlMs = ttlMs;
    this.now = now;
    this.random = random;
    this.sessions = new Map();
    this.closed = false;
    this._sweepTimer = null;
    if (sweepMs > 0) {
      this._sweepTimer = setInterval(() => this.sweep(), sweepMs);
      if (typeof this._sweepTimer.unref === 'function') this._sweepTimer.unref();
    }
  }

  /** 为已登录用户生成新配对码；同一用户旧的等待码/会话同时失效，避免旧手柄串线。 */
  issueCode(userId) {
    if (this.closed) throw new PairError('手柄服务已关闭');
    this.sweep();
    const now = this.now();
    for (const [oldCode, oldSession] of [...this.sessions.entries()]) {
      if (oldSession.userId === userId) {
        this.sessions.delete(oldCode);
        this._closeSession(oldSession, 4001, 'pair-code-refreshed');
      }
    }
    let code = '';
    let tries = 0;
    do {
      const r = Number(this.random());
      const safe = Number.isFinite(r) ? Math.min(0.999999999, Math.max(0, r)) : 0;
      code = String(5000 + Math.floor(safe * 5000));
      tries += 1;
    } while (this.sessions.has(code) && tries < 200);
    if (this.sessions.has(code)) throw new PairError('无法生成配对码，请重试');
    const session = {
      code,
      userId,
      expiresAt: now + this.ttlMs,
      player: null,
      controller: null,
      pairedSent: false,
    };
    this.sessions.set(code, session);
    return { code, expiresAt: session.expiresAt };
  }

  lookup(code) {
    const key = String(code == null ? '' : code).trim();
    const session = this.sessions.get(key);
    if (!session) return null;
    if (this.now() > session.expiresAt) {
      this.sessions.delete(key);
      this._closeSession(session, 4001, 'pair-code-expired');
      return null;
    }
    return session;
  }

  /** PC 端通过本机 gateway 连接：校验 token 与配对码归属。 */
  attachPlayer({ code, token, channel }) {
    this._assertOpen();
    this.sweep();
    let user;
    try {
      user = this.store.authenticate(token);
    } catch (e) {
      throw new PairError((e && e.message) || '请先登录', { fatal: true });
    }
    const session = this.lookup(code);
    if (!session) throw new PairError('配对码无效或已过期', { fatal: true });
    if (Number(user.id) !== Number(session.userId)) throw new PairError('配对码与用户不匹配', { fatal: true });
    const old = session.player;
    if (old && old !== channel) this._detachChannel(old, 4001, 'player-replaced');
    session.player = channel;
    session.pairedSent = false;
    channel.session = session;
    channel.role = 'player';
    this._notifyPaired(session);
    return session;
  }

  /** 手机手柄通过局域网 WSS 连接：只凭 4 位配对码绑定，不需要也不接受用户 token。 */
  attachController({ code, channel }) {
    this._assertOpen();
    this.sweep();
    const session = this.lookup(code);
    if (!session) throw new PairError('配对码无效或已过期', { fatal: true });
    const old = session.controller;
    if (old && old !== channel) this._detachChannel(old, 4001, 'controller-replaced');
    session.controller = channel;
    session.pairedSent = false;
    channel.session = session;
    channel.role = 'controller';
    this._notifyPaired(session);
    return session;
  }

  /** 通道关闭（网络层 close/error 后调用）。只清理仍属于该通道的绑定，避免旧连接的延迟 close 误伤新连接。 */
  detach(channel) {
    if (!channel) return;
    const session = channel.session;
    channel.session = null;
    if (!session) return;
    if (this.sessions.get(session.code) !== session) return;
    let changed = false;
    if (session.player === channel) {
      session.player = null;
      changed = true;
    }
    if (session.controller === channel) {
      session.controller = null;
      changed = true;
    }
    if (changed) session.pairedSent = false;
  }

  handleMessage(channel, raw) {
    const session = channel && channel.session;
    if (!session || this.sessions.get(session.code) !== session) {
      this._sendError(channel, '未配对');
      return;
    }
    // 任意已绑定通道的入站消息（心跳/输入/遥测）都为该次配对滑动续期。
    session.expiresAt = Math.max(session.expiresAt, this.now() + this.ttlMs);
    let node;
    try {
      node = JSON.parse(String(raw));
    } catch (e) {
      this._sendError(channel, '消息格式错误');
      return;
    }
    if (!isObject(node) || typeof node.type !== 'string' || !node.type) {
      this._sendError(channel, '消息格式错误');
      return;
    }
    const type = node.type;
    if (type === 'ping') {
      const t = typeof node.t === 'number' && Number.isFinite(node.t) ? Math.trunc(node.t) : 0;
      this._send(channel, { type: 'pong', t });
      return;
    }
    if (channel.role === 'controller') {
      if (type === 'input') {
        if (!session.player) {
          this._sendError(channel, '玩家未在线');
          return;
        }
        this._send(session.player, sanitizeInput(node));
      } else if (type === 'event') {
        const event = typeof node.event === 'string' ? node.event : '';
        if (!CONTROLLER_EVENTS.has(event)) {
          this._sendError(channel, `不支持的手柄事件: ${event}`);
          return;
        }
        if (!session.player) {
          this._sendError(channel, '玩家未在线');
          return;
        }
        this._send(session.player, { type: 'event', event });
      } else {
        this._sendError(channel, '手柄仅可发送 input/event/ping');
      }
      return;
    }
    if (channel.role === 'player') {
      if (type === 'race_state') {
        if (!session.controller) return; // 手机暂时离线：静默丢弃，不影响键盘比赛
        this._send(session.controller, sanitizeRaceState(node));
      } else {
        this._sendError(channel, '玩家仅可发送 ping/race_state');
      }
      return;
    }
    this._sendError(channel, '未识别的连接角色');
  }

  /** 清理过期配对码。 */
  sweep() {
    const now = this.now();
    for (const [code, session] of [...this.sessions.entries()]) {
      if (now > session.expiresAt) {
        this.sessions.delete(code);
        this._closeSession(session, 4001, 'pair-code-expired');
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this._sweepTimer) clearInterval(this._sweepTimer);
    this._sweepTimer = null;
    for (const session of [...this.sessions.values()]) this._closeSession(session, 1001, 'server-shutdown');
    this.sessions.clear();
  }

  _assertOpen() {
    if (this.closed) throw new PairError('手柄服务已关闭', { fatal: true });
  }

  _notifyPaired(session) {
    if (!session.player || !session.controller || session.pairedSent) return;
    session.pairedSent = true;
    const msg = { type: 'paired', ok: true, code: session.code };
    this._send(session.player, msg);
    this._send(session.controller, msg);
  }

  _closeSession(session, code, reason) {
    for (const channel of [session.player, session.controller]) {
      if (!channel) continue;
      if (channel.session === session) channel.session = null;
      if (typeof channel.close === 'function') {
        try { channel.close(code, reason); } catch (e) { /* 忽略关闭异常 */ }
      }
    }
    session.player = null;
    session.controller = null;
    session.pairedSent = false;
  }

  _detachChannel(channel, code, reason) {
    if (!channel) return;
    const session = channel.session;
    if (session) {
      if (session.player === channel) session.player = null;
      if (session.controller === channel) session.controller = null;
      channel.session = null;
    }
    if (typeof channel.close === 'function') {
      try { channel.close(code, reason); } catch (e) { /* 忽略关闭异常 */ }
    }
  }

  _send(channel, obj) {
    if (!channel || typeof channel.sendText !== 'function') return;
    try { channel.sendText(JSON.stringify(obj)); } catch (e) { /* 网络层自行清理 */ }
  }

  _sendError(channel, message) {
    this._send(channel, { type: 'error', message });
  }
}

module.exports = {
  PairHub,
  PairError,
  TTL_MS,
  CONTROLLER_EVENTS,
  RACE_PHASES,
  sanitizeInput,
  sanitizeRaceState,
};

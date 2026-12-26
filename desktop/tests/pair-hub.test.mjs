import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createStore } = require('../offline-store.cjs');
const { PairHub, PairError, sanitizeInput, sanitizeRaceState } = require('../pair-hub.cjs');

function makeStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hexrush-pairhub-'));
  const store = createStore({ file: path.join(root, 'profile.json') });
  const reg = store.register('phone_racer', 'secret1');
  return { store, token: reg.token, user: reg.user };
}

function makeChannel() {
  return {
    session: null,
    role: '',
    sent: [],
    closed: null,
    sendText(text) { this.sent.push(JSON.parse(text)); },
    close(code, reason) { this.closed = { code, reason }; },
  };
}

function makeHub(store, clock) {
  return new PairHub({ store, ttlMs: 60_000, now: () => clock.t, random: () => 0.0246, sweepMs: 0 });
}

test('配对会话：未登录/错码被拒、双方就绪各收到 paired、刷新配对码撤销旧会话', () => {
  const { store, token, user } = makeStore();
  const clock = { t: 100_000 };
  const hub = makeHub(store, clock);
  try {
    const { code, expiresAt } = hub.issueCode(user.id);
    assert.equal(code, '5123');
    assert.equal(expiresAt, 160_000);

    const pc0 = makeChannel();
    assert.throws(() => hub.attachPlayer({ code, token: 'bad-token', channel: pc0 }), (e) => e instanceof PairError && e.fatal && /请先登录/.test(e.message));
    assert.throws(() => hub.attachPlayer({ code: '9999', token, channel: makeChannel() }), /配对码无效或已过期/);

    const phone = makeChannel();
    hub.attachController({ code, channel: phone });
    assert.equal(phone.role, 'controller');
    assert.deepEqual(phone.sent, []); // PC 未连上，手柄等待

    const pc = makeChannel();
    hub.attachPlayer({ code, token, channel: pc });
    assert.equal(pc.role, 'player');
    assert.deepEqual(pc.sent, [{ type: 'paired', ok: true, code }]);
    assert.deepEqual(phone.sent, [{ type: 'paired', ok: true, code }]);

    // 新码会使同一用户的旧 PC/手机通道失效
    const next = hub.issueCode(user.id);
    assert.equal(next.code, '5123');
    assert.deepEqual(pc.closed, { code: 4001, reason: 'pair-code-refreshed' });
    assert.deepEqual(phone.closed, { code: 4001, reason: 'pair-code-refreshed' });
    assert.equal(hub.sessions.size, 1);
    assert.equal(hub.lookup(code), hub.lookup(next.code));
  } finally {
    hub.close();
  }
});

test('输入/事件/遥测转发：按协议钳制并丢弃多余字段，ping 回 pong', () => {
  const { store, token, user } = makeStore();
  const clock = { t: 200_000 };
  const hub = makeHub(store, clock);
  try {
    const { code } = hub.issueCode(user.id);
    const pc = makeChannel();
    const phone = makeChannel();
    hub.attachPlayer({ code, token, channel: pc });
    hub.attachController({ code, channel: phone });
    pc.sent.length = 0;
    phone.sent.length = 0;

    hub.handleMessage(phone, JSON.stringify({
      type: 'input', seq: -7, steer: 9, throttle: -2, brake: 2, airbrake: -3, drift: 0.123456, evil: 'x', token,
    }));
    assert.deepEqual(pc.sent.pop(), { type: 'input', seq: 0, steer: 1, throttle: 0, brake: 1, airbrake: -1, drift: 0.1235 });

    hub.handleMessage(phone, JSON.stringify({ type: 'input', seq: 42, steer: '1', throttle: 0.5, drift: null }));
    assert.deepEqual(pc.sent.pop(), { type: 'input', seq: 42, steer: 0, throttle: 0.5, brake: 0, airbrake: 0, drift: 0 });

    hub.handleMessage(phone, JSON.stringify({ type: 'event', event: 'toggle-pause' }));
    assert.deepEqual(pc.sent.pop(), { type: 'event', event: 'toggle-pause' });
    hub.handleMessage(phone, JSON.stringify({ type: 'event', event: 'restart' }));
    assert.deepEqual(pc.sent.pop(), { type: 'event', event: 'restart' });
    hub.handleMessage(phone, JSON.stringify({ type: 'event', event: 'use-item' }));
    assert.deepEqual(pc.sent.pop(), { type: 'event', event: 'use-item' });
    hub.handleMessage(phone, JSON.stringify({ type: 'event', event: 'self-destruct' }));
    assert.match(phone.sent.pop().message, /不支持的手柄事件/);
    hub.handleMessage(phone, JSON.stringify({ type: 'race_state', speed: 9 }));
    assert.equal(phone.sent.pop().message, '手柄仅可发送 input/event/ping');

    hub.handleMessage(pc, JSON.stringify({
      type: 'race_state', phase: 'hacked', lap: 99, maxLaps: 0, speed: 9999, shield: -4, driftActive: true, driftCharge: 7,
      impact: 1, impactId: 1e9, intensity: 2, extra: 'drop',
    }));
    assert.deepEqual(phone.sent.pop(), {
      type: 'race_state', phase: 'racing', lap: 20, maxLaps: 1, speed: 2000, shield: 0,
      driftActive: true, driftCharge: 1, impact: false, impactId: 1_000_000, intensity: 1,
    });
    hub.handleMessage(pc, JSON.stringify({ type: 'race_state', phase: 'countdown', lap: 1, maxLaps: 3, speed: 123.4, shield: 88.6, driftActive: false, driftCharge: 0.5, impact: true, impactId: 7, intensity: 0.25 }));
    assert.deepEqual(phone.sent.pop(), {
      type: 'race_state', phase: 'countdown', lap: 1, maxLaps: 3, speed: 123, shield: 89,
      driftActive: false, driftCharge: 0.5, impact: true, impactId: 7, intensity: 0.25,
    });

    hub.handleMessage(pc, JSON.stringify({ type: 'event', event: 'restart' }));
    assert.equal(pc.sent.pop().message, '玩家仅可发送 ping/race_state');
    hub.handleMessage(phone, JSON.stringify({ type: 'ping', t: 123.9 }));
    assert.deepEqual(phone.sent.pop(), { type: 'pong', t: 123 });
    hub.handleMessage(pc, JSON.stringify({ type: 'ping', t: 456 }));
    assert.deepEqual(pc.sent.pop(), { type: 'pong', t: 456 });
    hub.handleMessage(pc, '{bad json');
    assert.equal(pc.sent.pop().message, '消息格式错误');
  } finally {
    hub.close();
  }
});

test('断线重连与过期：旧通道延迟关闭不误伤新通道，活跃消息滑动续期，过期后关闭', () => {
  const { store, token, user } = makeStore();
  const clock = { t: 300_000 };
  const hub = makeHub(store, clock);
  try {
    const { code } = hub.issueCode(user.id);
    const pc = makeChannel();
    const phone = makeChannel();
    hub.attachPlayer({ code, token, channel: pc });
    hub.attachController({ code, channel: phone });
    pc.sent.length = 0;
    phone.sent.length = 0;

    // 手机断线：PC 仍在，但输入报「玩家未在线」应从手柄视角验证；重新绑定后再次 paired
    hub.detach(phone);
    hub.handleMessage(pc, JSON.stringify({ type: 'race_state', phase: 'racing', speed: 500 }));
    assert.equal(phone.sent.length, 0); // 无手柄时遥测静默丢弃
    const phone2 = makeChannel();
    hub.attachController({ code, channel: phone2 });
    assert.deepEqual(phone2.sent, [{ type: 'paired', ok: true, code }]);
    assert.deepEqual(pc.sent, [{ type: 'paired', ok: true, code }]);
    phone2.sent.length = 0;
    pc.sent.length = 0;

    // 旧手机延迟关闭：它的 session 已清空，不能把新手机解绑
    hub.detach(phone);
    hub.handleMessage(phone2, JSON.stringify({ type: 'input', seq: 1, throttle: 1 }));
    assert.equal(pc.sent.pop().type, 'input');

    // PC 断线后手柄输入得到错误；PC 自动重连（同码）恢复
    hub.detach(pc);
    hub.handleMessage(phone2, JSON.stringify({ type: 'input', seq: 2, throttle: 1 }));
    assert.equal(phone2.sent.pop().message, '玩家未在线');
    const pc2 = makeChannel();
    hub.attachPlayer({ code, token, channel: pc2 });
    assert.deepEqual(pc2.sent, [{ type: 'paired', ok: true, code }]);
    assert.deepEqual(phone2.sent, [{ type: 'paired', ok: true, code }]);
    hub.handleMessage(phone2, JSON.stringify({ type: 'input', seq: 3, throttle: 0.5 }));
    assert.equal(pc2.sent.pop().throttle, 0.5);

    // 滑动续期：TTL 60s，到 55s 时仍有消息 → 再续 60s，不会在最初 60s 到期
    clock.t = 355_000;
    hub.handleMessage(phone2, JSON.stringify({ type: 'ping', t: 1 }));
    clock.t = 400_000;
    assert.ok(hub.lookup(code));
    clock.t = 416_001;
    assert.equal(hub.lookup(code), null);
    assert.deepEqual(pc2.closed, { code: 4001, reason: 'pair-code-expired' });
    assert.deepEqual(phone2.closed, { code: 4001, reason: 'pair-code-expired' });
    hub.handleMessage(pc2, JSON.stringify({ type: 'ping', t: 1 }));
    assert.equal(pc2.sent.pop().message, '未配对');
  } finally {
    hub.close();
  }
});

test('sanitize helpers 接受缺失/非数字输入并保持白名单输出', () => {
  assert.deepEqual(sanitizeInput({}), { type: 'input', seq: 0, steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 });
  assert.deepEqual(sanitizeRaceState({}), {
    type: 'race_state', phase: 'racing', lap: 0, maxLaps: 3, speed: 0, shield: 100,
    driftActive: false, driftCharge: 0, impact: false, impactId: 0, intensity: 0,
  });
});

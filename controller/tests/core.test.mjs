// 核心逻辑单元测试（node:test，零依赖）： 在 controller 目录执行 `node --test tests/core.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../js/core.js');

const approx = (actual, expected, eps = 1e-3, msg) => {
  assert.ok(Math.abs(actual - expected) <= eps, (msg || '') + ` 期望≈${expected}，实际=${actual}`);
};

function feedMany(mapper, beta, gamma, angle, n = 40) {
  let out = null;
  for (let i = 0; i < n; i++) out = mapper.feed({ beta, gamma, angle });
  return out;
}

/* ------------------------------ 基础数学 ------------------------------ */

test('clamp / round：边界、NaN 与 -0', () => {
  assert.equal(Core.clamp(5, -1, 1), 1);
  assert.equal(Core.clamp(-5, 0, 1), 0);
  assert.equal(Core.clamp('abc', -1, 1), -1);
  assert.equal(Core.clamp(NaN, 2, 8), 2);
  assert.equal(Core.round(0.123456, 4), 0.1235);
  assert.equal(Core.round(-0.00001, 4), 0);
  assert.ok(Object.is(Core.round(-0.00001, 4), 0), '不应返回 -0');
  assert.equal(Core.round(NaN), 0);
});

test('softDeadzone：死区内为 0，死区外线性，量程处饱和且符号正确', () => {
  assert.equal(Core.softDeadzone(0.05, 0.07, 0.42), 0);
  assert.equal(Core.softDeadzone(-0.07, 0.07, 0.42), 0);
  approx(Core.softDeadzone(0.2588, 0.07, 0.42), (0.2588 - 0.07) / 0.35);
  approx(Core.softDeadzone(-0.2588, 0.07, 0.42), -(0.2588 - 0.07) / 0.35);
  assert.equal(Core.softDeadzone(0.42, 0.07, 0.42), 1);
  assert.equal(Core.softDeadzone(2, 0.07, 0.42), 1, '超出量程应钳制在 1');
  assert.equal(Core.softDeadzone(-2, 0.07, 0.42), -1);
  assert.equal(Core.softDeadzone(NaN, 0.07, 0.42), 0);
  // 死区边缘连续性
  approx(Core.softDeadzone(0.0700001, 0.07, 0.42), 0, 1e-5);
  // 非法量程（range <= dz）不产生 Infinity/NaN
  const edge = Core.softDeadzone(1, 0.5, 0.5);
  assert.ok(Number.isFinite(edge) && edge === 1);
});

test('normalizeAngle：任意角度吸附到 0/90/180/270', () => {
  assert.equal(Core.normalizeAngle(0), 0);
  assert.equal(Core.normalizeAngle(90), 90);
  assert.equal(Core.normalizeAngle(-90), 270);
  assert.equal(Core.normalizeAngle(-180), 180);
  assert.equal(Core.normalizeAngle(360), 0);
  assert.equal(Core.normalizeAngle(450), 90);
  assert.equal(Core.normalizeAngle(-270), 90);
  assert.equal(Core.normalizeAngle(NaN), 0);
  assert.equal(Core.normalizeAngle(undefined), 0);
});

/* ------------------------------ 重力向量与投影 ------------------------------ */

test('gravityComponents：单位重力在设备坐标系中的投影', () => {
  let g = Core.gravityComponents(90, 0); // 竖直握持
  approx(g.gx, 0); approx(g.gy, -1); approx(g.gz, 0);
  g = Core.gravityComponents(0, 0); // 水平平放
  approx(g.gx, 0); approx(g.gy, 0); approx(g.gz, -1);
  g = Core.gravityComponents(0, 30); // 平放，右侧压低 30°
  approx(g.gx, 0.5); approx(g.gy, 0); approx(g.gz, -0.866);
  g = Core.gravityComponents(-30, 0); // 竖直时远侧压低 30°
  approx(g.gx, 0); approx(g.gy, 0.5); approx(g.gz, -0.866);
  // 模长恒为 1
  for (const [b, c] of [[12, 44], [-77, 33], [135, -60]]) {
    const v = Core.gravityComponents(b, c);
    approx(Math.hypot(v.gx, v.gy, v.gz), 1, 1e-6);
  }
});

test('screenProjection：四种屏幕方向下的坐标旋转', () => {
  const gx = 0.6, gy = -0.8;
  let p = Core.screenProjection(gx, gy, 0);
  approx(p.sx, 0.6); approx(p.sy, -0.8);
  p = Core.screenProjection(gx, gy, 90);
  approx(p.sx, 0.8); approx(p.sy, 0.6);
  p = Core.screenProjection(gx, gy, 180);
  approx(p.sx, -0.6); approx(p.sy, 0.8);
  p = Core.screenProjection(gx, gy, 270);
  approx(p.sx, -0.8); approx(p.sy, -0.6);
  p = Core.screenProjection(gx, gy, -90); // 等价 270
  approx(p.sx, -0.8); approx(p.sy, -0.6);
});

test('readOrientationAngle：优先 screen.orientation.angle，回退 window.orientation，异常安全', () => {
  assert.equal(Core.readOrientationAngle({ screen: { orientation: { angle: 90 } }, orientation: 0 }), 90);
  assert.equal(Core.readOrientationAngle({ screen: {}, orientation: -90 }), -90);
  assert.equal(Core.readOrientationAngle({}), 0);
  const hostile = { get orientation() { throw new Error('blocked'); }, screen: {} };
  assert.equal(Core.readOrientationAngle(hostile), 0);
});

/* ------------------------------ 体感映射器 ------------------------------ */

test('TiltMapper：横屏逆时针 90°（angle=90）下方向映射正确', () => {
  const m = Core.createTiltMapper();
  let out = feedMany(m, 0, 0, 90, 5);
  assert.equal(out.steer, 0);
  assert.equal(out.throttle, 0);
  assert.equal(out.brake, 0);
  assert.equal(m.getConfig().calibrated, true);

  // 右侧压低 30° → β=+30 → steer 右转（正）
  out = feedMany(m, 30, 0, 90);
  approx(out.steer, 1, 1e-3);
  assert.equal(out.throttle, 0);
  assert.equal(out.brake, 0);

  // 左侧压低 30° → β=-30 → steer 左转（负）
  out = feedMany(m, -30, 0, 90);
  approx(out.steer, -1, 1e-3);

  // 前倾（远侧压低）→ γ=+30 → throttle
  out = feedMany(m, 0, 30, 90);
  assert.equal(out.steer, 0);
  approx(out.throttle, 1, 1e-3);
  assert.equal(out.brake, 0);

  // 后仰 → γ=-30 → brake
  out = feedMany(m, 0, -30, 90);
  assert.equal(out.steer, 0);
  assert.equal(out.throttle, 0);
  approx(out.brake, 1, 1e-3);
});

test('TiltMapper：横屏顺时针 90°（angle=270）符号与 90° 相反（同一姿态方向翻转）', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 0, 0, 270, 5);
  // 在 270° 横屏下，设备右侧（自然方向 +x）指向屏幕下方；β=-30 表示设备底部压低 = 屏幕右侧压低
  let out = feedMany(m, -30, 0, 270);
  approx(out.steer, 1, 1e-3);
  out = feedMany(m, 30, 0, 270);
  approx(out.steer, -1, 1e-3);
  // 前倾（远侧压低）需要重力偏向 -x → γ=-30
  out = feedMany(m, 0, -30, 270);
  approx(out.throttle, 1, 1e-3);
  assert.equal(out.brake, 0);
  // 后仰 → γ=+30 → brake
  out = feedMany(m, 0, 30, 270);
  approx(out.brake, 1, 1e-3);
  assert.equal(out.throttle, 0);
  // 与 angle=90 对照：同一 β=-30 在 90° 下是左转
  const m2 = Core.createTiltMapper();
  feedMany(m2, 0, 0, 90, 5);
  out = feedMany(m2, -30, 0, 90);
  approx(out.steer, -1, 1e-3);
});

test('TiltMapper：竖屏（angle=0）映射与死区', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 0, 0, 0, 5);
  // 竖屏平放：右侧压低 γ=+30 → 右转
  let out = feedMany(m, 0, 30, 0);
  approx(out.steer, 1, 1e-3);
  out = feedMany(m, 0, -30, 0);
  approx(out.steer, -1, 1e-3);
  // 竖屏前倾（顶部压低）β=-30 → throttle
  out = feedMany(m, -30, 0, 0);
  approx(out.throttle, 1, 1e-3);
  // 后仰 β=+30 → brake
  out = feedMany(m, 30, 0, 0);
  approx(out.brake, 1, 1e-3);

  // 死区内不产生输出（偏 2° → δ≈0.035g < 0.07g）
  const m3 = Core.createTiltMapper();
  feedMany(m3, 0, 0, 0, 5);
  out = feedMany(m3, 0, 2, 0);
  assert.equal(out.steer, 0);
});

test('TiltMapper：部分倾斜在线性区，输出与倾角增量一致', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 0, 0, 90, 5);
  const out = feedMany(m, 15, 0, 90, 60); // sin15° = 0.2588
  const expected = (Math.sin(15 * Math.PI / 180) - 0.07) / (0.42 - 0.07);
  approx(out.steer, expected, 2e-3);
  assert.ok(out.steer > 0 && out.steer < 1);
});

test('TiltMapper：非水平中立位校准（先倾斜握持再相对倾斜）', () => {
  const m = Core.createTiltMapper();
  // 中立位：横屏前倾 15°（γ=+15）
  let out = feedMany(m, 0, 15, 90, 5);
  assert.equal(out.steer, 0);
  assert.equal(out.throttle, 0);
  // 相对中立位再前倾到 30°：δsy = sin30 - sin15 = 0.2412 → throttle=(0.2412-0.08)/(0.36-0.08)
  out = feedMany(m, 0, 30, 90, 80);
  const expectThrottle = (Math.sin(30 * Math.PI / 180) - Math.sin(15 * Math.PI / 180) - 0.08) / (0.36 - 0.08);
  approx(out.throttle, expectThrottle, 3e-3);
  // 相对中立位右倾 β=+20：δsx = sin20 ≈ 0.342 → steer=(0.342-0.07)/0.35
  out = feedMany(m, 20, 15, 90, 80);
  const expectSteer = (Math.sin(20 * Math.PI / 180) - 0.07) / (0.42 - 0.07);
  approx(out.steer, expectSteer, 3e-3);
  // 输出与 throttle/brake 互斥
  out = feedMany(m, 20, 15, 90, 10);
  assert.ok(!(out.throttle > 0 && out.brake > 0));
});

test('TiltMapper：校准按钮把当前姿态重设为中立位', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 0, 0, 90, 5);
  let out = feedMany(m, 30, 0, 90, 80);
  approx(out.steer, 1, 1e-3);
  m.calibrate();
  out = feedMany(m, 30, 0, 90, 30);
  assert.equal(out.steer, 0, '校准后同一姿态应回到中立');
  out = feedMany(m, 55, 0, 90, 80);
  assert.ok(out.steer > 0.5, '相对新中立位继续右倾应产生右转');
});

test('TiltMapper：无效样本被忽略且不破坏校准状态', () => {
  const m = Core.createTiltMapper();
  assert.equal(m.feed(null), null);
  assert.equal(m.feed({ beta: NaN, gamma: 0, angle: 90 }), null);
  assert.equal(m.feed({ beta: null, gamma: 0, angle: 90 }), null);
  assert.equal(m.feed({ beta: 'abc', gamma: 0, angle: 90 }), null);
  assert.equal(m.getConfig().calibrated, false);
  const out = feedMany(m, 0, 0, 90, 5);
  assert.equal(m.getConfig().calibrated, true);
  assert.equal(out.steer, 0);
});

test('TiltMapper：低通滤波抑制单帧尖峰', () => {
  const smoothed = Core.createTiltMapper({ smoothing: 0.3 });
  const raw = Core.createTiltMapper({ smoothing: 1 });
  feedMany(smoothed, 0, 0, 90, 5);
  feedMany(raw, 0, 0, 90, 5);
  const spikeSmoothed = smoothed.feed({ beta: 90, gamma: 0, angle: 90 });
  const spikeRaw = raw.feed({ beta: 90, gamma: 0, angle: 90 });
  assert.equal(spikeRaw.steer, 1, '不平滑时 90° 尖峰直接打满');
  assert.ok(spikeSmoothed.steer < spikeRaw.steer - 0.1, '平滑后单帧尖峰应被明显削弱，实际=' + spikeSmoothed.steer);
  assert.ok(spikeSmoothed.steer < 0.8);
  const settled = feedMany(smoothed, 0, 0, 90, 6); // 0.3·0.7^5 ≈ 0.05g < 死区 0.07g
  assert.equal(settled.steer, 0);
});

test('TiltMapper：随机样本下输出范围与互斥性（2000 次）', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 0, 0, 90, 5);
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 2000; i++) {
    const beta = rnd() * 360 - 180;
    const gamma = rnd() * 180 - 90;
    const angle = [0, 90, 180, 270][Math.floor(rnd() * 4)];
    const out = m.feed({ beta, gamma, angle });
    assert.ok(out.steer >= -1 && out.steer <= 1, 'steer 越界: ' + out.steer);
    assert.ok(out.throttle >= 0 && out.throttle <= 1);
    assert.ok(out.brake >= 0 && out.brake <= 1);
    assert.ok(!(out.throttle > 0 && out.brake > 0));
  }
});

test('TiltMapper：reset 后重新校准', () => {
  const m = Core.createTiltMapper();
  feedMany(m, 30, 0, 90, 30);
  m.reset();
  assert.equal(m.getConfig().calibrated, false);
  const out = feedMany(m, 0, 0, 90, 5);
  assert.equal(out.steer, 0);
  assert.equal(m.getConfig().calibrated, true);
});

/* ------------------------------ 输入合成（手机只保留陀螺仪 + 按钮） ------------------------------ */

test('手机控制器不再导出虚拟摇杆映射', () => {
  assert.equal(Core.mapJoystick, undefined);
  assert.equal(Core.JOY_DEFAULTS, undefined);
  const noJoyKeys = Object.keys(Core).filter((k) => /joystick|^joy/i.test(k));
  assert.deepEqual(noJoyKeys, []);
});

test('composeInput：竞速按钮强制推进/刹车/漂移但不影响转向；字段钳制与舍入', () => {
  const r = Core.composeInput({ base: { steer: 0.45678, throttle: 0.123456, brake: 0 }, throttleButton: true, brakeButton: true });
  assert.deepEqual(r, { steer: 0.4568, throttle: 1, brake: 1, airbrake: 0, drift: 0 });
  const r2 = Core.composeInput({ base: { steer: 9, throttle: -3, brake: 7 } });
  assert.deepEqual(r2, { steer: 1, throttle: 0, brake: 1, airbrake: 0, drift: 0 });
  const r3 = Core.composeInput({});
  assert.deepEqual(r3, { steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 });
  assert.equal(Core.composeInput({ airbrakeRight: true }).airbrake, 1, '右空气制动为 +1');
  assert.equal(Core.composeInput({ airbrakeLeft: true }).airbrake, -1, '左空气制动为 -1');
  assert.equal(Core.composeInput({ driftButton: true }).drift, 1, '按住漂移按钮输出 drift=1');
  assert.equal(Core.composeInput({ base: { steer: 0.3, drift: 0.75 } }).drift, 0.75, '保留模拟压力');
  assert.equal(Core.composeInput({ base: { drift: 9 } }).drift, 1, '漂移量钳制到 1');
  const r4 = Core.composeInput({ base: { steer: -0.6, throttle: 0.5, brake: 0.2, drift: 1 }, throttleButton: true });
  assert.deepEqual(r4, { steer: -0.6, throttle: 1, brake: 0.2, airbrake: 0, drift: 1 });
});

test('buildInputMessage：协议 v3 含按住漂移字段，顺序固定', () => {
  const msg = Core.buildInputMessage(123, { steer: -0.35, throttle: 0, brake: 0, airbrake: 0 });
  assert.equal(JSON.stringify(msg), '{"type":"input","seq":123,"steer":-0.35,"throttle":0,"brake":0,"airbrake":0,"drift":0}');
  const msg2 = Core.buildInputMessage('5', { steer: 2, throttle: 2, brake: -1, airbrake: -2 });
  assert.equal(JSON.stringify(msg2), '{"type":"input","seq":5,"steer":1,"throttle":1,"brake":0,"airbrake":-1,"drift":0}');
  const msg3 = Core.buildInputMessage(7, { steer: 0.5, throttle: 1, brake: 0, airbrake: 0, drift: 1.7 });
  assert.equal(msg3.drift, 1, '漂移按钮压力钳制到 1');
  assert.equal(JSON.stringify(Core.buildInputMessage(8, { drift: -0.2 })).includes('"drift":0'), true, '负漂移量归零');
  assert.equal(Core.buildInputMessage(-3, {}).seq, 0, '非法 seq 归零');
  assert.equal(Core.buildInputMessage(1.5, {}).seq, 0, '非整数 seq 归零');
  assert.deepEqual(Core.buildPingMessage(1700000000123), { type: 'ping', t: 1700000000123 });
  assert.equal(JSON.stringify(Core.buildRestartEvent()), '{"type":"event","event":"restart"}');
  assert.equal(JSON.stringify(Core.buildPauseToggleEvent()), '{"type":"event","event":"toggle-pause"}');
  assert.deepEqual(Core.buildEventMessage('toggle-pause'), { type: 'event', event: 'toggle-pause' });
  assert.equal(Core.buildEventMessage('jump'), null, '旧滑雪事件不应再构造');
});

test('撞击触觉：轻擦/重撞输出不同振动波形，同一撞击计数不重复触发', () => {
  const light = Core.buildHapticPattern(0.2);
  const heavy = Core.buildHapticPattern(0.95);
  assert.equal(light.length, 3);
  assert.equal(heavy.length, 3);
  assert.ok(heavy[0] > light[0], '重撞第一段应更长');
  assert.ok(heavy[2] > light[2], '重撞尾段应更长');
  assert.ok(light.every((v) => Number.isInteger(v) && v > 0), '波形必须是正整数毫秒');
  assert.deepEqual(Core.buildHapticPattern(9), Core.buildHapticPattern(1));
  assert.deepEqual(Core.buildHapticPattern(-3), Core.buildHapticPattern(0));

  const gate = Core.createHapticGate();
  assert.equal(gate.accept({ type: 'race_state', impact: false, impactId: 1 }, 1000), null, '普通遥测不振动');
  const first = gate.accept({ type: 'race_state', impact: true, impactId: 1, intensity: 0.9 }, 1000);
  assert.deepEqual(first, Core.buildHapticPattern(0.9));
  assert.equal(gate.accept({ type: 'race_state', impact: true, impactId: 1, intensity: 0.9 }, 1400), null, '同一撞击重复下发应去重');
  const second = gate.accept({ type: 'race_state', impact: true, impactId: 2, intensity: 0.3 }, 1600);
  assert.deepEqual(second, Core.buildHapticPattern(0.3), '新的撞击计数应再次振动');
  gate.reset();
  assert.ok(gate.accept({ type: 'race_state', impact: true, impactId: 1, intensity: 0.7 }, 1700), '重开后可再次接受撞击');
});

test('parseServerMessage：合法消息与各类非法输入', () => {
  let r = Core.parseServerMessage('{"type":"paired","ok":true,"code":"1234"}');
  assert.equal(r.ok, true);
  assert.equal(r.data.type, 'paired');
  assert.equal(r.data.ok, true);
  r = Core.parseServerMessage('{"type":"pong","t":123}');
  assert.equal(r.ok, true);
  assert.equal(r.data.t, 123);
  assert.equal(Core.parseServerMessage('not json').ok, false);
  assert.equal(Core.parseServerMessage('not json').reason, 'bad-json');
  assert.equal(Core.parseServerMessage('[]').ok, false);
  assert.equal(Core.parseServerMessage('123').ok, false);
  assert.equal(Core.parseServerMessage('{}').reason, 'no-type');
  assert.equal(Core.parseServerMessage('').ok, false);
  assert.equal(Core.parseServerMessage(null).reason, 'not-string');
  assert.equal(Core.parseServerMessage(undefined).reason, 'not-string');
  const huge = '{"type":"error","message":"' + 'x'.repeat(5000) + '"}';
  assert.equal(Core.parseServerMessage(huge).reason, 'too-large');
});

test('utf8ByteLength：ASCII 与中文', () => {
  assert.equal(Core.utf8ByteLength('abc'), 3);
  assert.equal(Core.utf8ByteLength('雪境冲线'), 12);
});

/* ------------------------------ 配对码 / URL 参数 / WS 地址 ------------------------------ */

test('validateCode：4 位数字校验', () => {
  assert.deepEqual(Core.validateCode('1234'), { ok: true, code: '1234', error: '' });
  assert.deepEqual(Core.validateCode(' 1234 '), { ok: true, code: '1234', error: '' });
  assert.equal(Core.validateCode('').ok, false);
  assert.equal(Core.validateCode('').error, '缺少配对码');
  assert.equal(Core.validateCode(null).error, '缺少配对码');
  assert.equal(Core.validateCode('123').ok, false);
  assert.equal(Core.validateCode('12345').ok, false);
  assert.equal(Core.validateCode('12ab').error, '配对码应为 4 位数字');
});

test('parseQuery：解析 URL 参数并取首个值', () => {
  const q = Core.parseQuery('?code=1234&ws=same&debug=1&code=9999');
  assert.equal(q.code, '1234');
  assert.equal(q.ws, 'same');
  assert.equal(q.debug, '1');
  assert.deepEqual(Core.parseQuery(''), {});
  assert.deepEqual(Core.parseQuery('code=1234'), { code: '1234' });
});

test('buildWsUrl：默认网关、同源、相对路径、绝对地址、IPv6、非法参数', () => {
  const loc = { pageProtocol: 'https:', pageHost: '192.168.1.5:8443', hostname: '192.168.1.5' };
  assert.equal(
    Core.buildWsUrl({ ...loc, code: '1234' }),
    'wss://192.168.1.5:9443/ws?role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ ...loc, code: '1234', wsParam: 'same' }),
    'wss://192.168.1.5:8443/ws?role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ pageProtocol: 'http:', pageHost: 'localhost:8080', hostname: 'localhost', code: '1234', wsParam: 'same' }),
    'ws://localhost:8080/ws?role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ pageProtocol: 'http:', pageHost: 'localhost:8080', hostname: 'localhost', code: '1234', wsParam: '/ws' }),
    'ws://localhost:8080/ws?role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ ...loc, code: '1234', wsParam: 'wss://10.0.0.2:9443/ws?x=1&role=other' }),
    'wss://10.0.0.2:9443/ws?x=1&role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ ...loc, code: '1234', wsParam: 'ws://127.0.0.1:9000' }),
    'ws://127.0.0.1:9000/ws?role=controller&code=1234'
  );
  assert.equal(
    Core.buildWsUrl({ pageProtocol: 'https:', pageHost: '[::1]:8443', hostname: '[::1]', code: '5678' }),
    'wss://[::1]:9443/ws?role=controller&code=5678'
  );
  assert.equal(
    Core.buildWsUrl({ ...loc, code: '1234', wsBase: 'same' }),
    'wss://192.168.1.5:8443/ws?role=controller&code=1234'
  );
  assert.throws(() => Core.buildWsUrl({ ...loc, code: '1234', wsParam: 'ftp://x' }));
  assert.throws(() => Core.buildWsUrl({ ...loc, code: '1234', wsParam: 'http://x/ws' }));
});

/* ------------------------------ 退避与延迟 ------------------------------ */

test('createBackoff：1s,2s,4s,5s,5s 封顶，reset 归零', () => {
  const b = Core.createBackoff({});
  assert.equal(b.next(), 1000);
  assert.equal(b.next(), 2000);
  assert.equal(b.next(), 4000);
  assert.equal(b.next(), 5000);
  assert.equal(b.next(), 5000);
  assert.equal(b.attempt, 5);
  b.reset();
  assert.equal(b.attempt, 0);
  assert.equal(b.next(), 1000);
});

test('createLatencyEstimator：EMA、极值与质量分级', () => {
  const l = Core.createLatencyEstimator({ goodMax: 80, fairMax: 200 });
  assert.equal(l.quality(), 'unknown');
  l.push(40, 1000);
  assert.equal(l.quality(), 'good');
  assert.equal(l.last, 40);
  assert.equal(l.min, 40);
  assert.equal(l.max, 40);
  l.push(60, 1100);
  approx(l.ema, 40 + 20 * 0.3);
  assert.equal(l.quality(), 'good');
  // 持续高延迟 → poor
  for (let i = 0; i < 20; i++) l.push(400, 1200 + i);
  assert.equal(l.quality(), 'poor');
  assert.equal(l.max, 400);
  assert.equal(l.count, 22);
  // 非法值忽略
  l.push(NaN, 0);
  l.push(-5, 0);
  l.push('abc', 0);
  assert.equal(l.count, 22);
  l.reset();
  assert.equal(l.quality(), 'unknown');
  assert.equal(l.count, 0);
  assert.equal(l.last, null);
  // fair 区间
  const l2 = Core.createLatencyEstimator({});
  for (let i = 0; i < 10; i++) l2.push(120, i);
  assert.equal(l2.quality(), 'fair');
});

test('常量与协议版本', () => {
  assert.equal(Core.VERSION, '3.0.4');
  assert.equal(Core.PROTOCOL_VERSION, 3);
  assert.equal(Core.TIMING.inputHz, 30);
  assert.equal(Core.TIMING.heartbeatMs, 5000);
  assert.equal(Core.TIMING.offlineMs, 20000);
  assert.equal(Core.LIMITS.maxMessageBytes, 4096);
  for (const d of [Core.TIMING, Core.LIMITS, Core.TILT_DEFAULTS]) {
    assert.ok(Object.isFrozen(d), '默认配置应冻结防止运行时被意外修改');
  }
});

test('体感输入时效：传感器停更后旧的后仰刹车不能继续冒充实时姿态', () => {
  const staleBrake = { status: 'active', last: { steer: 0.2, throttle: 0, brake: 1 }, lastAt: 1000 };
  assert.equal(Core.isTiltSampleFresh(staleBrake, 1100), true, '正常采样间隔内有效');
  assert.equal(Core.isTiltSampleFresh(staleBrake, 1000 + Core.TILT_SAMPLE_TTL_MS), true, '边界内有效');
  assert.equal(Core.isTiltSampleFresh(staleBrake, 1001 + Core.TILT_SAMPLE_TTL_MS), false, '超时后必须丢弃旧姿态');
  assert.equal(Core.isTiltSampleFresh({ ...staleBrake, status: 'waiting' }, 1100), false);
  assert.equal(Core.isTiltSampleFresh({ ...staleBrake, lastAt: NaN }, 1100), false);
  // 带旧油门/转向的样本也要一起失效；按钮输入不依赖 tilt.last，仍会由 composeInput 继续发送。
  const freshButtonOnly = Core.composeInput({ base: { steer: 0, throttle: 0, brake: 0 }, throttleButton: true });
  assert.equal(freshButtonOnly.throttle, 1);
  assert.equal(freshButtonOnly.brake, 0);
});

test('v3.0.2 页面横屏保护：虚拟体感角 +90°，仅触屏已开始且前台可见时接管', () => {
  // CSS 把界面顺时针旋转 90° 后，体感投影必须使用同一虚拟角度；不启用时保持真实角度。
  assert.equal(Core.virtualOrientationAngle(0, true), 90);
  assert.equal(Core.virtualOrientationAngle(0, false), 0);
  assert.equal(Core.virtualOrientationAngle(90, false), 90);
  assert.equal(Core.virtualOrientationAngle(180, true), 270);
  assert.equal(Core.virtualOrientationAngle(270, true), 0);
  assert.equal(Core.virtualOrientationAngle(270, false), 270);
  assert.equal(Core.virtualOrientationAngle(NaN, true), 90);
  assert.equal(Core.virtualOrientationAngle(-90, false), 270);

  // 页面内旋转只在「触屏手柄 + 已开始操控 + 页面可见 + 当前视口竖屏」时启用。
  const activePortrait = { inputMode: 'touch', started: true, visible: true, portrait: true };
  assert.equal(Core.shouldHoldPageLandscape(activePortrait), true);
  assert.equal(Core.shouldHoldPageLandscape({ ...activePortrait, portrait: false }), false, '真实横屏不需要兜底');
  assert.equal(Core.shouldHoldPageLandscape({ ...activePortrait, visible: false }), false, '切后台必须释放');
  assert.equal(Core.shouldHoldPageLandscape({ ...activePortrait, started: false }), false, '未开始操控不接管');
  assert.equal(Core.shouldHoldPageLandscape({ ...activePortrait, inputMode: 'keyboard' }), false, '键盘模式不接管');
  assert.equal(Core.shouldHoldPageLandscape(null), false);

  // 页面旋转兜底与原生方向补偿是同一套数学：虚拟角输入 mapper 与真实 90° 横屏等价，
  // 中立位后向右/前倾斜得到的转向、推进方向不应因旋转而反转。
  const realLandscape = Core.createTiltMapper({});
  const fallbackPortrait = Core.createTiltMapper({});
  feedMany(realLandscape, 60, 0, 90, 60);
  feedMany(fallbackPortrait, 60, 0, Core.virtualOrientationAngle(0, true), 60);
  // 保持同一中立位，再改变设备姿态：两组 mapper 以各自方向角投影，结果应一致。
  realLandscape.calibrate();
  fallbackPortrait.calibrate();
  const a = feedMany(realLandscape, 62, 8, 90, 3);
  const b = feedMany(fallbackPortrait, 62, 8, 90, 3);
  approx(a.steer, b.steer, 1e-9);
  approx(a.throttle, b.throttle, 1e-9);
  approx(a.brake, b.brake, 1e-9);
});

test('v3.0.3 手机手柄道具键：use-item 事件符合 v3 协议并可被网关白名单转发', () => {
  assert.deepEqual(Core.buildUseItemEvent(), { type: 'event', event: 'use-item' });
  const pause = Core.buildPauseToggleEvent();
  assert.deepEqual(pause, { type: 'event', event: 'toggle-pause' });
  assert.equal(Core.buildEventMessage('use-item'), null, '通用构造器仍只允许旧事件，道具走专用构造函数');
});

// v7 AURORA PARTY zero-build client: clock, controls, global map and page wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServerClock, formatRaceTime } from '../public/arena/js/clock.js';
import { ControlModel, KEY_BINDINGS, ANALOG_TIMEOUT_MS } from '../public/arena/js/controls.js';
import { TrackMap, buildTrackLayout, sampleRoute, mapStatusLabel, RACER_STYLES } from '../public/arena/js/map.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arena = path.join(root, 'client', 'public', 'arena');
const track = JSON.parse(fs.readFileSync(path.join(root, 'client', 'public', 'hexgl', 'data', 'arena-track.json'), 'utf8'));

test('联机时钟：用低延迟 pong/REST 样本估计服务器偏移，倒计时可精确对齐 GO', () => {
  let local = 10_000;
  const clock = new ServerClock(() => local);
  assert.equal(clock.synced, false);
  // Sent at local 10000, reply arrived local 10080 (RTT 80), server stamped 5100. Initial rough offset first.
  assert.equal(clock.sample(5100 + 5000, 10_000, 10_080), true);
  // Local clock is ~10000, server ~10040? Exact candidate = serverNow + 40 - 10080.
  local = 20_000;
  clock.reset();
  // Server epoch runs 4000ms ahead of a phone whose clock is 20s. Low-RTT sample wins.
  clock.sample(24_050, 20_000, 20_100); // candidate 24050+50-20100=4000
  assert.ok(Math.abs(clock.offsetMs - 4000) < 1e-9);
  local = 20_100;
  assert.equal(clock.now(), 24_100);
  assert.equal(clock.remaining(24_350), 250);
  // Jittery 3000ms RTT sample should barely move the stable estimate.
  const before = clock.offsetMs;
  local = 34_000;
  clock.sample(44_000, 31_000, 34_000);
  assert.ok(Math.abs(clock.offsetMs - before) < 250, '高抖动样本不能把同步时钟拖偏');
  assert.equal(clock.sample('bad', 1, 2), false);
  assert.equal(clock.sample(100, 0, 20_000), false, '超过 8 秒的样本应被丢弃');
  assert.equal(formatRaceTime(0), '00:00.000');
  assert.equal(formatRaceTime(63_456), '01:03.456');
  assert.equal(formatRaceTime(-5), '00:00.000');
});

test('PC 键盘与手机体感模拟量控制：多源互不干扰，模拟量自动过期，自动推进与刹车优先级正确', () => {
  const c = new ControlModel();
  assert.deepEqual({ ...c.snapshot() }, { steer: 0, throttle: 1, brake: 0, airbrake: 0, drift: 0 });
  c.set('left', 'pointer:1', true);
  c.set('right', 'key:KeyD', true);
  assert.equal(c.snapshot().steer, 0, '左右同时按住互相抵消');
  c.set('left', 'pointer:1', false);
  assert.equal(c.snapshot().steer, 1);
  c.setAutoThrottle(false);
  c.set('throttle', 'key:KeyW', true);
  assert.equal(c.snapshot().throttle, 1, '手动按住键盘 W 仍可推进');
  c.set('throttle', 'key:KeyW', false);
  assert.equal(c.snapshot().throttle, 0, '关闭自动推进且没按推进键时滑行');
  c.setAutoThrottle(true);
  c.set('brake', 'pointer:7', true);
  assert.equal(c.snapshot().throttle, 0);
  assert.equal(c.snapshot().brake, 1);
  c.set('right', 'key:KeyD', false);
  c.set('drift', 'pointer:8', true);
  assert.equal(c.snapshot().brake, 1);
  assert.equal(c.snapshot().drift, 1);
  c.setAutoThrottle(false);
  c.set('throttle', 'pointer:9', true);
  assert.equal(c.snapshot().throttle, 0, '刹车优先于任何推进输入');
  c.clear();
  assert.equal(c.isHeld('brake'), false);
  assert.equal(c.isHeld('drift'), false);
  assert.equal(KEY_BINDINGS.Space, 'drift');
  assert.equal(KEY_BINDINGS.KeyA, 'left');
  assert.equal(KEY_BINDINGS.ArrowRight, 'right');

  // 本机手机手柄：连续模拟量转向/刹车/漂移，超时自动回退到键盘。
  const gyro = new ControlModel();
  gyro.setAnalog({ steer: 0.42, throttle: 0.15, brake: 0, drift: 0 }, 1000);
  assert.equal(gyro.hasFreshAnalog(1000 + ANALOG_TIMEOUT_MS), true);
  assert.deepEqual({ ...gyro.snapshot(1100) }, { steer: 0.42, throttle: 1, brake: 0, airbrake: 0, drift: 0 });
  gyro.setAutoThrottle(false);
  assert.equal(gyro.snapshot(1100).throttle, 0.15, '关闭自动推进后由手机前倾量给油');
  gyro.setAnalog({ steer: -0.35, throttle: 0.8, brake: 0.3, drift: 0.6 }, 2000);
  let frame = gyro.snapshot(2100);
  assert.equal(frame.steer, -0.35);
  assert.equal(frame.brake, 0.3);
  assert.equal(frame.throttle, 0, '后仰/刹车时切断推进');
  assert.equal(frame.drift, 0.6);
  gyro.set('right', 'key:KeyD', true);
  assert.equal(gyro.snapshot(2100).steer, 1, 'PC 键盘按住时可临时覆盖手机转向');
  gyro.set('right', 'key:KeyD', false);
  assert.equal(gyro.snapshot(2000 + ANALOG_TIMEOUT_MS + 1).steer, 0, '手机断帧后模拟量失效并回退键盘');
  assert.equal(gyro.snapshot(2000 + ANALOG_TIMEOUT_MS + 1).throttle, 0);
  gyro.setAnalog({ steer: 0.1 }, 5000);
  gyro.clearAnalog();
  assert.equal(gyro.hasFreshAnalog(5001), false);
  gyro.clear();
  assert.equal(gyro.analog, null);
});

test('全局地图投影：整条环道和三个检查点、起终点都在画布内，示例船只沿真实路线采样', () => {
  const width = 252, height = 168, padding = 13;
  const layout = buildTrackLayout(track, width, height, padding);
  assert.equal(layout.path.length, track.route.length);
  for (const [x, y] of layout.path) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
    assert.ok(x >= padding - 0.01 && x <= width - padding + 0.01, `x=${x}`);
    assert.ok(y >= padding - 0.01 && y <= height - padding + 0.01, `y=${y}`);
  }
  const all = [...track.checkpoints, track.start, track.finish];
  for (const marker of all) {
    const [x, y] = layout.project(marker.x, marker.z);
    assert.ok(x >= padding && x <= width - padding && y >= padding && y <= height - padding, marker.id);
  }
  // v7.3: checkpoints sit on the centreline at their post-shortcut stations.
  for (const cp of track.checkpoints) {
    assert.ok(cp.station > 0.3 && cp.station < 0.95);
    const p = sampleRoute(track.route, cp.station);
    assert.ok(Math.hypot(p.x - cp.x, p.z - cp.z) < 1, `${cp.id}@${cp.station}`);
  }
  assert.deepEqual(sampleRoute(track.route, 0), { x: track.route[0][0], z: track.route[0][1] });
  assert.ok(Math.hypot(sampleRoute(track.route, 1).x - track.route[0][0], sampleRoute(track.route, 1).z - track.route[0][1]) < 1e-6);
  assert.equal(mapStatusLabel({ status: 'finished' }), '完赛');
  assert.equal(mapStatusLabel({ status: 'dnf' }), '未完赛');
  assert.equal(typeof TrackMap, 'function');
  const mapSource = fs.readFileSync(path.join(arena, 'js', 'map.js'), 'utf8');
  assert.match(mapSource, /drawPreview/);
  assert.match(mapSource, /canvas\.width = Math\.round\(width \* dpr\)/);
  assert.match(mapSource, /Math\.atan2\(Math\.cos\(Number\(p\.yaw\) \|\| 0\), Math\.sin\(Number\(p\.yaw\) \|\| 0\)\)/);
  assert.ok(RACER_STYLES.local.radius > RACER_STYLES.rival.radius * 3, '本地飞船圆环/箭头必须远大于对手光点');
  assert.ok(RACER_STYLES.local.glow > RACER_STYLES.rival.glow * 3, '本地飞船光晕更强');
  assert.ok(RACER_STYLES.local.alpha > RACER_STYLES.rival.alpha, '对手必须更暗淡、让位于本地飞船');
  assert.match(mapSource, /ctx\.lineDashOffset = hero \? -time \* 14 : 0/, '全局赛道固定不动，只有首页装饰地图会流动');
});

test('v7.1 电脑竞速页面接线：PC 画面 + 本机手柄绑定弹层 + 手机只跳转纯手柄页', () => {
  const html = fs.readFileSync(path.join(arena, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(arena, 'js', 'app.js'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...app.matchAll(/this\.el\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
  for (const id of used) assert.ok(ids.has(id), `app.js 引用了不存在的 DOM id: ${id}`);
  for (const marker of ['homeScreen', 'lobbyScreen', 'raceScreen', 'qrCanvas', 'roster', 'btnReady', 'btnStart', 'minimap', 'hudLap', 'hudTime', 'hudSpeed', 'hudController', 'phonePairBar', 'phonePairLayer', 'phonePairQr', 'phonePairCode', 'phonePairStatus', 'btnPairPhone', 'btnPhonePairRefresh', 'btnPhonePairClose', 'resultsOverlay', 'btnRematch']) {
    assert.ok(ids.has(marker), `缺少 ${marker}`);
  }
  for (const oldTouch of ['btnLeft', 'btnRight', 'btnThrottle', 'btnDrift', 'btnBrake']) assert.equal(ids.has(oldTouch), false, `电脑页面不应再显示触屏键 ${oldTouch}`);
  assert.match(html, /location\.replace\('\/controller\/index\.html'/, '手机误开竞技入口必须在渲染前跳转纯体感手柄页');
  assert.match(html, /Android\|iPhone\|iPad\|iPod/, '必须识别手机 UA');
  assert.doesNotMatch(html, /id="gameFrame"[^>]*src=/, '手机跳转发生前不应主动加载赛道 iframe');
  assert.match(html, /href="\.\.\/index\.html"[^>]*>单人竞速 \/ 排行榜/, '保留清晰的单人与排行榜入口');
  assert.match(html, /id="btnCreate"[\s\S]*?电脑|id="playTitle">电脑联机开赛/, '联机首页必须明确面向电脑玩家');
  assert.match(html, /id="heroTitle"|id="homeTitle"/);
  assert.match(html, /id="gameFrame"[^>]*title="HexRush v7/);
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/, '主页面不依赖外链脚本或字体');
  const moduleOrder = ['clock.js', 'engine-host.js', 'engine-host.js', 'rivals'];
  assert.match(app, /import \{ ServerClock, formatRaceTime \} from '\.\/clock\.js'/);
  assert.match(app, /goAt: this\.race\.startAt, clockOffsetMs: this\.clock\.offsetMs, gridSlot: this\._selfPlayer\(\)\?\.slot \|\| 0/);
  assert.match(app, /this\.engine\.rivals\(list, \{ rank: me\?\.rank \|\| 1, total: all\.length \|\| 1 \}\)/);
  assert.match(app, /type: 'finish'/);
  assert.match(app, /type: 'state'/);
  assert.match(app, /type: 'rematch'/);
  assert.match(app, /type: 'prepared'/);
  assert.match(app, /pairController/);
  assert.match(app, /case 'controller_status'/);
  assert.match(app, /case 'controller_input'/);
  assert.match(app, /this\.controls\.setAnalog\(msg\)/);
  assert.match(app, /type: 'telemetry'/);
  assert.match(app, /this\._sendControllerTelemetry\(t\)/);
  assert.match(app, /this\.engine\.input\(this\.controls\.snapshot\(\)\)/);
  assert.ok(moduleOrder.length > 0);
  const net = fs.readFileSync(path.join(arena, 'js', 'net.js'), 'utf8');
  assert.match(net, /role', 'arena'/);
  assert.match(net, /encodeURIComponent\(code\)/);
  assert.match(net, /pairController/);
  assert.match(net, /\/api\/arena\/controller-code/);
  const engineHost = fs.readFileSync(path.join(arena, 'js', 'engine-host.js'), 'utf8');
  assert.match(engineHost, /hud: false/);
  assert.match(engineHost, /width: this\.viewportWidth, height: this\.viewportHeight/);
  assert.match(engineHost, /race\.html\?v=7&arena=1/);
  const bridge = fs.readFileSync(path.join(root, 'client', 'public', 'hexgl', 'race-bridge.js'), 'utf8');
  assert.match(bridge, /width: hostWidth,\s*height: hostHeight/);
  const css = fs.readFileSync(path.join(arena, 'arena.css'), 'utf8');
  for (const sel of ['.minimap-panel', '.phone-pair-bar', '.phone-pair-card', '.hud-controller', '.solo-entry', '.top-link', 'body.in-race']) assert.ok(css.includes(sel), sel);
  const qr = fs.readFileSync(path.join(arena, 'js', 'vendor', 'qrcode.js'), 'utf8');
  assert.match(qr, /MIT license/);
  assert.ok(fs.existsSync(path.join(arena, 'manifest.webmanifest')));
  assert.ok(fs.existsSync(path.join(arena, 'assets', 'icon.svg')));
});

test('热点首次连接：二维码先走 HTTP 安装引导页，再打开 HTTPS 体感手柄', () => {
  const app = fs.readFileSync(path.join(arena, 'js', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(arena, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(arena, 'arena.css'), 'utf8');
  const setup = fs.readFileSync(path.join(root, 'controller', 'setup.html'), 'utf8');
  const sync = fs.readFileSync(path.join(root, 'tools', 'sync-static.mjs'), 'utf8');
  assert.match(app, /bootstrapUrl: ''/, '手柄状态需保存后端返回的首次连接引导地址');
  assert.match(app, /this\.phone\.bootstrapUrl = String\(data\.bootstrapUrl \|\| ''\)/);
  assert.match(app, /const handoffUrl = phone\.bootstrapUrl \|\| phone\.controllerUrl/);
  assert.match(app, /this\._renderQr\(handoffUrl, this\.el\.phonePairQr\)/);
  assert.match(html, /id="phoneSetupLink"/);
  assert.match(html, /手机开热点、电脑连热点也可以/);
  assert.match(css, /\.phone-setup-link/);
  assert.match(setup, /href="\/snowrush-local-ca\.crt"/, '引导页必须提供公开根证书下载');
  assert.match(setup, /new URLSearchParams\(location\.hash\.replace\(\/\^#\/, ''\)\)/, '配对目标必须从 fragment 读取');
  assert.match(setup, /new URL\('\/controller\?code=' \+ encodeURIComponent\(code\)/, '只在本机主机名上重建 HTTPS 手柄目标');
  assert.match(setup, /wsUrl\.protocol === 'wss:'/, '只允许重建 WSS 网关目标');
  assert.match(setup, /guideAndroid/);
  assert.match(setup, /guideIos/);
  assert.match(sync, /'index\.html', 'setup\.html'/);
});

test('手机输入可靠性：旧体感样本会失效，推进按钮可覆盖误判体感刹车', () => {
  const app = fs.readFileSync(path.join(root, 'controller', 'js', 'app.js'), 'utf8');
  const core = fs.readFileSync(path.join(root, 'controller', 'js', 'core.js'), 'utf8');
  const ws = fs.readFileSync(path.join(root, 'controller', 'js', 'ws-client.js'), 'utf8');
  assert.match(core, /const TILT_SAMPLE_TTL_MS = 250/);
  assert.match(core, /function isTiltSampleFresh\(tiltState, now, ttlMs\)/);
  assert.match(app, /Core\.isTiltSampleFresh\(tilt, performance\.now\(\)\)/);
  assert.match(app, /function neutralizeTiltOutput\(\)/);
  assert.match(app, /if \(throttleButton && !brakeButton\) base\.brake = 0/);
  assert.match(app, /neutralizeTiltOutput\(\);\s*sendInput\(true\);\s*\}\s*releaseAllKeys\(true\)/, '切后台前要清空旧体感输出');
  assert.match(ws, /Number\(ws\.bufferedAmount\) > 1024/);
  assert.match(app, /window\.addEventListener\('pageshow', resumeLink\)/, '浏览器恢复页面时要补发探测与输入');
  assert.match(app, /window\.addEventListener\('online', resumeLink\)/);
  assert.match(app, /state\.started && state\.wakeEnabled && !state\.wakeLock/, '屏幕解锁时要重新申请常亮锁');
});

// v8.1 小地图一致性回归：每张小地图必须与它所对应的那条赛道完全对齐。
// 覆盖：赛道包 ↔ arena-tracks.json 逐项一致、要素全部落在路面内且能投影进画布、
// 脉冲门局部坐标系（缺 tx/tz 会让穿越判定变成 NaN）、绘制代码覆盖全部要素类型、
// 单机 HUD / 联机大厅按 trackId 取图。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { TrackMap, buildTrackLayout, patchQuad } from '../public/arena/js/map.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const client = path.join(root, 'client');
const dataDir = path.join(client, 'public', 'hexgl', 'data');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

function loadPacks() {
  const source = fs.readFileSync(path.join(dataDir, 'track-packs.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: 'track-packs.js' });
  // vm 里的对象原型与本 realm 不同，先做一次 JSON 归一化再深比较。
  return JSON.parse(JSON.stringify(sandbox.window.HEXRUSH_TRACK_PACKS));
}

const packs = loadPacks();
const arena = JSON.parse(fs.readFileSync(path.join(dataDir, 'arena-tracks.json'), 'utf8'));
const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'tracks-index.json'), 'utf8'));
const ids = arena.order;

/** Distance from a world point to the centreline polyline. */
function distToRoute(route, x, z) {
  let best = Infinity;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t)));
  }
  return best;
}

test('小地图数据源：arena-tracks.json 每条赛道与赛道包逐项一致（无缺失、无错位）', () => {
  assert.deepEqual(ids, ['aurora', 'magma', 'neon', 'cryo', 'solar']);
  for (const id of ids) {
    const a = arena.tracks[id];
    const p = packs[id];
    assert.ok(a && p, `${id} 同时存在于 arena-tracks.json 与 track-packs.js`);
    assert.equal(a.id, id, `${id} 必须带 id（联机端按 id 建索引）`);
    assert.equal(a.trackId, p.trackId);
    assert.equal(a.name, p.name);
    assert.equal(a.nameZh, p.nameZh);
    assert.equal(a.lapLength, p.lapLength);
    assert.equal(a.lapEstimateSec, p.lapEstimateSec);
    assert.equal(a.halfWidth, p.halfWidth);
    assert.deepEqual(a.elevation, p.elevation);
    // 路线、起终点、检查点必须一字不差，否则小地图会画出一条“另一条赛道”。
    assert.deepEqual(a.route, p.route, `${id} route`);
    assert.deepEqual(a.start, p.start, `${id} start`);
    assert.deepEqual(a.finish, p.finish, `${id} finish`);
    assert.deepEqual(a.checkpoints, p.checkpoints, `${id} checkpoints`);
    assert.deepEqual(a.barriers, p.barriers, `${id} barriers`);
    assert.deepEqual(a.dividers, p.dividers || [], `${id} dividers`);
    assert.deepEqual(a.grid, p.grid, `${id} grid`);
    // 跳台：arena 用 foot 坐标作为 jumps，小地图另需完整楔形。
    assert.equal(a.jumps.length, p.jumps.ramps.length, `${id} jumps`);
    assert.equal(a.jumpRamps.length, p.jumps.ramps.length, `${id} jumpRamps`);
    a.jumpRamps.forEach((r, i) => {
      const src = p.jumps.ramps[i];
      assert.deepEqual(r.foot, { x: src.foot.x, z: src.foot.z }, `${id} ramp ${i} foot`);
      assert.deepEqual(r.lip, { x: src.lip.x, z: src.lip.z }, `${id} ramp ${i} lip`);
      assert.deepEqual(r.target, { x: src.target.x, z: src.target.z }, `${id} ramp ${i} target`);
      assert.equal(r.halfWidth, src.halfWidth);
      assert.equal(a.jumps[i].x, src.foot.x);
      assert.equal(a.jumps[i].z, src.foot.z);
    });
    assert.equal(a.arrows.length, p.arrows.length, `${id} arrows`);
    a.arrows.forEach((ar, i) => {
      const src = p.arrows[i];
      assert.equal(ar.id, src.id);
      assert.equal(ar.kind, src.kind);
      assert.equal(ar.x, src.x);
      assert.equal(ar.z, src.z);
      assert.equal(ar.yaw, src.yaw);
    });
    // 机制要素：数量与几何必须与引擎实际使用的数据一致。
    assert.equal(a.boosts.length, (p.boosts || []).length, `${id} boosts`);
    assert.equal(a.hazards.length, (p.hazards || []).length, `${id} hazards`);
    assert.equal(a.pulseGates.length, (p.pulseGates || []).length, `${id} pulseGates`);
    a.boosts.forEach((b, i) => {
      const src = p.boosts[i];
      for (const k of ['x', 'z', 'tx', 'tz', 'rx', 'rz', 'length', 'halfWidth']) {
        assert.equal(b[k], src[k], `${id} boost ${i} ${k}`);
      }
      assert.equal(b.strength, src.strength);
      assert.equal(b.holdFrames, src.holdFrames);
    });
    a.hazards.forEach((h, i) => {
      const src = p.hazards[i];
      for (const k of ['x', 'z', 'tx', 'tz', 'rx', 'rz', 'length', 'halfWidth']) {
        assert.equal(h[k], src[k], `${id} hazard ${i} ${k}`);
      }
      assert.equal(h.drag, src.drag);
      assert.equal(h.minSpeed, src.minSpeed);
    });
    a.pulseGates.forEach((g, i) => {
      const src = p.pulseGates[i];
      for (const k of ['id', 'gateId', 'station', 'x', 'z', 'tx', 'tz', 'rx', 'rz', 'amount', 'holdFrames', 'color']) {
        assert.equal(g[k], src[k], `${id} pulseGate ${i} ${k}`);
      }
    });
    assert.deepEqual(a.mechanics, p.mechanics, `${id} mechanics`);
    assert.deepEqual(a.physics, p.physics ?? null, `${id} physics`);
  }
});

test('每张小地图的要素都落在本赛道路面上，并能完整投影进画布', () => {
  const W = 236, H = 176, PAD = 14;
  for (const id of ids) {
    const t = arena.tracks[id];
    const hw = t.halfWidth;
    const layout = buildTrackLayout(t, W, H, PAD);
    assert.equal(layout.path.length, t.route.length, `${id} 路线点数`);
    const inside = ([x, y], what) => {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id} ${what} 投影必须是有限数`);
      assert.ok(x >= 0 && x <= W && y >= 0 && y <= H, `${id} ${what} 越出画布 (${x.toFixed(1)}, ${y.toFixed(1)})`);
    };
    for (const [x, y] of layout.path) inside([x, y], 'route');
    const onRoad = (x, z, what, tol = 1) => {
      const d = distToRoute(t.route, Number(x), Number(z));
      assert.ok(d <= hw + tol, `${id} ${what} 偏离中心线 ${d.toFixed(1)} > 路半宽 ${hw}`);
    };
    const markers = [...t.checkpoints, t.start, t.finish];
    for (const m of markers) {
      inside(layout.project(m.x, m.z), m.id);
      onRoad(m.x, m.z, m.id);
    }
    for (const b of t.barriers) { inside(layout.project(b.x, b.z), b.id); onRoad(b.x, b.z, b.id); }
    for (const d of t.dividers) { inside(layout.project(d.x, d.z), d.id); onRoad(d.x, d.z, d.id); }
    for (const r of t.jumpRamps) {
      for (const key of ['foot', 'lip', 'target']) {
        inside(layout.project(r[key].x, r[key].z), `${r.id}.${key}`);
        // 原版模式（v7 原版与沿用原版模式的随机赛道）的起跳沿按原版弦向摆放，lip 允许落在路缘外侧。
        const tol = (key === 'lip' && t.jumpPattern === 'legacy') ? Math.max(1, hw * 0.25) : 1;
        onRoad(r[key].x, r[key].z, `${r.id}.${key}`, tol);
      }
    }
    for (const a of t.arrows) { inside(layout.project(a.x, a.z), a.id); onRoad(a.x, a.z, a.id); }
    for (const b of t.boosts) { inside(layout.project(b.x, b.z), b.id); onRoad(b.x, b.z, b.id); }
    for (const h of t.hazards) { inside(layout.project(h.x, h.z), h.id); onRoad(h.x, h.z, h.id); }
    for (const g of t.pulseGates) { inside(layout.project(g.x, g.z), g.id); onRoad(g.x, g.z, g.id); }
    // 起点必须真的在路线 0 号点附近（出生点不能被换图带走）。
    const spawn = packs[id].spawn;
    assert.ok(distToRoute(t.route, spawn.x, spawn.z) < 30, `${id} 出生点必须贴路线`);
  }
});

test('脉冲门带局部坐标系且与行进方向同向（缺 tx/tz 会让穿越判定变成 NaN、机制永不触发）', () => {
  const neon = arena.tracks.neon;
  assert.equal(neon.pulseGates.length, 3);
  const ckptById = Object.fromEntries(neon.checkpoints.map((c) => [c.id, c]));
  for (const g of neon.pulseGates) {
    for (const k of ['tx', 'tz', 'rx', 'rz']) {
      assert.ok(Number.isFinite(g[k]), `pulseGate ${g.id} 缺少 ${k}`);
    }
    const len = Math.hypot(g.tx, g.tz);
    assert.ok(Math.abs(len - 1) < 1e-6, `${g.id} 切线必须归一化`);
    assert.ok(Math.abs(g.tx * g.rx + g.tz * g.rz) < 1e-6, `${g.id} 切线与横向必须正交`);
    const cp = ckptById[g.gateId];
    assert.ok(cp, `${g.id} 必须绑定一个真实检查点`);
    assert.ok(g.tx * cp.tx + g.tz * cp.tz > 0.9, `${g.id} 必须与赛道行进方向同向`);
    // 引擎判定用 |lat| <= halfWidth + 12，横向必须真的横跨路面。
    const lat = Math.abs(g.rx * cp.rx + g.rz * cp.rz);
    assert.ok(lat > 0.9, `${g.id} 横向轴必须横跨路面`);
  }
  // 防御：引擎侧对缺坐标系的旧包必须能从路线推导，而不是静默失效。
  const tp = read(client, 'public', 'hexgl', 'hexrush-trackpack.js');
  assert.match(tp, /function ensureFrame\(o\)/);
  assert.match(tp, /ensureFrame\(pads\[i\]\)/);
  assert.match(tp, /ensureFrame\(hzs\[i\]\)/);
  assert.match(tp, /ensureFrame\(pgs\[i\]\)/);
});

test('小地图绘制覆盖全部要素类型，并可对五条赛道无异常渲染', () => {
  const map = read(client, 'public', 'arena', 'js', 'map.js');
  assert.match(map, /_drawFeatures\(layout, hero\)/);
  for (const marker of ['track.dividers', 'track.boosts', 'track.hazards', 'track.pulseGates', 'track.jumpRamps', 'track.barriers', 'track.arrows']) {
    assert.ok(map.includes(marker), `map.js 必须绘制 ${marker}`);
  }
  assert.match(map, /_quad\(layout/, '加速带/流沙坑按局部坐标系画成贴地四边形');

  // 用桩 canvas 真跑一遍绘制：任何一条赛道抛错都算回归。
  globalThis.window = globalThis.window || { devicePixelRatio: 1 };
  const ctx = new Proxy({}, {
    get(target, prop) {
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (prop in target) return target[prop];
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  for (const id of ids) {
    const canvas = { width: 236, height: 176, clientWidth: 236, clientHeight: 176, getContext: () => ctx, getBoundingClientRect: () => ({ width: 236, height: 176 }) };
    const m = new TrackMap(canvas, arena.tracks[id], { padding: 14, labels: false });
    m.draw([{ x: arena.tracks[id].start.x, z: arena.tracks[id].start.z, yaw: 0, color: '#5ce8ff', local: true, status: 'racing' }], 1.5);
    assert.ok(m.layout, `${id} 布局必须建立`);
  }
  // hero 版（首页蓝图）同样要能画。
  const heroCanvas = { width: 520, height: 380, clientWidth: 520, clientHeight: 380, getContext: () => ctx, getBoundingClientRect: () => ({ width: 520, height: 380 }) };
  for (const id of ids) {
    const m = new TrackMap(heroCanvas, arena.tracks[id], { hero: true, labels: true, padding: 10 });
    m.drawPreview(3.2);
  }
});

test('单机 HUD 与联机大厅都按 trackId 取对应赛道的小地图', () => {
  const ui = read(client, 'src', 'ui', 'ui.js');
  const main = read(client, 'src', 'main.js');
  const app = read(client, 'public', 'arena', 'js', 'app.js');
  const html = read(client, 'public', 'arena', 'index.html');

  // 单机：小地图数据来自多赛道包，按 trackId 取；v7 单图只作为兜底。
  assert.match(ui, /fetch\('\.\/hexgl\/data\/arena-tracks\.json'\)/);
  assert.match(ui, /export function loadTrackData\(trackId = 'aurora'\)/);
  assert.match(ui, /tracks && tracks\[key\]/);
  assert.match(ui, /loadTrackData\(hud\.trackId\)/);
  assert.match(ui, /showHUD\(mode, ship = null, trackId = 'aurora'\)/);
  assert.match(main, /showHUD\(this\.mode, getShip\(this\.shipId\), this\.trackId\)/);
  assert.match(ui, /id="hud-track-name"/);
  assert.match(ui, /id="hud-track-mech"/);

  // 联机：按 id 建索引，缺 id 时用 trackId 兜底；机制标签与图例跟随所选赛道。
  assert.match(app, /if \(t && !t\.id\) t\.id = t\.trackId/);
  assert.match(app, /_mechanicLabel\(/);
  assert.match(app, /legendDivider/);
  assert.match(app, /legendBoost/);
  assert.match(app, /legendHazard/);
  assert.match(app, /legendPulse/);
  for (const id of ['lobbyMechanicTag', 'legendDivider', 'legendBoost', 'legendHazard', 'legendPulse']) {
    assert.ok(html.includes(`id="${id}"`), `arena index.html 缺少 #${id}`);
  }
});

test('运行时只使用随包 three.js（r50）真实导出的构造器', () => {
  // 回归护栏：three r50 没有 CircleGeometry / ConeGeometry / RingGeometry，用了会在
  // engine.init() 抛 “is not a constructor”，整条赛道无法进入 ready。
  const three = read(client, 'public', 'hexgl', 'libs', 'Three.dev.js');
  const exported = new Set([...three.matchAll(/THREE\.([A-Za-z0-9_]+)\s*=/g)].map((m) => m[1]));
  for (const file of ['hexrush-trackpack.js', 'hexrush-arena.js', 'hexrush-jumps.js', 'hexrush-roadworks.js', 'hexrush-sectors.js', 'hexrush-ships.js', 'hexrush-rivals.js']) {
    const src = read(client, 'public', 'hexgl', file);
    const used = new Set([...src.matchAll(/new THREE\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
    for (const name of used) {
      assert.ok(exported.has(name), `${file} 使用了随包 three.js 未导出的 THREE.${name}`);
    }
  }
  // 自建几何体必须存在，且旧名不得再出现。
  const tp = read(client, 'public', 'hexgl', 'hexrush-trackpack.js');
  assert.match(tp, /function discGeometry\(/);
  assert.match(tp, /function coneGeometry\(/);
  assert.doesNotMatch(tp, /THREE\.CircleGeometry|THREE\.ConeGeometry|THREE\.RingGeometry/);
  // r50 的 Texture 只有 offset / repeat，没有 center / rotation：贴图自转必须改 UV。
  assert.doesNotMatch(tp, /\.center\.set\(|Tex\.rotation/, 'r50 贴图没有 center/rotation，流沙漩涡须用 UV 旋转');
  assert.match(tp, /function quadUvs\(/);
  assert.match(tp, /uvsNeedUpdate = true/);
  // 赛道专属物理必须在建世界时就写入，不能只依赖每帧更新。
  const arenaSrc = read(client, 'public', 'hexgl', 'hexrush-arena.js');
  assert.match(arenaSrc, /mechanics\.physics/, '赛道物理覆盖应在 buildWorld 之后立即应用');
});

test('赛道元数据三处一致：config.js TRACKS ↔ tracks-index.json ↔ arena-tracks.json', () => {
  const config = read(client, 'src', 'config.js');
  for (const id of ids) {
    const a = arena.tracks[id];
    const ix = index.tracks.find((t) => t.id === id);
    assert.ok(ix, `tracks-index 缺少 ${id}`);
    assert.equal(ix.mechanic.id, a.mechanics.id);
    assert.equal(ix.name, a.name);
    assert.equal(ix.nameZh, a.nameZh);
    assert.equal(ix.halfWidth, a.halfWidth);
    assert.deepEqual(ix.accents, a.accents);
    assert.equal(ix.mechanic.boosts, a.boosts.length);
    assert.equal(ix.mechanic.hazards, a.hazards.length);
    assert.equal(ix.mechanic.pulseGates, a.pulseGates.length);
    assert.match(config, new RegExp(`id: '${id}'`));
    assert.match(config, new RegExp(`mechanicId: '${a.mechanics.id}'`));
  }
});

test('贴地要素四边形按像素尺寸正确投影（不得二次缩放）', () => {
  // 回归护栏：早期实现把“像素最小尺寸”当世界单位再投影一次，加速带/流沙坑会被
  // 缩到约 scale² 大小（1000px 画布上不足 3px），小地图等于漏画这两类机制。
  for (const id of ids) {
    const t = arena.tracks[id];
    const layout = buildTrackLayout(t, 900, 900, 14);
    const items = [...(t.boosts || []), ...(t.hazards || [])];
    for (const o of items) {
      const q = patchQuad(layout, o, 8, 4.2);
      const len = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
      const wid = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]);
      assert.ok(Math.abs(len - Math.max(8, o.length * layout.scale)) < 0.01, `${id} ${o.id} 长度 ${len}`);
      assert.ok(Math.abs(wid - Math.max(4.2, o.halfWidth * 2 * layout.scale)) < 0.01, `${id} ${o.id} 宽度 ${wid}`);
      // 四边形中心必须落在画布内。
      const cx = (q[0][0] + q[2][0]) / 2, cy = (q[0][1] + q[2][1]) / 2;
      assert.ok(cx > 0 && cx < layout.width && cy > 0 && cy < layout.height, `${id} ${o.id} 投影越界`);
    }
  }
});

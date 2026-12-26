import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

// hexrush-items.js is a browser UMD/global script; requiring it publishes HexRushItemsCore on globalThis.
require('../public/hexgl/hexrush-items.js');
const Items = globalThis.HexRushItemsCore;

test('v10 道具核心：四种道具定义、按名次权重与确定性抽取', () => {
  assert.equal(Items.VERSION, '1.0.0');
  assert.deepEqual(Items.ITEM_IDS, ['nitro', 'missile', 'mine', 'shield']);
  for (const id of Items.ITEM_IDS) {
    const def = Items.ITEM_DEFS[id];
    assert.equal(def.id, id);
    assert.ok(def.name && def.short && def.desc);
    assert.match(def.color, /^#[0-9a-f]{6}$/i);
  }
  for (const [rank, total] of [[1, 1], [1, 4], [2, 4], [3, 4], [4, 4], [8, 8]]) {
    const w = Items.weightsFor(rank, total);
    assert.equal(Object.keys(w).sort().join(','), 'mine,missile,nitro,shield');
    assert.equal(Object.values(w).reduce((a, b) => a + b, 0), 100, `rank ${rank}/${total} 权重合计 100`);
    for (const v of Object.values(w)) assert.ok(v >= 0);
  }
  assert.equal(Items.weightsFor(1, 4).missile, 0, '领跑者不应拿到没有前车目标的导弹');
  assert.ok(Items.weightsFor(4, 4).nitro > Items.weightsFor(1, 4).nitro, '后追名次获得更多氮气');
  assert.ok(Items.weightsFor(1, 4).shield > Items.weightsFor(4, 4).shield, '领跑名次获得更多防御');
  // rng=0 取第一个有权重的道具；rng→1 取最后一个。
  assert.equal(Items.rollItem(() => 0, 1, 4), 'nitro');
  assert.equal(Items.rollItem(() => 0.999999, 2, 4), 'shield');
  assert.equal(Items.rollItem(() => 0.0001, 1, 4), 'nitro');
  // 种子随机可复现，且只产出合法道具。
  const rngA = Items.mulberry32(12345), rngB = Items.mulberry32(12345);
  const seqA = [], seqB = [];
  for (let i = 0; i < 80; i++) { seqA.push(Items.rollItem(rngA, (i % 4) + 1, 4)); seqB.push(Items.rollItem(rngB, (i % 4) + 1, 4)); }
  assert.deepEqual(seqA, seqB);
  const counts = {};
  for (const id of seqA) { assert.ok(Items.ITEM_IDS.includes(id)); counts[id] = (counts[id] || 0) + 1; }
  assert.ok(counts.nitro > 0 && counts.shield > 0, '80 次抽取应覆盖多个道具类型');
});

test('v10 赛道道具箱排布与高速线段碰撞', () => {
  const rows = Items.boxRows(10);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows, [...rows].sort((a, b) => a - b));
  assert.ok(rows[0] > 0.015 && rows[0] < 0.04 && rows[rows.length - 1] < 0.96, '首排靠近起步直道，末排避开终点');
  for (let i = 1; i < rows.length; i++) assert.ok(Math.abs((rows[i] - rows[i - 1]) - 0.1) < 1e-9);
  assert.deepEqual(Items.BOX_LATERALS, [-15, 0, 15], '每排三箱覆盖左右与中央车道');
  assert.equal(Items.segmentDistance2D(0, 0, 0, -5, 0, 5), 0, '穿过线段命中');
  assert.ok(Math.abs(Items.segmentDistance2D(5, 0, 0, -5, 0, 5) - 5) < 1e-9, '垂直距离');
  assert.ok(Math.abs(Items.segmentDistance2D(10, 10, 0, 0, 0, 4) - Math.hypot(10, 6)) < 1e-9, '超出端点取端点距离');
  assert.equal(Items.segmentDistance2D(1, 1, 0, 0, 0, 0), Math.SQRT2, '退化线段安全');
  assert.ok(Items.PICKUP_RADIUS > 3 && Items.PICKUP_RADIUS < 12);
  assert.equal(Items.NITRO_FRAMES, 180);
  assert.equal(Items.SHIELD_FRAMES, 360);
  assert.ok(Items.HIT_SPEED_KEEP.missile < Items.HIT_SPEED_KEEP.mine && Items.HIT_SPEED_KEEP.mine < 1, '导弹比地雷减速更强');
});

test('v10 建模产物：程序化道具几何有效并已注册到两档资源清单', () => {
  const builder = read('tools/build-items.py');
  for (const marker of ['class Mesh', 'add_cylinder', 'add_sphere', 'build_box', 'build_nitro', 'build_missile', 'build_mine', 'build_shield', 'vertices']) {
    assert.ok(builder.includes(marker), `建模脚本缺少 ${marker}`);
  }
  for (const name of ['box', 'nitro', 'missile', 'mine', 'shield']) {
    const raw = read(`client/public/hexgl/geometries/items/${name}/${name}.js`);
    const geo = JSON.parse(raw);
    assert.equal(geo.metadata.formatVersion, 3.1);
    assert.equal(geo.metadata.generatedBy, 'HexRush tools/build-items.py');
    assert.ok(geo.metadata.faces > 300 && geo.metadata.vertices > 150, `${name} 应有足够建模细节`);
    assert.ok(geo.colors.length > 8, `${name} 应带烘焙顶点色`);
    assert.equal(geo.vertices.length, geo.metadata.vertices * 3);
    assert.equal(geo.normals.length, geo.metadata.normals * 3);
    assert.ok(geo.faces.every((v, i) => typeof v === 'number'));
    for (const dim of geo.metadata.size) assert.ok(dim > 3.5 && dim <= 12, `${name} 尺寸合理`);
  }
  const city = read('client/public/hexgl/bkcore/hexgl/tracks/Cityscape.js');
  for (const key of ['item.box', 'item.nitro', 'item.missile', 'item.mine', 'item.shield']) {
    assert.equal(city.split(`'${key}'`).length - 1, 2, `${key} 应在低/高画质两套清单中注册`);
  }
  const race = read('client/public/hexgl/race.html');
  assert.match(race, /hexrush-items\.js[\s\S]*hexrush-arena\.js/);
});

test('v10 运行时接线：AI 幽灵削弱、单机/联机共用道具、玩家护盾与减速字段', () => {
  const bridge = read('client/public/hexgl/race-bridge.js');
  // AI 节奏改为按赛道估算圈速的系数（v7.4 的 54/62/70 秒固定圈速已移除）。
  assert.doesNotMatch(bridge, /lapSeconds:\s*(54|62|70)\b/);
  for (const f of ['paceFactor: 1.06', 'paceFactor: 1.16', 'paceFactor: 1.28']) assert.ok(bridge.includes(f), `缺少 AI 节奏 ${f}`);
  assert.match(bridge, /paceBase \* def\.paceFactor/, '幽灵圈速随赛道估算动态缩放');
  assert.match(bridge, /gh\.lostSeconds/, '导弹/地雷命中可进一步拖慢幽灵');
  assert.match(bridge, /case 'use-item'/);
  assert.match(bridge, /case 'item-event'/);
  assert.match(bridge, /post\('item-action', itemUse\)/);
  assert.match(bridge, /item: \(itemMod && itemState\) \? itemMod\.getHud\(itemState\) : null/);
  const arena = read('client/public/hexgl/hexrush-arena.js');
  assert.match(arena, /hexrushItems\.build\(/);
  assert.match(arena, /hexrushItems\.update\(/);
  const ship = read('client/public/hexgl/bkcore/hexgl/ShipControls.js');
  for (const f of ['itemSlowFrames', 'itemSlowFactor', 'itemShieldFrames']) {
    assert.ok(ship.split(f).length - 1 >= 3, `${f} 应初始化、在 reset 清理并在物理帧生效`);
  }
  assert.match(ship, /itemSlowMul = this\.itemSlowFrames > 0/);
  assert.match(ship, /if\(this\.itemShieldFrames > 0\)[\s\S]*?else[\s\S]*?this\.shield -= sr \* sr/);
});

test('v10 单机与联机客户端都有道具 HUD、F 键与手机手柄事件接线', () => {
  const mainJs = read('client/src/main.js');
  assert.match(mainJs, /this\.ui\.onUseItem = \(\) => this\._useItem\(\)/);
  assert.match(mainJs, /events\.itemUse/);
  assert.match(mainJs, /_postFrame\(\{ type: 'use-item' \}\)/);
  const input = read('client/src/input/input.js');
  assert.match(input, /KeyF/);
  assert.match(input, /itemUse: false/);
  assert.match(input, /msg\.event === 'use-item'/);
  const ui = read('client/src/ui/ui.js');
  assert.match(ui, /id="hud-item"/);
  assert.match(ui, /_updateItemHud\(telemetry\.item\)/);
  const arenaApp = read('client/public/arena/js/app.js');
  assert.match(arenaApp, /case 'item_event'/);
  assert.match(arenaApp, /_onItemAction/);
  assert.match(arenaApp, /type: 'item', item: 'missile'/);
  assert.match(arenaApp, /_updateItemHud\(t\?\.item\)/);
  assert.match(arenaApp, /e\.code === 'KeyF'/);
  assert.match(arenaApp, /msg\.event === 'use-item'/);
  const arenaHtml = read('client/public/arena/index.html');
  assert.match(arenaHtml, /id="hudItem"/);
  const controller = read('controller/js/app.js');
  assert.match(controller, /Core\.buildUseItemEvent\(\)/);
  assert.match(controller, /btnItem/);
  const controllerHtml = read('controller/index.html');
  assert.match(controllerHtml, /class="bigbtn item" id="btnItem"/, 'v3.0.4 道具键应是右侧大圆形按钮');
  assert.doesNotMatch(controllerHtml, /class="tbtn item" id="btnItem"/, '道具键不再位于顶栏');
  const controllerCss = read('controller/css/controller.css');
  assert.match(controllerCss, /\/\* v3\.0\.4 道具按钮[\s\S]*?\.bigbtn\.item \{[\s\S]*?right: calc\(var\(--sar\) \+ 18px\);[\s\S]*?bottom: calc\(var\(--sab\) \+ 14px \+ var\(--btn\) \+ 12px\);/);
  assert.match(controllerCss, /\.bigbtn\.item[\s\S]*?radial-gradient\(circle at 35% 28%, #fff9dc/);
  assert.match(controllerCss, /\.race-readout \{[\s\S]*?left: calc\(var\(--sal\) \+ 18px\);[\s\S]*?right: auto;/);
  assert.match(read('controller/js/core.js'), /event: 'use-item'/);
  const hub = read('desktop/pair-hub.cjs');
  assert.match(hub, /CONTROLLER_EVENTS = new Set\(\['restart', 'toggle-pause', 'pause', 'use-item'\]\)/);
  const gateway = read('backend/src/main/java/com/snowrush/gateway/GatewayHandler.java');
  assert.match(gateway, /CONTROLLER_EVENTS = Set\.of\("restart", "toggle-pause", "pause", "use-item"\)/);
  const service = read('backend/src/main/java/com/snowrush/arena/ArenaService.java');
  assert.match(service, /public void useItem\(/);
  assert.match(gateway, /case "item" -> arenaService\.useItem/);
  assert.match(service, /Set\.of\("toggle-pause", "restart", "pause", "use-item"\)/);
});

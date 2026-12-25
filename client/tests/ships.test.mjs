// v7.3 五艘飞船（Feisar + 4 个素材包）资源完整性、高科技风格选船目录与接线测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, '..');
const ROOT = path.resolve(CLIENT, '..');
const HEXGL = path.join(CLIENT, 'public', 'hexgl');

const SHIP_IDS = ['feisar', 'overtone', 'xstarfighter', 'fighter', 'ship03'];
const NEW_SHIPS = ['overtone', 'xstarfighter', 'fighter', 'ship03'];
const EXPECTED_SIZE = {
  overtone: [6.2, 2.102, 7.569],
  xstarfighter: [6.2, 1.287, 5.574],
  fighter: [6.2, 1.392, 3.526],
  ship03: [6.2, 1.496, 7.078],
};
const TEXTURED = { overtone: 'textures/ships/overtone/diffuse.png', xstarfighter: 'textures/ships/xstarfighter/diffuse.png' };
const FEISAR_LIMITS = { w: 5.39, h: 1.352, l: 8.36 };

function readJsonish(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 按 THREE.JSONLoader(r53) 的旧 OBJConverter 位掩码格式解析面。 */
function parseFaces(data) {
  const faces = data.faces;
  const out = [];
  let i = 0;
  while (i < faces.length) {
    const mask = faces[i++];
    const n = (mask & 1) ? 4 : 3;
    const idx = faces.slice(i, i + n); i += n;
    let materialIndex = 0;
    if (mask & 2) materialIndex = faces[i++];
    if (mask & 4) i += 1;
    const uvs = [];
    if (mask & 8) { for (let k = 0; k < n; k++) uvs.push(faces[i++]); }
    if (mask & 16) i += 1;
    const normals = [];
    if (mask & 32) { for (let k = 0; k < n; k++) normals.push(faces[i++]); }
    if (mask & 64) i += 1;
    const colors = [];
    if (mask & 128) { for (let k = 0; k < n; k++) colors.push(faces[i++]); }
    out.push({ mask, idx, materialIndex, uvs, normals, colors });
  }
  assert.equal(i, faces.length, 'faces 位掩码流必须恰好读完');
  return out;
}

function bboxOf(data) {
  const v = data.vertices;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      mn[a] = Math.min(mn[a], v[i + a]);
      mx[a] = Math.max(mx[a], v[i + a]);
    }
  }
  return { mn, mx, size: mx.map((m, a) => m - mn[a]) };
}

function loadRegistry() {
  const code = fs.readFileSync(path.join(HEXGL, 'hexrush-ships.js'), 'utf8');
  class Material {
    constructor(opts = {}) { Object.assign(this, opts); this.needsUpdate = false; }
  }
  class Face3 {
    constructor(a, b, c, materialIndex = 0) { this.a = a; this.b = b; this.c = c; this.materialIndex = materialIndex; }
  }
  const THREE = { DoubleSide: 2, NearestFilter: 1003, LinearFilter: 1006, VertexColors: 2, NoColors: 0, MeshBasicMaterial: Material, Face3 };
  const window = { bkcore: {} };
  // eslint-disable-next-line no-new-func
  new Function('window', 'THREE', code)(window, THREE);
  return { reg: window.bkcore.hexgl.hexrushShips, window, THREE };
}

function pngSize(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} 必须是 PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('飞船目录：单人入口与联机入口数据一致，且与后端/运行时白名单一致', async () => {
  const single = await import(pathToFileURL(path.join(CLIENT, 'src', 'ship-catalog.js')).href);
  const arena = await import(pathToFileURL(path.join(CLIENT, 'public', 'arena', 'js', 'ship-catalog.js')).href);
  assert.deepEqual(single.SHIP_IDS, SHIP_IDS);
  assert.deepEqual(arena.SHIP_IDS, SHIP_IDS);
  assert.deepEqual(single.SHIPS, arena.SHIPS, '两份前端目录不得漂移');
  assert.deepEqual(single.SHIPS.map((s) => s.id), SHIP_IDS);
  for (const ship of single.SHIPS) {
    assert.ok(ship.name && ship.en && ship.tag && ship.desc && ship.origin, `${ship.id} 元数据完整`);
    assert.match(ship.accent, /^#[0-9a-f]{6}$/i);
    const thumb = path.join(HEXGL, ship.thumb.replace(/^hexgl\//, ''));
    assert.ok(fs.existsSync(thumb), `缩略图存在：${ship.thumb}`);
    const { width, height } = pngSize(thumb);
    assert.equal(width, 768, 'v7.3 高清渲染缩略图 768×768');
    assert.equal(height, 768);
  }
  assert.equal(single.normalizeShipId('XStarFighter'), 'xstarfighter');
  assert.equal(single.normalizeShipId('unknown'), 'feisar');
  assert.equal(single.normalizeShipId(null), 'feisar');

  const { reg } = loadRegistry();
  assert.deepEqual(reg.ids, SHIP_IDS);
  assert.equal(reg.get('ship03').original, false);
  assert.equal(reg.get('feisar').original, true);

  const backend = fs.readFileSync(path.join(ROOT, 'backend', 'src', 'main', 'java', 'com', 'snowrush', 'arena', 'ArenaService.java'), 'utf8');
  const match = backend.match(/SHIP_IDS\s*=\s*List\.of\(([^)]*)\)/);
  assert.ok(match, '后端 ArenaService.SHIP_IDS 存在');
  const backendIds = [...match[1].matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(backendIds, SHIP_IDS, '后端白名单必须与前端一致');
});

test('原 Feisar 建模与几何文件保持不变', () => {
  const feisar = readJsonish(path.join(HEXGL, 'geometries', 'ships', 'feisar', 'feisar.js'));
  assert.equal(feisar.metadata.vertices, 832);
  assert.equal(feisar.metadata.faces, 1676);
  assert.equal(feisar.metadata.sourceFile, 'feisar2.obj');
  assert.equal(feisar.metadata.generatedBy, 'OBJConverter');
  const parsed = parseFaces(feisar);
  assert.equal(parsed.length, 1676);
  assert.ok(feisar.vertices.length === 832 * 3 && feisar.normals.length === 1110 * 3 && feisar.uvs[0].length === 1326 * 2);
  const box = bboxOf(feisar);
  assert.ok(Math.abs(box.size[0] - FEISAR_LIMITS.w) < 0.02);
  assert.ok(Math.abs(box.size[1] - FEISAR_LIMITS.h) < 0.02);
  assert.ok(Math.abs(box.size[2] - FEISAR_LIMITS.l) < 0.02);
});

test('四艘新飞船几何体：r53 格式完整、归一化到 Feisar 尺度、船头朝 +Z / 底部贴地', () => {
  for (const id of NEW_SHIPS) {
    const file = path.join(HEXGL, 'geometries', 'ships', id, `${id}.js`);
    assert.ok(fs.existsSync(file), `${id} 几何体存在`);
    const data = readJsonish(file);
    const meta = data.metadata;
    assert.equal(meta.generatedBy, id === 'ship03' ? 'HexRush tools/build-ship03.py' : 'HexRush tools/export-ship-packs.py');
    const parsed = parseFaces(data);
    assert.equal(parsed.length, meta.faces, `${id} 面数与元数据一致`);
    assert.ok(parsed.length > 50, `${id} 不是空模型`);
    assert.equal(data.vertices.length, meta.vertices * 3);
    assert.equal(data.normals.length, meta.normals * 3);
    assert.equal(data.uvs[0].length, meta.uvs * 2);
    assert.ok(meta.colors > 4, `${id} 带光照烘焙/调色板顶点色`);
    for (const face of parsed) {
      assert.equal(face.mask, 2 | 8 | 32 | 128, '三角 + 材质索引 + 顶点UV + 顶点法线 + 顶点色');
      assert.equal(face.materialIndex, 0, '统一单材质槽，由运行时按船配置材质');
      for (const v of face.idx) assert.ok(v >= 0 && v < meta.vertices);
      for (const n of face.normals) assert.ok(n >= 0 && n < meta.normals);
      for (const u of face.uvs) assert.ok(u >= 0 && u < meta.uvs);
      for (const c of face.colors) assert.ok(c >= 0 && c < meta.colors, '颜色索引在 colors 表内');
    }
    // 颜色表是 24-bit 整数（r53 new THREE.Color(number) 语义）
    for (const c of data.colors) assert.ok(Number.isInteger(c) && c >= 0 && c <= 0xffffff);
    const box = bboxOf(data);
    assert.ok(box.mn[1] >= -0.005 && box.mn[1] <= 0.01, `${id} 底部贴地 y≈0`);
    assert.ok(Math.abs((box.mn[0] + box.mx[0]) / 2) < 0.02, `${id} x 居中`);
    assert.ok(Math.abs((box.mn[2] + box.mx[2]) / 2) < 0.02, `${id} z 居中`);
    assert.ok(box.size[0] <= 6.21 && box.size[1] <= 2.61 && box.size[2] <= 8.41, `${id} 不超过归一化上限`);
    const exp = EXPECTED_SIZE[id];
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(box.size[a] - exp[a]) < 0.05, `${id} 尺寸轴 ${a}: ${box.size[a]} ≈ ${exp[a]}`);
    // 船头 +Z：机头应在 +Z 方向占明显长度（归一化后 zMax ≈ 长度/2）
    assert.ok(box.mx[2] > 1.6 && box.mn[2] < -1.6, `${id} 沿 Z 轴展开，船头 +Z`);
    if (id === 'fighter') {
      // v7.3: 第四艘改为 spaceship_3（OBJ 导入，宽翼 6.2 / 翼展主导）
      assert.equal(meta.sourceFile, 'spaceship.obj');
      assert.ok(box.mx[0] - box.mn[0] > 6.1, '宽翼截击机 x 向翼展达到上限 6.2');
    }
    if (TEXTURED[id]) {
      const texFile = path.join(HEXGL, TEXTURED[id]);
      assert.ok(fs.existsSync(texFile), `${id} 原始涂装贴图已复制`);
      assert.ok(meta.uvs > 20, `${id} 保留原始 UV，贴图可映射`);
      const { width } = pngSize(texFile);
      assert.ok(width >= 256);
    }
  }
});

test('运行时注册表：换船只替换视觉网格/材质，不动原始 Feisar 资源与其它子节点', () => {
  const { reg, window, THREE } = loadRegistry();
  const geos = {
    'ship.feisar': { id: 'geo-feisar' },
    'ship.overtone': { id: 'geo-overtone' },
    'ship.xstarfighter': { id: 'geo-xstar' },
    'ship.fighter': { id: 'geo-fighter' },
    'ship.ship03': { id: 'geo-ship03' },
    booster: { id: 'geo-booster' },
  };
  const textures = {
    'ship.feisar.diffuse': { id: 'tex-feisar', needsUpdate: false },
    'ship.overtone.diffuse': { id: 'tex-overtone', needsUpdate: false },
    'ship.xstarfighter.diffuse': { id: 'tex-xstar', needsUpdate: false },
  };
  const lib = {
    get(type, key) {
      const table = type === 'geometries' ? geos : type === 'textures' ? textures : null;
      if (!table || !(key in table)) throw new Error(`missing ${type}:${key}`);
      return table[key];
    },
  };
  const ctx = { track: { lib } };
  const baseGeo = geos['ship.feisar'];
  const baseMat = { id: 'base-feisar-mat' };
  const booster = {
    geometry: geos.booster,
    position: { x: 0, y: 0.665, z: -3.8, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  };
  const ship = { geometry: baseGeo, material: baseMat, children: [booster] };
  const kitLeaf = { visible: true };
  const kitNested = { visible: true, children: [{ visible: true }] };
  const kitRoot = { visible: true, children: [{ visible: true }, kitNested] };
  const arena = { ship, shipKit: { group: kitRoot }, shipId: 'feisar' };
  const refs = { ship };

  assert.equal(reg.apply(ctx, arena, refs, 'overtone'), 'overtone');
  assert.equal(ship.geometry, geos['ship.overtone'], '网格替换为 Overtone 导出几何体');
  assert.ok(ship.material instanceof THREE.MeshBasicMaterial);
  assert.equal(ship.material.map, textures['ship.overtone.diffuse'], '贴图使用原厂涂装图集');
  assert.equal(ship.material.vertexColors, THREE.VertexColors, '叠加烘焙光照顶点色');
  assert.equal(ship.material.side, THREE.DoubleSide);
  assert.equal(arena.shipKit.group.visible, false, '非 Feisar 隐藏原厂 Aero Kit');
  assert.equal(kitRoot.children[0].visible, false, 'r53 按对象粒度判可见性，Kit 子网格也必须逐个隐藏');
  assert.equal(kitNested.visible, false);
  assert.equal(kitNested.children[0].visible, false);
  assert.equal(arena.shipId, 'overtone');
  assert.ok(Math.abs(booster.position.z - (-3.435)) < 1e-6 && Math.abs(booster.position.y - 0.967) < 1e-6, '推进火焰对齐新船尾');
  assert.ok(booster.scale.x < 1 && booster.scale.x > 0.5);
  assert.equal(window.HEXRUSH_SHIP_ID, 'overtone');
  assert.equal(ship._hrShipBase.geometry, baseGeo);
  assert.equal(ship._hrShipBase.material, baseMat);

  // 纯顶点色船（ship03）：无贴图、顶点色开启
  assert.equal(reg.apply(ctx, arena, refs, 'ship03'), 'ship03');
  assert.equal(ship.geometry, geos['ship.ship03']);
  assert.equal(ship.material.map, undefined);
  assert.equal(ship.material.vertexColors, THREE.VertexColors);

  // 切回原船：完整恢复原始几何/材质/Aero Kit/推进器位置
  assert.equal(reg.apply(ctx, arena, refs, 'feisar'), 'feisar');
  assert.equal(ship.geometry, baseGeo);
  assert.equal(ship.material, baseMat, '恢复未改动的原 Feisar 材质实例');
  assert.equal(arena.shipKit.group.visible, true);
  assert.equal(kitRoot.children[0].visible, true);
  assert.equal(kitNested.visible, true);
  assert.equal(kitNested.children[0].visible, true);
  assert.ok(kitLeaf.visible);
  assert.deepEqual([booster.position.x, booster.position.y, booster.position.z], [0, 0.665, -3.8]);
  assert.deepEqual([booster.scale.x, booster.scale.y, booster.scale.z], [1, 1, 1]);

  // 未知 id 回退 feisar；资源缺失亦回退，保持可运行
  assert.equal(reg.apply(ctx, arena, refs, 'not-a-ship'), 'feisar');
  delete geos['ship.fighter'];
  assert.equal(reg.apply(ctx, arena, refs, 'fighter'), 'feisar');
  assert.equal(ship.material, baseMat);

  // select(engine) 适配器：使用 engine.track.lib、shipControls.mesh 与 components.arena
  const engine = { track: ctx.track, components: { shipControls: { mesh: ship }, arena } };
  assert.equal(reg.select(engine, 'xstarfighter'), 'xstarfighter');
  assert.equal(ship.geometry, geos['ship.xstarfighter']);
  assert.equal(reg.select(engine, 'xstarfighter'), 'xstarfighter');
  assert.equal(ship.material.map, textures['ship.xstarfighter.diffuse']);

  // 对手用独立材质实例，避免释放时影响本地玩家
  const m1 = reg.createMaterial(ctx, 'overtone');
  const m2 = reg.createMaterial(ctx, 'overtone');
  assert.notEqual(m1, m2);
  assert.equal(m1.map, textures['ship.overtone.diffuse']);
  assert.equal(m1.map.magFilter, THREE.LinearFilter, 'v7.4 贴图改用线性采样，告别像素风');
  const rivalFeisar = reg.createMaterial(ctx, 'feisar');
  assert.equal(rivalFeisar.map, textures['ship.feisar.diffuse']);
});

test('r53 运行期换船：初始化包围球/绘制分组，并把已渲染网格重新登记到场景队列', () => {
  const { reg, THREE } = loadRegistry();
  const mkGeo = (radius, materialIndex = 0) => ({
    faces: [
      new THREE.Face3(0, 1, 2, materialIndex),
      new THREE.Face3(0, 2, 3, materialIndex),
    ],
    morphTargets: [], morphNormals: [],
    boundingSphere: null, boundingBox: null, geometryGroups: undefined,
    computeBoundingSphere() { this.boundingSphere = { radius }; },
    computeBoundingBox() { this.boundingBox = { min: {}, max: {} }; },
  });
  const feisarGeo = mkGeo(5.1);
  const overtoneGeo = mkGeo(4.2);
  const xstarGeo = mkGeo(3.3);
  const boosterGeo = { id: 'booster' };
  const geos = { 'ship.feisar': feisarGeo, 'ship.overtone': overtoneGeo, 'ship.xstarfighter': xstarGeo };
  const lib = { get: (type, key) => (type === 'geometries' ? geos[key] : null) };
  const ctx = { track: { lib } };

  const booster = {
    geometry: boosterGeo,
    position: { x: 0, y: 0.665, z: -3.8, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  };
  const other = { name: 'unrelated-mesh' };
  const otherBuffer = { id: 'other-group' };
  const scene = {
    __objects: [], __objectsAdded: [], __objectsRemoved: [],
    __webglObjects: [{ object: other, buffer: otherBuffer }],
  };
  const mesh = {
    geometry: feisarGeo, material: { id: 'base-mat' }, children: [booster], parent: scene,
    __webglInit: true, __webglActive: true,
  };
  scene.__objects.push(mesh);
  scene.__webglObjects.push({ object: mesh, buffer: { id: 'feisar-group' } });
  const arena = { ship: mesh, shipKit: { group: { visible: true } }, shipId: 'feisar' };

  // 换到 Overtone：几何体补齐包围球/包围盒/分组；旧 Feisar 的渲染行被移除，网格重新排队。
  assert.equal(reg.apply(ctx, arena, { ship: mesh }, 'overtone'), 'overtone');
  assert.equal(overtoneGeo.boundingSphere.radius, 4.2, 'r53 Frustum.contains 需要 boundingSphere');
  assert.ok(overtoneGeo.boundingBox, '包围盒同时补齐');
  assert.equal(overtoneGeo.geometryGroupsList.length, 1, '单材质槽生成 1 个绘制分组');
  assert.equal(overtoneGeo.geometryGroupsList[0].faces3.length, 2);
  assert.equal(overtoneGeo.geometryGroupsList[0].vertices, 6);
  assert.equal(overtoneGeo.geometryGroupsList[0].materialIndex, 0);
  assert.equal(mesh.boundRadius, 4.2);
  assert.equal(mesh.__webglInit, false, '强制渲染器下次帧重新初始化该网格');
  assert.equal(mesh.__webglActive, false);
  assert.deepEqual(scene.__objectsAdded, [mesh], '重新进入 __objectsAdded 队列');
  assert.deepEqual(scene.__webglObjects.map((row) => row.object), [other], '旧几何体渲染行已剔除，其它对象不受影响');

  // 同一帧内重复选择同一艘船：不重复入队
  reg.apply(ctx, arena, { ship: mesh }, 'overtone');
  assert.deepEqual(scene.__objectsAdded, [mesh]);

  // 模拟一帧渲染后 r53 完成初始化：再次换船仍会重新排队，且分组复用不重建。
  mesh.__webglInit = true; mesh.__webglActive = true;
  scene.__objectsAdded.length = 0;
  scene.__webglObjects.push({ object: mesh, buffer: overtoneGeo.geometryGroupsList[0] });
  assert.equal(reg.apply(ctx, arena, { ship: mesh }, 'xstarfighter'), 'xstarfighter');
  assert.equal(xstarGeo.geometryGroupsList.length, 1);
  assert.equal(mesh.__webglInit, false);
  assert.deepEqual(scene.__objectsAdded, [mesh]);
  assert.deepEqual(scene.__webglObjects.map((row) => row.object), [other]);

  // 切回未改动的 Feisar：原几何体同样完成 r53 初始化并可重新登记；原始材质实例保持不变。
  mesh.__webglInit = true; mesh.__webglActive = true;
  scene.__objectsAdded.length = 0;
  scene.__webglObjects.push({ object: mesh, buffer: xstarGeo.geometryGroupsList[0] });
  assert.equal(reg.apply(ctx, arena, { ship: mesh }, 'feisar'), 'feisar');
  assert.equal(mesh.geometry, feisarGeo);
  assert.equal(mesh.material, mesh._hrShipBase.material);
  assert.equal(feisarGeo.boundingSphere.radius, 5.1);
  assert.equal(feisarGeo.geometryGroupsList.length, 1);
  assert.deepEqual(scene.__objectsAdded, [mesh]);

  // 尚未加入场景/尚未渲染的网格（Cityscape 构建期）：只补齐几何体，不写入场景队列。
  const fresh = { geometry: feisarGeo, material: {}, children: [], __webglInit: false };
  const freshGroupsBefore = feisarGeo.geometryGroupsList;
  assert.equal(reg.apply(ctx, { ship: fresh, shipKit: { group: { visible: false } } }, { ship: fresh }, 'overtone'), 'overtone');
  assert.equal(fresh.geometry, overtoneGeo);
  assert.equal(fresh.geometryGroups, undefined, '未渲染网格不伪造队列状态');
  assert.equal(feisarGeo.geometryGroupsList, freshGroupsBefore, '已有分组不被重建');
});

test('引擎接线：五艘飞船可从单人/联机入口传入 HexGL 并在对手船中按 shipId 渲染', () => {
  const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
  const raceHtml = read(HEXGL, 'race.html');
  assert.ok(raceHtml.indexOf('hexrush-ships.js') > 0 && raceHtml.indexOf('hexrush-ships.js') < raceHtml.indexOf('hexrush-arena.js'), '注册表先于竞技场钩子加载');

  const arenaJs = read(HEXGL, 'hexrush-arena.js');
  assert.match(arenaJs, /hexrushShips\.apply\(ctx, arenaState, refs, window\.HEXRUSH_SHIP_ID \|\| 'feisar'\)/);

  const bridge = read(HEXGL, 'race-bridge.js');
  assert.match(bridge, /applyLocalShip\(cfg\.shipId \|\| window\.HEXRUSH_SHIP_ID\)/, '每次发车应用所选飞船');
  assert.match(bridge, /shipId: shipId, sync: !!cfg\.sync/, 'started 事件回传实际飞船');
  assert.match(bridge, /window\.HEXRUSH_SHIP_ID = normalizeShipId\(message\.shipId/, 'boot 可预选飞船');
  assert.match(bridge, /shipId: normalizeShipId\(window\.HEXRUSH_SHIP_ID\)/);

  const rivals = read(HEXGL, 'hexrush-rivals.js');
  assert.match(rivals, /normalizeShipId\(info\.shipId\)/);
  assert.match(rivals, /reg\.createMaterial\(state\.ctx, shipId\)/);
  assert.match(rivals, /reg\.geometryFor\(state\.ctx, shipId\)/);
  assert.match(rivals, /holder\.shipId !== wantedShip/, '换船后重建对手船');

  const city = read(HEXGL, 'bkcore', 'hexgl', 'tracks', 'Cityscape.js');
  for (const id of NEW_SHIPS) {
    const geoEntry = `'ship.${id}'`;
    assert.ok(city.split(geoEntry).length - 1 >= 2, `Cityscape 低/高画质都加载 ${id} 几何体`);
  }
  assert.ok(city.split("'ship.overtone.diffuse'").length - 1 >= 2);
  assert.ok(city.split("'ship.xstarfighter.diffuse'").length - 1 >= 2);

  const host = read(CLIENT, 'public', 'arena', 'js', 'engine-host.js');
  assert.match(host, /start\(\{ laps = 1, difficulty = 0, sync = false, goAt = 0, clockOffsetMs = 0, gridSlot = 0, shipId = 'feisar' \}/);
  assert.match(host, /config: \{ laps, difficulty, sync, goAt, clockOffsetMs, gridSlot, shipId \}/);

  const mainJs = read(CLIENT, 'src', 'main.js');
  assert.match(mainJs, /shipId: normalizeShipId\(this\.shipId\)/, '单人发车携带 shipId');
  assert.match(mainJs, /selectedShipId: this\.shipId/);
  assert.match(mainJs, /onSelectShip: \(id\) => this\._setShipId\(id\)/);
  assert.match(mainJs, /localStorage\.getItem\(SHIP_STORAGE_KEY\)/);

  const ui = read(CLIENT, 'src', 'ui', 'ui.js');
  assert.match(ui, /_shipDockHtml/);
  assert.match(ui, /data-ship="\$\{s\.id\}"/);
  assert.match(ui, /showHUD\(mode, ship = null, trackId = 'aurora'\)/, 'HUD 必须接收 trackId，小地图才不会串图');
  assert.match(mainJs, /showHUD\(this\.mode, getShip\(this\.shipId\), this\.trackId\)/, '发车时把当前赛道传给 HUD');

  const app = read(CLIENT, 'public', 'arena', 'js', 'app.js');
  assert.match(app, /_renderShipPicker\(\)/);
  assert.match(app, /shipId: normalizeShipId\(this\.shipId\) \}\)/, '创建房间携带 shipId');
  assert.match(app, /arenaApi\.joinRoom\(code, name, normalizeShipId\(this\.shipId\)\)/, '加入房间携带 shipId');
  assert.match(app, /shipId: normalizeShipId\(this\._selfPlayer\(\)\?\.shipId \|\| this\.shipId\)/, '联机发车携带 shipId');
  assert.match(app, /shipId: normalizeShipId\(p\.shipId\)/, '对手快照包含 shipId');
  assert.match(app, /pilot-ship/, '候场名单展示每位选手的飞船');

  const net = read(CLIENT, 'public', 'arena', 'js', 'net.js');
  assert.match(net, /createRoom\(\{ name, laps = 1, difficulty = 0, trackId = 'aurora', shipId = 'feisar' \}\)/);
  assert.match(net, /joinRoom\(code, name, shipId = 'feisar'\)/);

  const arenaHtml = read(CLIENT, 'public', 'arena', 'index.html');
  assert.match(arenaHtml, /id="shipPickerGrid"/);
  const styles = read(CLIENT, 'public', 'arena', 'arena.css') + read(CLIENT, 'src', 'styles.css');
  assert.match(styles, /image-rendering: pixelated/);
  assert.match(styles, /\.ship-card\.is-active/);
});

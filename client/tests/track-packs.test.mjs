// v9.1 CIRCUITS: circuit 01 is the untouched v7 AURORA VERTIGO (legacy runtime);
// circuits 03 (NEON METROPOLIS · grid) and 05 (DUNE EMPIRE · rose) are restored to their
// original fully symmetric layouts; circuits 02 (magma) and 04 (cryo) remain seeded random
// layouts, and only magma (from the v9.0 seeded pick over magma/neon/cryo/solar) still uses
// the original jump + divider pattern. This suite validates data, geometry, baked maps and wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hexgl = path.join(ROOT, 'client', 'public', 'hexgl');
const dataDir = path.join(hexgl, 'data');
const manifestDir = path.join(ROOT, 'design', 'exports');
const LEGACY_DIR = path.join(ROOT, 'design', 'legacy-v7');
const ALL = ['aurora', 'magma', 'neon', 'cryo', 'solar'];
const RANDOM = ['magma', 'cryo'];
const SYMMETRIC = ['neon', 'solar'];
const LEGACY_PATTERN_IDS = ['magma'];
const RANDOM_SEEDS = { magma: 13, cryo: 78 };
const GRID_SPEC = { half: 1480, dz: 300, passes: 8, bumps: [[1, 340, 220, 130], [3, -200, 220, 130], [4, -520, 220, 130], [6, 300, 220, 130]] };
const ROSE_SPEC = { R0: 1500, d: 0.52, k: 6, phase: 0.2, swirl: 0.35 };
const NEON_TIPS = ['霓虹大道 · 冲坡越过光闸', '直线中段 · 贴线起跳', '街块绕行后 · 飞越光障', '末段直道 · 全速腾空'];
const SOLAR_TIPS = ['沙海外弧 · 冲坡越过岩闸', '沙脊直道 · 贴线起跳', '内圈回旋 · 飞越岩障', '回程沙谷 · 全速腾空'];

function loadPacks() {
  const source = fs.readFileSync(path.join(dataDir, 'track-packs.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: 'track-packs.js' });
  return sandbox.window.HEXRUSH_TRACK_PACKS;
}
const readManifest = (id) => JSON.parse(fs.readFileSync(path.join(manifestDir, `track-${id}.json`), 'utf8'));
const plain = (v) => JSON.parse(JSON.stringify(v));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Minimal 8-bit RGB non-interlaced PNG decoder (the format PIL emits for our maps). */
function decodePng(buffer) {
  assert.equal(buffer.readUInt32BE(0), 0x89504e47, 'PNG signature');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buffer.length) {
    const len = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const chunk = buffer.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4);
      bitDepth = chunk[8]; colorType = chunk[9];
      assert.equal(chunk[12], 0, 'maps must be non-interlaced');
    } else if (type === 'IDAT') idat.push(chunk);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  assert.equal(bitDepth, 8);
  assert.equal(colorType, 2, 'RGB PNG');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 3, stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      cur[x] = v;
    }
    prev = cur;
  }
  return { width, height, data: out };
}

const MAP = 2048, WORLD = 6000, RATIO = MAP / WORLD;
function sampleWorld(map, x, z) {
  const px = Math.round(map.width / 2 + x * RATIO);
  const py = Math.round(map.height / 2 + z * RATIO);
  assert.ok(px >= 0 && py >= 0 && px < map.width && py < map.height, `sample out of map (${x},${z})`);
  const i = (py * map.width + px) * 3;
  return [map.data[i], map.data[i + 1], map.data[i + 2]];
}
const heightValue = ([r, g, b]) => r + g * 255 + b * 65025;
const deckAt = (heightMap, x, z) => heightValue(sampleWorld(heightMap, x, z)) / 10 - 1;
const routePointAt = (p, station) => {
  const n = p.route.length - 1;
  const f = ((station % 1) + 1) % 1 * n;
  const i0 = Math.floor(f), t = f - i0;
  const a = p.route[i0], b = p.route[(i0 + 1) % n];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
};

test('v9.1 赛道包：1 号原版极光保留 v7 数据，3/5 号恢复最初版本完全对称布局，2/4 号为固定种子随机赛道，索引与竞技端一致', () => {
  const packs = loadPacks();
  assert.deepEqual(Object.keys(packs).sort(), [...ALL].sort());
  const shapes = new Set(), mechanics = new Set();
  for (const id of ALL) {
    const p = packs[id];
    assert.equal(p.id, id);
    assert.equal(p.version, 8);
    assert.ok(p.name && p.nameZh && p.subtitle && p.tagline, `${id} metadata`);
    assert.ok(p.mechanics && typeof p.mechanics.id === 'string' && p.mechanics.id, `${id} mechanics.id`);
    mechanics.add(p.mechanics.id);
    assert.ok(p.halfWidth >= 40, `${id} halfWidth=${p.halfWidth}`);
    assert.equal(p.start.kind, 'start');
    assert.equal(p.finish.kind, 'finish');
    assert.equal(p.checkpoints.length, 3);
    for (const key of ['primary', 'secondary', 'accent', 'roadA', 'roadB', 'skyTop', 'skyMid', 'skyBottom', 'fog', 'armor', 'warn', 'edge']) {
      assert.ok(Number.isFinite(p.theme[key]), `${id} theme.${key}`);
    }
    assert.ok(p.theme.pattern && p.theme.backdrop, `${id} theme pattern/backdrop`);
    shapes.add(`${p.theme.pattern}:${p.theme.backdrop}:${p.theme.roadA}:${p.theme.skyTop}`);
  }
  assert.equal(shapes.size, 5, '五条赛道的主题纹理/天空/路面配色必须各不相同');
  assert.equal(mechanics.size, 5, '五条赛道的标志玩法机制必须各不相同');

  // ---- Circuit 01: the untouched original v7 AURORA VERTIGO ----
  const aurora = packs.aurora;
  assert.equal(aurora.name, 'AURORA VERTIGO');
  assert.equal(aurora.legacy.runtime, 'legacy-v7-pipeline');
  assert.equal(aurora.legacy.ref, 'backup/v7.6-pre-rebase');
  assert.equal(aurora.legacy.version, 7);
  assert.equal(aurora.shape, 'legacy-aurora-v7');
  assert.equal(aurora.jumpPattern, 'legacy');
  assert.equal(aurora.obstaclePattern, 'legacy_dividers');
  assert.equal(aurora.legacyPattern, undefined);
  assert.equal(aurora.collisionUrl, 'textures/tracks/cityscape/collision-aurora.png');
  assert.equal(aurora.heightUrl, 'textures/tracks/cityscape/height-wide.png');
  assert.equal(aurora.physics, null, 'legacy circuit owns no v8 physics override');
  assert.equal(aurora.lapLength, 32106.8);
  assert.equal(aurora.lapEstimateSec, 95.3);
  assert.equal(aurora.halfWidth, 62.63);
  assert.equal(aurora.route.length - 1, 268, 'v7 route sample count');
  assert.equal(aurora.checkpoints.length, 3);
  aurora.checkpoints.forEach((c, i) => {
    assert.ok(c.station > 0 && c.station < 1, `aurora checkpoint station ${c.station}`);
    if (i > 0) assert.ok(c.station > aurora.checkpoints[i - 1].station, 'legacy checkpoint order');
  });
  assert.equal(aurora.arrows.length, 0, 'original v7 has no v8 arrow boards');
  assert.equal(aurora.barriers.length, 0, 'original v7 has no v8 bulwarks');
  assert.equal(aurora.boosts.length, 0);
  assert.equal(aurora.hazards.length, 0);
  assert.equal(aurora.pulseGates.length, 0);
  assert.equal(aurora.mechanics.type, 'legacy');
  assert.equal(aurora.mechanics.id, 'classic_sector');
  assert.equal(aurora.jumpPattern, 'legacy');
  assert.equal(aurora.jumps.pattern, 'legacy');
  assert.equal(aurora.jumps.ramps.length, 4);
  const auroraLegacyIds = ['polar', 'aurora', 'titan', 'zenith'];
  const auroraArcs = [160, 140, 125, 100];
  const auroraChords = [1113.3, 855.18, 948.35, 1106.39];
  const auroraFrames = [226, 183, 204, 220];
  const auroraStations = [0.075201, 0.286716, 0.45068, 0.788839];
  aurora.jumps.ramps.forEach((r, i) => {
    assert.equal(r.legacyId, auroraLegacyIds[i], `aurora ramp ${i} legacyId`);
    assert.equal(r.arc, auroraArcs[i], `aurora ramp ${i} arc`);
    assert.equal(r.chord, auroraChords[i], `aurora ramp ${i} chord`);
    assert.equal(r.flightFrames, auroraFrames[i], `aurora ramp ${i} flightFrames`);
    assert.equal(r.station, auroraStations[i], `aurora ramp ${i} lip station`);
    assert.equal(r.rise, 12);
    assert.equal(r.halfWidth, 15);
    assert.ok(r.name && r.nameZh && r.tip, `aurora ramp ${i} labels`);
    assert.ok(['POLAR LEAP', 'AURORA LEAP', 'TITAN ASCENT', 'ZENITH SOAR'].includes(r.name), `aurora ramp ${i} name ${r.name}`);
    for (const key of ['foot', 'lip', 'target', 'dir', 'right', 'landingDir', 'cp1', 'cp2']) assert.ok(r[key], `aurora ramp.${key}`);
  });
  assert.equal(aurora.dividers.length, 2, 'original v7 divider obstacles');
  assert.deepEqual(Array.from(aurora.dividers, (d) => d.id), ['divider-1', 'divider-2']);
  assert.deepEqual(Array.from(aurora.dividers, (d) => d.side), [-1, 1]);
  assert.deepEqual(Array.from(aurora.dividers, (d) => d.gridDistance), [357.65, 576.75]);
  for (const d of aurora.dividers) {
    assert.equal(d.pattern, 'legacy_dividers');
    assert.equal(d.inner, 24);
    assert.equal(d.outer, 62);
    assert.equal(d.radius, 11);
    assert.equal(d.topHeight, 3.4);
    assert.equal(d.apron, 7);
    assert.equal(d.anchorOuter, 64);
  }

  // ---- Circuits 02 & 04: seeded random layouts + per-circuit mechanics ----
  for (const id of RANDOM) {
    const p = packs[id];
    const m = readManifest(id);
    assert.equal(p.legacy, undefined, `${id} must not use the legacy runtime`);
    assert.equal(p.shape, 'random');
    assert.equal(p.shapeParams.seed, RANDOM_SEEDS[id], `${id} random seed`);
    assert.equal(m.generation.kind, 'random');
    assert.equal(m.generation.seed, RANDOM_SEEDS[id]);
    assert.equal(m.generation.symmetric, false);
    assert.ok(p.lapLength >= 20000 && p.lapLength <= 30000, `${id} lapLength=${p.lapLength}`);
    assert.ok(p.lapEstimateSec >= 80 && p.lapEstimateSec <= 112, `${id} lapEstimateSec=${p.lapEstimateSec}`);
    assert.ok(p.route.length >= 600, `${id} route samples`);
    p.checkpoints.forEach((c, i) => {
      assert.ok(Math.abs(c.station - (i + 1) * 0.25) < 1e-9, `${id} checkpoint station ${c.station}`);
    });
    assert.equal(p.jumps.ramps.length, 4, `${id} flyable jumps`);
    let kinds = { left: 0, right: 0, jump: 0, straight: 0 };
    for (const a of p.arrows) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
    assert.ok(p.arrows.length >= 30, `${id} arrows=${p.arrows.length}`);
    assert.equal(kinds.jump, 4);
    assert.ok(kinds.left >= 2 && kinds.right >= 2, `${id} turn arrows ${JSON.stringify(kinds)}`);
    assert.ok(kinds.straight >= 8, `${id} straight arrows`);
    // layout flags must agree across pack, manifest, index and arena-tracks
    const isLegacyPattern = LEGACY_PATTERN_IDS.includes(id);
    assert.equal(p.jumpPattern, isLegacyPattern ? 'legacy' : 'v8_bulwark', `${id} pack jumpPattern`);
    assert.equal(p.obstaclePattern, isLegacyPattern ? 'legacy_dividers' : 'v8_bulwark', `${id} pack obstaclePattern`);
    assert.equal(m.jumpPattern, p.jumpPattern, `${id} manifest jumpPattern`);
    assert.equal(m.obstaclePattern, p.obstaclePattern, `${id} manifest obstaclePattern`);
  }

  // ---- Circuits 03 & 05: restored original fully symmetric layouts (grid / rose) ----
  for (const id of SYMMETRIC) {
    const p = packs[id];
    const m = readManifest(id);
    assert.equal(p.legacy, undefined, `${id} must not use the legacy runtime`);
    assert.equal(p.legacyPattern, undefined, `${id} must not use the legacy pattern`);
    assert.ok(['grid', 'rose'].includes(p.shape), `${id} shape=${p.shape}`);
    assert.equal(m.generation.kind, p.shape, `${id} manifest generation kind`);
    assert.equal(m.generation.seed, null, `${id} symmetric layouts are not seeded random`);
    assert.equal(m.generation.symmetric, true, `${id} manifest symmetric flag`);
    assert.ok(Math.abs(m.lapLength - p.lapLength) < 0.5, `${id} manifest/pack lapLength`);
    assert.ok(Math.abs(m.lapEstimateSec - p.lapEstimateSec) < 0.06, `${id} manifest/pack est`);
    assert.ok(p.lapLength >= 20000 && p.lapLength <= 30000, `${id} lapLength=${p.lapLength}`);
    p.checkpoints.forEach((c, i) => {
      assert.ok(Math.abs(c.station - (i + 1) * 0.25) < 1e-9, `${id} checkpoint station ${c.station}`);
    });
    assert.equal(p.jumpPattern, 'v8_bulwark', `${id} restored v8_bulwark jumps`);
    assert.equal(p.obstaclePattern, 'v8_bulwark', `${id} restored v8_bulwark obstacles`);
    assert.equal(p.barriers.length, 4, `${id} four energy/rock gates`);
    assert.equal(p.dividers.length, 0, `${id} no legacy dividers on restored symmetric layout`);
    assert.equal(p.jumps.ramps.length, 4, `${id} flyable jumps`);
    let kinds = { left: 0, right: 0, jump: 0, straight: 0 };
    for (const a of p.arrows) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
    assert.equal(kinds.jump, 4);
    assert.ok(kinds.left >= 2 && kinds.right >= 2, `${id} turn arrows ${JSON.stringify(kinds)}`);
    assert.ok(kinds.straight >= 8, `${id} straight arrows`);
  }
  // NEON METROPOLIS (03): original grid city block spec, cyber theme, 27.7 km / 109.8 s
  const neon = packs.neon;
  assert.equal(neon.name, 'NEON METROPOLIS');
  assert.equal(neon.shape, 'grid');
  assert.deepEqual(plain(neon.shapeParams), GRID_SPEC, 'neon 必须保持最初版本 grid 棋盘街区对称参数');
  assert.equal(neon.theme.pattern, 'cyber');
  assert.equal(neon.theme.backdrop, 'cyber');
  assert.equal(neon.subtitle, '赛博雨夜 · 棋盘街区霓虹高架');
  assert.ok(neon.tagline.includes('八条双向大道') && neon.tagline.includes('90–488'), 'neon 文案恢复原版对称网格高架描述');
  assert.ok(Math.abs(neon.lapLength - 27679.5) < 1.5, `neon lapLength=${neon.lapLength}`);
  assert.ok(Math.abs(neon.lapEstimateSec - 109.8) < 0.2, `neon lapEstimateSec=${neon.lapEstimateSec}`);
  assert.equal(neon.arrows.length, 39, 'neon arrows');
  assert.equal(neon.pulseGates.length, 3, 'neon keeps the three pulse checkpoints');
  assert.deepEqual(Array.from(neon.jumps.ramps, (r) => r.arc), [110, 118, 112, 110], 'neon arc heights restored');
  assert.deepEqual(Array.from(neon.jumps.ramps, (r) => r.tip), NEON_TIPS, 'neon jump tips restored');
  // The chord is slightly shorter than the 64-u-arc straight span on curves; pin the
  // exact generated values (4 dp) so any drift in the grid geometry is caught.
  assert.deepEqual(Array.from(neon.jumps.ramps, (r) => r.chord), [600.429, 620.4434, 600.4291, 590.4219], 'neon ramp chords');
  // DUNE EMPIRE (05): original rose six-petal spec, 22.0 km / 85.3 s
  const solar = packs.solar;
  assert.equal(solar.name, 'DUNE EMPIRE');
  assert.equal(solar.shape, 'rose');
  assert.deepEqual(plain(solar.shapeParams), ROSE_SPEC, 'solar 必须保持最初版本 rose 六瓣花环对称参数');
  assert.equal(solar.theme.pattern, 'sand');
  assert.equal(solar.theme.backdrop, 'desert');
  assert.equal(solar.subtitle, '烈日沙海 · 六瓣回旋沙丘花环');
  assert.ok(solar.tagline.includes('六瓣回旋沙丘花环') && solar.tagline.includes('365'), 'solar 文案恢复原版六瓣花环描述');
  assert.ok(Math.abs(solar.lapLength - 22049.5) < 1.5, `solar lapLength=${solar.lapLength}`);
  assert.ok(Math.abs(solar.lapEstimateSec - 85.3) < 0.2, `solar lapEstimateSec=${solar.lapEstimateSec}`);
  assert.equal(solar.arrows.length, 31, 'solar arrows');
  assert.equal(solar.hazards.length, 6, 'solar keeps six sand pits');
  assert.deepEqual(Array.from(solar.jumps.ramps, (r) => r.arc), [116, 112, 122, 114], 'solar arc heights restored');
  assert.deepEqual(Array.from(solar.jumps.ramps, (r) => r.tip), SOLAR_TIPS, 'solar jump tips restored');
  assert.deepEqual(Array.from(solar.jumps.ramps, (r) => r.chord), [605.6141, 596.7055, 625.328, 599.9513], 'solar ramp chords');

  // ---- mechanics stay exactly as designed for each circuit ----
  assert.equal(packs.magma.mechanics.type, 'boostPads');
  assert.equal(packs.magma.mechanics.id, 'thermal_vents');
  assert.equal(packs.magma.boosts.length, 6, 'magma thermal vents');
  assert.deepEqual(plain(packs.magma.mechanics.params), { length: 84, halfWidth: 15, strength: 0.9, holdFrames: 70, freePads: 2 });
  assert.equal(packs.magma.hazards.length, 0);
  assert.equal(packs.magma.pulseGates.length, 0);
  for (const b of packs.magma.boosts) {
    assert.ok(b.length === 84 && b.halfWidth === 15 && b.strength === 0.9 && b.holdFrames === 70, 'magma boost params');
  }

  assert.equal(packs.neon.mechanics.type, 'pulseGates');
  assert.equal(packs.neon.mechanics.id, 'checkpoint_pulse');
  assert.equal(packs.neon.pulseGates.length, 3, 'neon pulse gates are the 3 checkpoints');
  assert.deepEqual(plain(packs.neon.mechanics.params), { amount: 0.85, holdFrames: 80 });
  assert.equal(packs.neon.boosts.length, 0);
  assert.equal(packs.neon.hazards.length, 0);
  for (const g of packs.neon.pulseGates) {
    assert.ok(g.amount === 0.85 && g.holdFrames === 80, 'neon pulse gate params');
  }

  assert.equal(packs.cryo.mechanics.type, 'driftOvercharge');
  assert.equal(packs.cryo.mechanics.id, 'drift_overcharge');
  assert.equal(packs.cryo.physics.driftChargeRate, 0.034);
  assert.equal(packs.cryo.physics.driftMinCharge, 0.24);
  assert.equal(packs.cryo.boosts.length, 0);
  assert.equal(packs.cryo.hazards.length, 0);
  assert.equal(packs.cryo.pulseGates.length, 0);

  assert.equal(packs.solar.mechanics.type, 'hazards');
  assert.equal(packs.solar.mechanics.id, 'sand_pits');
  assert.equal(packs.solar.hazards.length, 6, 'solar sand pits');
  assert.deepEqual(plain(packs.solar.mechanics.params), { count: 6, length: 80, halfWidth: 10, drag: 1.6, minSpeed: 0.35 });
  assert.equal(packs.solar.boosts.length, 0);
  assert.equal(packs.solar.pulseGates.length, 0);

  // ---- exported index + arena track table agree with packs ----
  const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'tracks-index.json'), 'utf8'));
  assert.deepEqual(index.order, ALL);
  assert.deepEqual(index.tracks.map((t) => t.id), ALL);
  for (const t of index.tracks) {
    const p = packs[t.id];
    const m = readManifest(t.id);
    assert.equal(t.shape, p.shape, `${t.id} index shape`);
    assert.equal(t.jumpPattern, p.jumpPattern, `${t.id} index jumpPattern`);
    assert.equal(t.obstaclePattern, p.obstaclePattern, `${t.id} index obstaclePattern`);
    assert.equal(t.obstacles, m.obstacleCount, `${t.id} index obstacles`);
    assert.equal(t.barriers, p.barriers.length, `${t.id} index barriers`);
    assert.equal(t.dividers, p.dividers.length, `${t.id} index dividers`);
    if (p.mechanics && p.mechanics.id) assert.equal(t.mechanic.id, p.mechanics.id, `${t.id} index mechanic`);
  }
  const arena = JSON.parse(fs.readFileSync(path.join(dataDir, 'arena-tracks.json'), 'utf8'));
  assert.equal(arena.default, 'aurora');
  for (const id of ALL) {
    const t = arena.tracks[id];
    const p = packs[id];
    assert.equal(t.trackId, id);
    assert.equal(t.shape, p.shape, `${id} arena shape`);
    assert.equal(t.jumpPattern, p.jumpPattern, `${id} arena jumpPattern`);
    assert.equal(t.obstaclePattern, p.obstaclePattern, `${id} arena obstaclePattern`);
    assert.equal(t.start.kind, 'start');
    assert.equal(t.finish.kind, 'finish');
    assert.equal(t.checkpoints.length, 3);
    assert.equal(t.jumps.length, 4);
    assert.equal(t.barriers.length, p.barriers.length, `${id} arena barriers`);
    assert.equal(t.dividers.length, (p.dividers || []).length, `${id} arena dividers`);
    assert.equal(t.dividers.length + t.barriers.length, t.obstacles, `${id} obstacle total`);
    assert.equal(t.arrows.length, p.arrows.length, `${id} arena arrows`);
    assert.ok(t.subtitle && t.tagline && t.accents.length === 3);
    assert.ok(t.lapLength >= 20000 && t.lapEstimateSec >= 78 && t.lapEstimateSec <= 114);
  }
});

test('v9.1 原版模式抽取：种子池仍抽出 magma + neon，但只有仍为随机赛道的 magma 沿用原版飞跃站位与分流岛参数；其余保留 v8 护栏', () => {
  const packs = loadPacks();
  const manifests = Object.fromEntries(ALL.map((id) => [id, readManifest(id)]));
  // The generator picks 2 of the 4 draw-pool circuits with a seeded RNG, then keeps only those still shaped random.
  const generator = fs.readFileSync(path.join(ROOT, 'tools', 'build-tracks.py'), 'utf8');
  assert.match(generator, /LEGACY_PATTERN_SEED\s*=\s*20261226/);
  assert.match(generator, /draw_pool = sorted\(\["magma", "neon", "cryo", "solar"\]\)/);
  assert.match(generator, /def legacy_pattern_ids\(\):[\s\S]{0,900}random\.Random\(LEGACY_PATTERN_SEED\)[\s\S]{0,120}rng\.sample\(draw_pool,\s*2\)/);
  assert.match(generator, /random_ids = \{s\["id"\] for s in TRACKS if s\["shape"\] == "random"\}/);
  assert.match(generator, /active = \[i for i in picked if i in random_ids\]/);
  assert.match(generator, /legacy_ids = legacy_pattern_ids\(\)/);

  const picked = RANDOM.filter((id) => packs[id].jumpPattern === 'legacy');
  assert.deepEqual(picked, LEGACY_PATTERN_IDS, 'only magma (still random, drawn from the seed pool) keeps the original pattern');
  assert.equal(picked.length, 1);
  // neon was drawn in the same seed pick earlier, but has been restored to its original symmetric grid layout
  assert.equal(packs.neon.shape, 'grid');
  assert.equal(packs.neon.jumpPattern, 'v8_bulwark');
  const legacyRandom = picked.map((id) => packs[id]);

  const aurora = packs.aurora;
  const auroraPattern = {
    lapLength: aurora.lapLength,
    halfWidth: aurora.halfWidth,
    ramps: aurora.jumps.ramps,
  };
  for (const p of legacyRandom) {
    const id = p.id;
    const m = manifests[id];
    const lp = p.legacyPattern;
    assert.ok(lp, `${id} has legacyPattern descriptor`);
    assert.equal(lp.selectionSeed, 20261226);
    assert.equal(lp.patternHalfWidth, auroraPattern.halfWidth);
    assert.equal(lp.patternLapLength, auroraPattern.lapLength);
    assert.equal(lp.ramp.length, 64);
    assert.equal(lp.ramp.halfWidth, 15);
    assert.equal(lp.ramp.rise, 12);
    assert.ok(lp.ramp.minFlightFrames === 110 && lp.ramp.maxFlightFrames === 230);
    assert.equal(lp.jumps.length, 4);
    assert.equal(lp.obstacles.length, 2);
    assert.equal(m.jumpCount, 4);
    assert.equal(m.barrierCount, 0);
    assert.equal(m.dividerCount, 2);
    assert.equal(m.obstacleCount, 2);
    assert.equal(m.jumpPattern, 'legacy');
    assert.equal(m.obstaclePattern, 'legacy_dividers');
    assert.deepEqual(m.jumpStations, auroraStationsFor(auroraPattern.ramps));

    // No v8 bulwark on magma; two divider obstacles instead.
    assert.equal(p.barriers.length, 0, `${id} legacy pattern has no v8 bulwark`);
    assert.equal(p.dividers.length, 2, `${id} two divider obstacles`);
    assert.equal(p.dividers.length + p.barriers.length, m.obstacleCount);

    // Jumps: same four lip stations / arcs / rise / halfWidth as the original.
    p.jumps.ramps.forEach((r, i) => {
      const a = auroraPattern.ramps[i];
      assert.equal(r.legacyPattern, true, `${id} ramp ${i} legacyPattern`);
      assert.equal(r.legacyId, a.legacyId, `${id} ramp ${i} legacyId`);
      assert.equal(r.station, a.station, `${id} ramp ${i} lip station equals original (${a.station})`);
      assert.ok(Math.abs(r.station - lp.jumps[i].station) < 1e-9, `${id} ramp ${i} manifest station`);
      assert.equal(r.arc, a.arc, `${id} ramp ${i} arc equals original`);
      assert.equal(r.rise, 12);
      assert.equal(r.halfWidth, 15);
      assert.ok(r.name && r.nameZh && r.tip, `${id} ramp ${i} labels`);
      // Chord keeps the original chord-to-lap proportion (scaled to the shorter lap).
      const wantRatio = a.chord / auroraPattern.lapLength;
      const gotRatio = r.chord / p.lapLength;
      assert.ok(Math.abs(gotRatio - wantRatio) / wantRatio < 0.03, `${id} ramp ${i} chord proportion ${r.chord}/${p.lapLength} vs ${wantRatio}`);
      // Landing stays in the original forward band and the flight is flyable.
      assert.ok(r.targetStation > r.station + 0.02 && r.targetStation < r.station + 0.12, `${id} ramp ${i} landing station`);
      assert.ok(r.flightFrames >= 110 && r.flightFrames <= 230, `${id} ramp ${i} frames=${r.flightFrames}`);
      assert.ok(r.flightSpeed > 4.8 && r.flightSpeed < 5.8, `${id} ramp ${i} speed=${r.flightSpeed}`);
      assert.ok(Math.abs(r.flightSpeed * r.flightFrames - r.pathLength) < 2.5, `${id} ramp ${i} bezier path sync`);
      for (const key of ['foot', 'lip', 'target', 'dir', 'right', 'landingDir', 'cp1', 'cp2']) assert.ok(r[key], `${id} ramp.${key}`);
      // Foot begins one ramp block (64 u along the route) behind the lip; the chord is slightly shorter on curves.
      const footLen = Math.hypot(r.lip.x - r.foot.x, r.lip.z - r.foot.z);
      assert.ok(footLen > 57 && footLen <= 64.2, `${id} ramp ${i} block length ${footLen.toFixed(2)}`);
      assert.ok(Math.abs(Math.hypot(r.dir.x, r.dir.z) - 1) < 1e-4, `${id} ramp ${i} unit direction`);
      // The lip sits on the original lip station along the route.
      const lipAt = routePointAt(p, r.station);
      assert.ok(Math.hypot(lipAt[0] - r.lip.x, lipAt[1] - r.lip.z) < 3.0, `${id} ramp ${i} lip near station point`);
    });

    // Dividers: original capsule profile and grid-relative metre offsets.
    const aDivs = aurora.dividers, bDivs = p.dividers;
    assert.deepEqual(Array.from(bDivs, (d) => d.id), ['divider-1', 'divider-2']);
    assert.deepEqual(Array.from(bDivs, (d) => d.side), [-1, 1]);
    const expectOuter = Math.round((p.halfWidth - 1) * 100) / 100;
    bDivs.forEach((d, i) => {
      const a = aDivs[i];
      assert.equal(d.pattern, 'legacy_dividers');
      assert.equal(d.gridDistance, a.gridDistance, `${id} ${d.id} gridDistance`);
      assert.ok(Math.abs(d.station * p.lapLength - a.gridDistance) < 0.4, `${id} ${d.id} station is gridDistance into the lap`);
      assert.equal(d.inner, 24);
      assert.equal(d.radius, 11);
      assert.equal(d.topHeight, 3.4);
      assert.equal(d.apron, 7);
      assert.equal(d.outer, expectOuter, `${id} ${d.id} outer spans the random road width`);
      assert.equal(d.anchorOuter, Math.round((expectOuter + 2) * 100) / 100);
      assert.ok(d.outer > d.inner + d.radius + 4, `${id} ${d.id} profile fits road`);
    });
    // boost/hazard layouts step around divider obstacles
    for (const b of p.boosts) for (const d of bDivs) assert.ok(Math.abs((b.station || 0) - d.station) > 0.004, `${id} boost clear of divider`);
  }

  // cryo / neon / solar keep the v8 bulwark + full-width ramp pattern.
  for (const id of [...RANDOM, ...SYMMETRIC].filter((i) => !LEGACY_PATTERN_IDS.includes(i))) {
    const p = packs[id];
    assert.equal(p.legacyPattern ?? null, null);
    assert.equal(p.dividers.length, 0, `${id} no legacy dividers`);
    assert.equal(p.barriers.length, 4, `${id} v8 barrier gates`);
    p.barriers.forEach((b) => {
      assert.equal(b.optional, true, `${id} ${b.id} optional jump`);
      assert.ok(b.halfSpan <= 22, `${id} ${b.id} bulwark only covers kicker corridor`);
      assert.ok(b.bypass >= 24, `${id} ${b.id} bypass lane`);
      assert.ok(Math.abs(b.halfSpan + b.bypass - b.roadHalfWidth) < 1.2, `${id} ${b.id} lane math`);
    });
    p.jumps.ramps.forEach((r) => {
      assert.equal(r.halfWidth, 17, `${id} v8 ramp halfWidth`);
      assert.equal(r.legacyPattern, undefined);
      assert.ok(r.chord >= 520 && r.chord <= 700, `${id} ramp chord=${r.chord}`);
      assert.ok(r.flightFrames >= 90 && r.flightFrames <= 140, `${id} flightFrames=${r.flightFrames}`);
      assert.ok(r.flightSpeed > 4.5, `${id} flightSpeed=${r.flightSpeed}`);
    });
  }
});

function auroraStationsFor(ramps) {
  return Array.from(ramps, (r) => Math.round(r.station * 1e6) / 1e6);
}

test('v9.1 几何：2/4 号为种子随机、互不重叠、无旋转或镜像对称；3 号 grid 与 5 号 rose 恢复最初版本对称图形且五条赛道两两不同', () => {
  const packs = loadPacks();
  assert.equal(new Set(RANDOM.map((id) => packs[id].shapeParams.seed)).size, 2, 'two distinct random seeds');
  for (const id of RANDOM) {
    const p = packs[id];
    const m = readManifest(id);
    assert.equal(m.generation.symmetric, false);
    assert.ok(m.minRadius >= 118, `${id} minRadius=${m.minRadius}`);
    assert.ok(m.minSelfClearance >= 2 * p.halfWidth + 38, `${id} minSelfClearance=${m.minSelfClearance}`);
    assert.equal(m.samples, p.route.length - 1, `${id} sample count`);
    assert.ok(Math.abs(m.lapLength - p.lapLength) < 0.5, `${id} manifest/pack lapLength`);
    assert.ok(Math.abs(m.lapEstimateSec - p.lapEstimateSec) < 0.06, `${id} manifest/pack est`);
    // bounds: within the 3000x3000 world half-space minus margin, and match the actual route extents.
    const xs = p.route.map((q) => q[0]), zs = p.route.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    assert.ok(Math.abs(m.bounds.x[0] - x0) < 0.2 && Math.abs(m.bounds.x[1] - x1) < 0.2, `${id} bounds.x`);
    assert.ok(Math.abs(m.bounds.z[0] - z0) < 0.2 && Math.abs(m.bounds.z[1] - z1) < 0.2, `${id} bounds.z`);
    assert.ok(Math.min(x0, z0) > -2470 && Math.max(x1, z1) < 2470, `${id} inside playfield`);
    // not a symmetric figure: no rotation (except 0) or reflection maps the route onto itself.
    const s = symmetryMetrics(p);
    assert.ok(s.rotMin > 200, `${id} rotation symmetry too high (min mean offset ${s.rotMin})`);
    assert.ok(s.refMin > 170, `${id} mirror symmetry too high (min mean offset ${s.refMin})`);
    assert.ok(s.cv >= 0.2 && s.cv <= 0.4, `${id} radial variation cv=${s.cv} (symmetric shapes are ~0)`);
  }
  for (const id of SYMMETRIC) {
    const p = packs[id];
    const m = readManifest(id);
    assert.equal(m.generation.symmetric, true, `${id} restored symmetric layout`);
    assert.equal(p.shapeParams.seed, undefined, `${id} symmetric layout has no random seed`);
    assert.ok(m.minRadius >= 118, `${id} minRadius=${m.minRadius}`);
    assert.ok(m.minSelfClearance >= 2 * p.halfWidth + 38, `${id} minSelfClearance=${m.minSelfClearance}`);
    assert.equal(m.samples, p.route.length - 1, `${id} sample count`);
    assert.ok(Math.abs(m.lapLength - p.lapLength) < 0.5, `${id} manifest/pack lapLength`);
    const xs = p.route.map((q) => q[0]), zs = p.route.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    assert.ok(Math.abs(m.bounds.x[0] - x0) < 0.2 && Math.abs(m.bounds.x[1] - x1) < 0.2, `${id} bounds.x`);
    assert.ok(Math.abs(m.bounds.z[0] - z0) < 0.2 && Math.abs(m.bounds.z[1] - z1) < 0.2, `${id} bounds.z`);
    assert.ok(Math.min(x0, z0) > -2470 && Math.max(x1, z1) < 2470, `${id} inside playfield`);
    const s = symmetryMetrics(p);
    if (id === 'neon') {
      // 8-pass folded grid: 180° rotational + mirror symmetry of the original city-block layout.
      assert.ok(s.rotMin < 80, `neon grid rotation symmetry broken (min mean offset ${s.rotMin})`);
      assert.ok(s.refMin < 80, `neon grid mirror symmetry broken (min mean offset ${s.refMin})`);
      assert.ok(s.cv >= 0.3, `neon grid folds between half and centre (cv=${s.cv})`);
    } else {
      // Six-petal rose: 6-fold rotational symmetry; the wind swirl intentionally twists the petals off mirror symmetry.
      assert.ok(s.rotMin < 40, `solar rose rotation symmetry broken (min mean offset ${s.rotMin})`);
      assert.ok(s.refMin > 100, `solar rose swirl should twist mirror symmetry (min mean offset ${s.refMin})`);
      assert.ok(s.cv >= 0.2 && s.cv <= 0.4, `solar rose radial variation cv=${s.cv}`);
    }
  }
  // every pair of circuits (including the original) is spatially distinct.
  for (let i = 0; i < ALL.length; i++) {
    for (let j = i + 1; j < ALL.length; j++) {
      const a = ALL[i], b = ALL[j];
      const s = pairDistance(packs[a], packs[b]);
      assert.ok(s.mean > 200, `${a}/${b} routes overlap too much (mean nearest ${s.mean})`);
      assert.ok(s.corridor < 0.25, `${a}/${b} share too much corridor (${(s.corridor * 100).toFixed(1)}%)`);
    }
  }
  // random geometry differs structurally from both the closed original circuit and the restored symmetric layouts.
  assert.notEqual(packs.magma.route.length, packs.aurora.route.length);
  assert.ok(packs.neon.route.length >= 600 && packs.solar.route.length >= 600);
});

function subsample(p, k = 220) {
  const r = p.route, n = r.length, out = [];
  for (let i = 0; i < k; i++) {
    const q = r[Math.floor(i * n / k)];
    out.push([q[0], q[1]]);
  }
  return out;
}
function nearest(point, pts) {
  let best = Infinity;
  for (const q of pts) {
    const d = Math.hypot(point[0] - q[0], point[1] - q[1]);
    if (d < best) best = d;
  }
  return best;
}
function symmetryMetrics(p) {
  const A = subsample(p, 180);
  const cx = p.route.reduce((s, q) => s + q[0], 0) / p.route.length;
  const cz = p.route.reduce((s, q) => s + q[1], 0) / p.route.length;
  let rotMin = Infinity, refMin = Infinity;
  for (let k = 1; k < 24; k++) {
    const a = (k * Math.PI) / 12, c = Math.cos(a), s = Math.sin(a);
    let sum = 0;
    for (const [x, z] of A) {
      const dx = x - cx, dz = z - cz;
      sum += nearest([cx + dx * c - dz * s, cz + dx * s + dz * c], A);
    }
    rotMin = Math.min(rotMin, sum / A.length);
  }
  for (let k = 0; k < 24; k++) {
    const a = (k * Math.PI) / 12, c = Math.cos(2 * a), s = Math.sin(2 * a);
    let sum = 0;
    for (const [x, z] of A) {
      const dx = x - cx, dz = z - cz;
      sum += nearest([cx + dx * c + dz * s, cz + dx * s - dz * c], A);
    }
    refMin = Math.min(refMin, sum / A.length);
  }
  const rr = p.route.map((q) => Math.hypot(q[0] - cx, q[1] - cz));
  const mu = rr.reduce((a, b) => a + b, 0) / rr.length;
  const sd = Math.sqrt(rr.reduce((a, b) => a + (b - mu) ** 2, 0) / rr.length);
  return { rotMin: +rotMin.toFixed(1), refMin: +refMin.toFixed(1), cv: +(sd / mu).toFixed(3) };
}
function pairDistance(pa, pb) {
  const A = subsample(pa), B = subsample(pb);
  let sum = 0, close = 0;
  for (const q of A) {
    const d = nearest(q, B);
    sum += d;
    if (d < 60) close++;
  }
  return { mean: +(sum / A.length).toFixed(1), corridor: close / A.length };
}

test('v9.1 物理地图：1 号三张原版地图与 v7 快照逐字节一致；其余烘焙哈希一致，分流岛/护栏/跳台按各自模式为实心或可行驶', () => {
  const packs = loadPacks();
  const aurora = packs.aurora;
  const auroraManifest = readManifest('aurora');
  // original v7 maps are untouched byte-for-byte
  assert.equal(auroraManifest.legacy.mapsVerbatim, true);
  assert.equal(auroraManifest.legacy.untouchedPixels, 0);
  assert.equal(auroraManifest.legacy.totalPixels, MAP * MAP);
  for (const [kind, file, url] of [
    ['collision', 'collision-aurora.png', aurora.collisionUrl],
    ['height', 'height-wide.png', aurora.heightUrl],
  ]) {
    const live = fs.readFileSync(path.join(hexgl, url));
    const snapshot = fs.readFileSync(path.join(LEGACY_DIR, file));
    assert.ok(live.equals(snapshot), `aurora ${kind} map must be the verbatim v7 snapshot`);
    const info = auroraManifest.outputs[kind];
    assert.equal(info.verbatim, true, `aurora ${kind} manifest verbatim`);
    assert.equal(info.bytes, live.length);
    assert.equal(info.sha256, sha256(live));
  }

  for (const id of ALL) {
    const p = packs[id];
    const manifest = readManifest(id);
    assert.ok(manifest.minRadius >= 118, `${id} minRadius=${manifest.minRadius}`);
    assert.ok(manifest.minSelfClearance >= 2 * p.halfWidth + 38, `${id} minSelfClearance=${manifest.minSelfClearance}`);
    for (const [kind, url] of [['collision', p.collisionUrl], ['height', p.heightUrl]]) {
      const buf = fs.readFileSync(path.join(hexgl, url));
      const info = manifest.outputs[kind];
      assert.equal(buf.length, info.bytes, `${id} ${kind} bytes`);
      assert.equal(sha256(buf), info.sha256, `${id} ${kind} sha256`);
    }
    const collision = decodePng(fs.readFileSync(path.join(hexgl, p.collisionUrl)));
    const height = decodePng(fs.readFileSync(path.join(hexgl, p.heightUrl)));
    assert.equal(collision.width, MAP); assert.equal(collision.height, MAP);
    assert.equal(height.width, MAP); assert.equal(height.height, MAP);

    // spawn / start / checkpoints / finish are drivable with valid heights
    assert.equal(sampleWorld(collision, p.spawn.x, p.spawn.z)[0], 255, `${id} spawn drivable`);
    assert.ok(heightValue(sampleWorld(height, p.spawn.x, p.spawn.z)) < 16777, `${id} spawn height valid`);
    for (const cp of [p.start, ...p.checkpoints, p.finish]) {
      assert.equal(sampleWorld(collision, cp.x, cp.z)[0], 255, `${id} ${cp.id} on road`);
      assert.ok(heightValue(sampleWorld(height, cp.x, cp.z)) < 16777, `${id} ${cp.id} height valid`);
    }

    const col = manifest.outputs.collision;
    if (id === 'aurora') {
      // The original circuit is not re-baked: no runtime-painted dividerPixels stats in its manifest.
      assert.equal(col.dividerPixels, undefined);
    } else if (LEGACY_PATTERN_IDS.includes(id)) {
      assert.deepEqual(Object.keys(col.barrierPixels), [], `${id} no v8 barrier pixels`);
      assert.deepEqual(Object.keys(col.dividerPixels), ['divider-1', 'divider-2'], `${id} two baked divider pixels sets`);
      for (const k of ['divider-1', 'divider-2']) assert.ok(col.dividerPixels[k] > 0, `${id} ${k} baked`);
      // 4 ramps each leave a baked kicker footprint
      assert.equal(Object.keys(col.rampPixels).length, 4, `${id} rampPixels`);
    } else {
      assert.deepEqual(Object.keys(col.dividerPixels), [], `${id} no divider pixels`);
      assert.equal(Object.keys(col.barrierPixels).length, 4, `${id} four baked bulwark obstacles`);
      for (const v of Object.values(col.barrierPixels)) assert.ok(v > 0, `${id} barrier pixels`);
      assert.equal(Object.keys(col.rampPixels).length, 4, `${id} rampPixels`);
    }

    // v8 bulwarks: solid wall at centre, wide side lanes open right beside them
    for (const b of p.barriers) {
      assert.equal(sampleWorld(collision, b.x, b.z)[0], 160, `${id} ${b.id} is a solid wall`);
      assert.equal(sampleWorld(collision, b.x + b.rx * (b.halfSpan + 3), b.z + b.rz * (b.halfSpan + 3))[0], 255, `${id} ${b.id} wide side lane opens right beside bulwark`);
      assert.equal(sampleWorld(collision, b.x - b.rx * (b.halfSpan + 3), b.z - b.rz * (b.halfSpan + 3))[0], 255, `${id} ${b.id} left side lane opens`);
    }

    // legacy dividers: capsule along the road, solid at its axis, road centre stays drivable
    for (const d of p.dividers) {
      const side = d.side;
      const axis = (u) => [d.x + d.rx * side * u, d.z + d.rz * side * u];
      const mid = (d.inner + d.outer) / 2;
      assert.equal(sampleWorld(collision, d.x, d.z)[0], 255, `${id} ${d.id} centre line lane stays drivable`);
      for (const u of [d.inner + (d.outer - d.inner) * 0.15, mid, d.inner + (d.outer - d.inner) * 0.85]) {
        const [x, z] = axis(u);
        assert.equal(sampleWorld(collision, x, z)[0], 160, `${id} ${d.id} capsule axis solid at u=${u.toFixed(1)}`);
      }
      // capsule thickness along the tangent at its middle (radius 11, inside ±7)
      const [mx, mz] = axis(mid);
      for (const t of [-8, 0, 8]) {
        assert.equal(sampleWorld(collision, mx + d.tx * t, mz + d.tz * t)[0], 160, `${id} ${d.id} capsule solid at tangential ${t}`);
      }
      // inside lane (between centre line and inner edge) remains open
      const [ix, iz] = axis(d.inner - d.radius - 3);
      assert.equal(sampleWorld(collision, ix, iz)[0], 255, `${id} ${d.id} inner lane open`);
    }

    // ramps: foot / lip / landing drivable and outside the ramp deck open for bypass
    for (const r of p.jumps.ramps) {
      assert.equal(sampleWorld(collision, r.foot.x, r.foot.z)[0], 255, `${id} ${r.id} foot drivable`);
      assert.equal(sampleWorld(collision, r.lip.x, r.lip.z)[0], 255, `${id} ${r.id} lip drivable`);
      assert.equal(sampleWorld(collision, r.target.x, r.target.z)[0], 255, `${id} ${r.id} landing drivable`);
      if (id !== 'aurora') {
        // original v7 ramps may hug the road edge; on other circuits the flank is always drivable so the jump stays optional
        assert.equal(sampleWorld(collision, r.lip.x + r.right.x * (r.halfWidth + 8), r.lip.z + r.right.z * (r.halfWidth + 8))[0], 255, `${id} ${r.id} ramp flank is drivable (jump optional)`);
      }
      assert.ok(heightValue(sampleWorld(height, r.target.x, r.target.z)) < 16777, `${id} ${r.id} landing height valid`);
      const footY = deckAt(height, r.foot.x, r.foot.z);
      const lipY = deckAt(height, r.lip.x, r.lip.z);
      const targetY = deckAt(height, r.target.x, r.target.z);
      assert.ok(Math.abs(targetY - r.targetDeck) <= 0.6, `${id} ${r.id} baked landing ${targetY.toFixed(1)} vs ${r.targetDeck.toFixed(1)}`);
      if (id === 'aurora') {
        // The original kickers are not baked into the map: descriptors are read off the map itself.
        assert.ok(lipY - footY < r.rise + 0.1, `${id} ${r.id} original map has no v8 ramp lift`);
        assert.ok(Math.abs(footY - r.footDeck) <= 0.6 && Math.abs(lipY - r.lipDeck) <= 0.6, `${id} ${r.id} descriptors equal the original deck`);
        assert.equal(r.launchDeckY, +(r.lipDeck + r.rise + 0.18).toFixed(2), `${id} ${r.id} launch deck`);
      } else {
        const want = r.rise + (r.lipDeck - r.footDeck);
        assert.ok(Math.abs((lipY - footY) - want) <= 0.8, `${id} ${r.id} baked ramp lift ${(lipY - footY).toFixed(2)} vs ${want.toFixed(2)}`);
        assert.ok(lipY - footY >= want - 1.2, `${id} ${r.id} ramp rises`);
        assert.ok(Math.abs(footY - r.footDeck) <= 1.2, `${id} ${r.id} baked foot ${footY.toFixed(2)} vs ${r.footDeck}`);
      }
    }
  }
});

test('v9.1 高程：原版极光保留 v7 陡坡剖面（52.8–862.2 m），其余赛道为受控坡度的高架地形，height.png 与 routeY 一致', () => {
  const packs = loadPacks();
  const ranges = new Set(), peakCounts = new Set();
  for (const id of ALL) {
    const p = packs[id];
    const manifest = readManifest(id);
    const n = p.route.length - 1;
    const legacy = id === 'aurora';
    assert.ok(Array.isArray(p.routeY) && p.routeY.length === p.route.length, `${id} routeY length`);
    assert.ok(p.elevation && manifest.elevation, `${id} elevation metadata`);
    assert.ok(p.elevation.range >= 280 && p.elevation.range <= 930, `${id} vertical range=${p.elevation.range}`);
    assert.ok(p.elevation.min >= (legacy ? 50 : 89) && p.elevation.max <= 1015, `${id} deck bounds ${p.elevation.min}-${p.elevation.max}`);
    // original v7 terrain keeps its steep profile (~47% grade); generated circuits are capped at 16%.
    assert.ok(p.elevation.maxGrade <= (legacy ? 0.50 : 0.1605), `${id} maxGrade=${p.elevation.maxGrade}`);
    if (legacy) {
      assert.equal(p.elevation.min, 52.8);
      assert.equal(p.elevation.max, 862.2);
      assert.equal(p.elevation.range, 809.4);
      assert.equal(p.elevation.source, 'legacy height-wide.png');
      assert.equal(manifest.elevation.source, 'legacy height-wide.png');
    } else {
      assert.ok(p.elevation.maxGrade <= 0.16, `${id} generated terrain grade`);
      assert.ok(p.elevation.range >= 280 && p.elevation.range <= 600, `${id} generated vertical range=${p.elevation.range}`);
      assert.ok(Array.isArray(p.elevation.terms) && p.elevation.terms.length >= 2, `${id} layered elevation terms`);
      assert.ok(p.elevation.scale > 0, `${id} elevation scale`);
    }
    assert.ok(Math.abs(manifest.elevation.range - p.elevation.range) < 0.5, `${id} manifest/pack elevation agree`);
    assert.ok(Math.abs((p.elevation.max - p.elevation.min) - p.elevation.range) < 0.5, `${id} range = max - min`);

    let maxStep = 0, peaks = 0, lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      const a = p.routeY[i], b = p.routeY[i + 1];
      assert.ok(Number.isFinite(a), `${id} routeY[${i}] finite`);
      lo = Math.min(lo, a); hi = Math.max(hi, a);
      maxStep = Math.max(maxStep, Math.abs(b - a));
      if (i > 0 && a > p.routeY[i - 1] && a >= b) peaks++;
    }
    assert.ok(maxStep / p.sampleStep <= (legacy ? 0.50 : 0.185), `${id} per-station grade ${(maxStep / p.sampleStep).toFixed(3)}`);
    assert.ok(Math.abs(lo - p.elevation.min) < 0.05 && Math.abs(hi - p.elevation.max) < 0.05, `${id} routeY bounds match metadata`);
    ranges.add(Math.round(p.elevation.range));
    peakCounts.add(peaks);
    assert.ok(peaks >= 3, `${id} profile has multi-layer crests (${peaks})`);

    // The baked 24-bit height map carries the elevation profile at the centreline.
    const height = decodePng(fs.readFileSync(path.join(hexgl, p.heightUrl)));
    let checked = 0;
    for (let k = 1; k < 40; k++) {
      const idx = Math.round((k / 40) * n) % n;
      const station = idx / n;
      if (p.jumps.ramps.some((r) => {
        const cyc = Math.min(Math.abs(station - r.footStation), 1 - Math.abs(station - r.footStation));
        const cycT = Math.min(Math.abs(station - r.targetStation), 1 - Math.abs(station - r.targetStation));
        return cyc * p.lapLength <= 130 || cycT * p.lapLength <= 120;
      })) continue;
      const y = deckAt(height, p.route[idx][0], p.route[idx][1]);
      assert.ok(Math.abs(y - p.routeY[idx]) <= 1.2, `${id} height.png ${y.toFixed(1)} != routeY ${p.routeY[idx].toFixed(1)} at ${idx}`);
      checked++;
    }
    assert.ok(checked >= 25, `${id} elevation probes=${checked}`);

    assert.ok(Math.abs((p.spawn.y - 5) - p.routeY[0]) <= 2.2, `${id} spawn.y=${p.spawn.y} vs deck ${p.routeY[0]}`);
    const profAt = (s) => {
      const f = s * n, i0 = Math.floor(f), t = f - i0;
      return p.routeY[i0] * (1 - t) + p.routeY[(i0 + 1) % n] * t;
    };
    for (const r of p.jumps.ramps) {
      assert.ok(Math.abs(r.launchDeckY - (r.lipDeck + r.rise + 0.18)) <= 2.2, `${id} ${r.id} launchDeckY`);
      if (legacy) {
        // Original descriptors are sampled from the untouched height-wide.png directly, not from the new routeY profile.
        const footY = deckAt(height, r.foot.x, r.foot.z);
        const lipY = deckAt(height, r.lip.x, r.lip.z);
        const targetY = deckAt(height, r.target.x, r.target.z);
        assert.ok(Math.abs(footY - r.footDeck) <= 0.6 && Math.abs(lipY - r.lipDeck) <= 0.6 && Math.abs(targetY - r.targetDeck) <= 0.6, `${id} ${r.id} original deck descriptors`);
        continue;
      }
      // Generated circuits: foot / lip / landing descriptors follow the generated elevation profile,
      // and the baked ramps add exactly their rise on top of the lip.
      assert.ok(Math.abs(r.footDeck - profAt(r.footStation)) <= 1.5, `${id} ${r.id} footDeck ${r.footDeck} vs profile ${profAt(r.footStation).toFixed(1)}`);
      assert.ok(Math.abs(r.lipDeck - profAt(r.station)) <= 1.5, `${id} ${r.id} lipDeck ${r.lipDeck} vs profile ${profAt(r.station).toFixed(1)}`);
      assert.ok(Math.abs(r.targetDeck - profAt(r.targetStation)) <= 1.5, `${id} ${r.id} targetDeck ${r.targetDeck} vs profile ${profAt(r.targetStation).toFixed(1)}`);
      const footY = deckAt(height, r.foot.x, r.foot.z);
      const lipY = deckAt(height, r.lip.x, r.lip.z);
      assert.ok(Math.abs(footY - (r.footDeck + 0.18)) <= 1.6, `${id} ${r.id} baked foot ${footY.toFixed(1)} vs ${(r.footDeck + 0.18).toFixed(1)}`);
      assert.ok(Math.abs(lipY - (r.lipDeck + r.rise + 0.18)) <= 1.6, `${id} ${r.id} baked lip ${lipY.toFixed(1)} vs ${(r.lipDeck + r.rise + 0.18).toFixed(1)}`);
    }
    assert.ok(p.elevation.max - p.elevation.min >= 280, `${id} non-planar`);
  }
  assert.equal(ranges.size, 5, `five distinct vertical ranges: ${[...ranges].join(',')}`);
  assert.equal(peakCounts.size, 5, `five distinct crest rhythms: ${[...peakCounts].join(',')}`);
});

test('v9.1 运行时与联机端接线：legacy aurora 走原版管线，生成赛道用随机/对称路线 + v8 护栏或原版模式跳台；桌面/竞技/配置元数据同步', () => {
  const html = fs.readFileSync(path.join(hexgl, 'race.html'), 'utf8');
  const order = ['data/aurora-vertigo.js', 'data/aurora-jumps.js', 'data/aurora-v7.js', 'data/track-packs.js', 'hexrush-trackpack.js', 'hexrush-jumps.js', 'hexrush-roadworks.js', 'hexrush-arena.js'];
  const positions = order.map((name) => html.indexOf(`<script src="${name}"`));
  positions.forEach((pos, i) => assert.ok(pos >= 0, `race.html missing ${order[i]}`));
  for (let i = 1; i < positions.length; i++) assert.ok(positions[i] > positions[i - 1], `${order[i]} must load after ${order[i - 1]}`);

  const trackpack = fs.readFileSync(path.join(hexgl, 'hexrush-trackpack.js'), 'utf8');
  assert.match(trackpack, /ns\.legacyRuntime = \(pack\.legacy && pack\.legacy\.runtime === 'legacy-v7-pipeline'\) \? 'legacy-v7-pipeline' : null/);
  assert.match(trackpack, /if \(ns\.legacyRuntime\) \{[\s\S]{0,400}return;/);
  assert.match(trackpack, /barriers: \(p\.dividers \|\| \[\]\)\.slice\(\)/);
  assert.match(trackpack, /halfWidth: p\.jumps && p\.jumps\.pattern === 'legacy' \? 15 : 17/);
  for (const marker of ['HEXRUSH_PHYSICS_URLS', 'HEXRUSH_ACTIVE_TRACK', 'ns.buildWorld = function', 'ns.buildGround = function', 'ns.updateWorld = function', 'prebaked: true']) {
    assert.ok(trackpack.includes(marker), `trackpack missing ${marker}`);
  }
  const arena = fs.readFileSync(path.join(hexgl, 'hexrush-arena.js'), 'utf8');
  assert.match(arena, /function activePack\(\)/);
  assert.match(arena, /if \(p && p\.legacy && p\.legacy\.runtime === 'legacy-v7-pipeline'\) return null;/);
  assert.match(arena, /hexrushTrackPack\.buildWorld/);
  const cityscape = fs.readFileSync(path.join(hexgl, 'bkcore', 'hexgl', 'tracks', 'Cityscape.js'), 'utf8');
  assert.match(cityscape, /applyTrackPack/);
  assert.match(cityscape, /if\s*\(pack\.legacy && pack\.legacy\.runtime === 'legacy-v7-pipeline'\) return null;/);
  assert.match(cityscape, /packPhysics\("collision"\)/);
  assert.match(cityscape, /packPhysics\("height"\)/);
  assert.match(cityscape, /HEXRUSH_ACTIVE_TRACK/);
  assert.ok((cityscape.match(/collision-aurora\.png/g) || []).length >= 2, 'legacy fallback maps stay in place');

  const jumps = fs.readFileSync(path.join(hexgl, 'hexrush-jumps.js'), 'utf8');
  assert.match(jumps, /function preparePrebaked\(env\)/);
  assert.match(jumps, /if \(J\.prebaked\) return preparePrebaked\(env\)/);
  const roadworks = fs.readFileSync(path.join(hexgl, 'hexrush-roadworks.js'), 'utf8');
  assert.match(roadworks, /HEXRUSH_CIRCUIT_V7/);

  const bridge = fs.readFileSync(path.join(hexgl, 'race-bridge.js'), 'utf8');
  assert.match(bridge, /HEXRUSH_TRACK_ID/);
  assert.match(bridge, /post\('ready', \{ quality: quality, track: 'Cityscape', trackId: trackId, name: trackName, shipId: [^}]*\}\)/);
  assert.match(bridge, /post\('started', \{ laps: laps, difficulty: difficulty, shipId: [^}]*trackId: trackId \}\)/);

  // Generator markers: seeded random shapes, restored symmetric grid/rose shapes, legacy-pattern jumps and divider obstacles.
  const generator = fs.readFileSync(path.join(ROOT, 'tools', 'build-tracks.py'), 'utf8');
  for (const marker of [
    'import random', 'def random_dense(', '"random": random_dense', 'R0=1750.0', 'np.clip(float(R0) * (1.0 + raw * env), float(lo), float(hi))',
    'def grid_dense(', 'def rose_dense(', '"shape": "grid"', '"shape": "rose"', '"half": 1480.0', '"dz": 300.0', '"passes": 8',
    '"R0": 1500.0', '"d": 0.52', '"k": 6', '"swirl": 0.35',
    'def build_jumps_legacy(', 'def build_dividers(', '"pattern": "legacy_dividers"',
    'jumpPattern', 'obstaclePattern', '"legacyPattern"', 'dividerPixels',
  ]) {
    assert.ok(generator.includes(marker), `generator missing ${marker}`);
  }
  // random specs read seeds 13 / 78; symmetric layouts carry no seed and are flagged symmetric in the manifest.
  for (const seed of Object.values(RANDOM_SEEDS)) {
    assert.match(generator, new RegExp(`"seed":\\s*${seed}\\b`), `generator missing random seed ${seed}`);
  }
  assert.doesNotMatch(generator, new RegExp(`"seed":\\s*53\\b`), 'neon is no longer a seeded random circuit');
  assert.doesNotMatch(generator, new RegExp(`"seed":\\s*104\\b`), 'solar is no longer a seeded random circuit');
  assert.match(generator, /"shape":\s*"random"/);
  assert.match(generator, /spec\["shape"\] != "random"/);

  const config = fs.readFileSync(path.join(ROOT, 'client', 'src', 'config.js'), 'utf8');
  assert.match(config, /export const TRACKS/);
  assert.match(config, /export function resolveTrackId/);
  assert.match(config, /AURORA VERTIGO/);
  assert.ok(config.includes('种子 20261226'), 'config documents the original-pattern pick seed');
  assert.ok(config.includes('棋盘街区霓虹高架') && config.includes('六瓣回旋沙丘花环'), 'config restores neon/solar original subtitles');
  assert.ok((config.match(/随机生成/g) || []).length >= 2, 'config marks the two remaining random circuits');
  assert.ok(config.includes('原版飞跃') || config.includes('原版模式'), 'config mentions legacy pattern circuits');
  const ui = fs.readFileSync(path.join(ROOT, 'client', 'src', 'ui', 'ui.js'), 'utf8');
  assert.match(ui, /track-picker/);
  assert.ok(ui.includes("name: 'AURORA VERTIGO'"), 'ui fallback track is original AURORA VERTIGO');
  assert.ok(ui.includes("mechanicId: 'classic_sector'"), 'ui fallback mechanics is legacy classic_sector');

  const arenaHtml = fs.readFileSync(path.join(ROOT, 'client', 'public', 'arena', 'index.html'), 'utf8');
  for (const marker of ['trackGrid', 'heroTrackName', 'heroTrackNameZh', 'trackTagline', 'trackStats', 'lobbyTrackTag', 'minimapTrackName', 'id="legendGate"']) {
    assert.ok(arenaHtml.includes(marker), `arena index missing ${marker}`);
  }
  const app = fs.readFileSync(path.join(ROOT, 'client', 'public', 'arena', 'js', 'app.js'), 'utf8');
  for (const marker of ['arena-tracks.json', 'legendGate:', '_syncRoomTrack(', 'this.engine.trackId !== trackId']) {
    assert.ok(app.includes(marker), `arena app missing ${marker}`);
  }
  const map = fs.readFileSync(path.join(ROOT, 'client', 'public', 'arena', 'js', 'map.js'), 'utf8');
  assert.match(map, /_drawFeatures\(layout, hero\)/);
  const engineHost = fs.readFileSync(path.join(ROOT, 'client', 'public', 'arena', 'js', 'engine-host.js'), 'utf8');
  assert.match(engineHost, /race\.html\?v=7&arena=1&track=\$\{encodeURIComponent\(this\.trackId\)\}/);
  const main = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.js'), 'utf8');
  assert.match(main, /frame\.src = `\$\{CONFIG\.engine\.page\}\?v=8&track=\$\{encodeURIComponent\(this\.trackId\)\}`/);
  assert.match(main, /_postFrame\(\{ type: 'boot', quality, shipId: this\.shipId, trackId: this\.trackId \}\)/);

  const service = fs.readFileSync(path.join(ROOT, 'backend', 'src', 'main', 'java', 'com', 'snowrush', 'arena', 'ArenaService.java'), 'utf8');
  assert.match(service, /TRACK_IDS = Set\.of\("aurora", "magma", "neon", "cryo", "solar"\)/);
  assert.match(service, /out\.put\("trackId", room\.trackId\)/);
});

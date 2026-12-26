/*
 * HexRush v10 · 赛道道具系统（单机 + 联机共用引擎侧模块）
 *
 * 道具箱沿赛道中心线分布，开局后本地飞船可拾取随机道具（按名次动态权重），
 * 再按 F / 点击 HUD 道具槽 / 手机手柄「道具」键释放：
 *   nitro   氮气推进：+100 km/h 持续约 3 秒
 *   missile 追踪导弹：命中前方最近的对手，破盾/减速
 *   mine    电磁地雷：布设在身后，后车经过触发减速
 *   shield  能量护盾：6 秒内吸收一次导弹/地雷或抵挡撞墙护盾损伤
 * 纯逻辑函数可被 Node 单测 require；Three.js 运行时仅在浏览器 build()/update() 中使用。
 */
(function (root, factory) {
  var core = factory();
  if (typeof module === 'object' && module.exports) module.exports = core;
  root.HexRushItemsCore = core;
  if (root.bkcore && root.bkcore.hexgl) root.bkcore.hexgl.hexrushItems = core;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';
  var ITEM_IDS = ['nitro', 'missile', 'mine', 'shield'];
  var ITEM_DEFS = {
    nitro: { id: 'nitro', name: '氮气推进', short: '氮气', color: '#4de8ff', accent: 0x4de8ff, desc: '+100 km/h 约 3 秒' },
    missile: { id: 'missile', name: '追踪导弹', short: '导弹', color: '#ff8a3d', accent: 0xff8a3d, desc: '锁定前方最近对手' },
    mine: { id: 'mine', name: '电磁地雷', short: '地雷', color: '#ff5fd2', accent: 0xff5fd2, desc: '布设在身后，后车触发' },
    shield: { id: 'shield', name: '能量护盾', short: '护盾', color: '#5cffc8', accent: 0x5cffc8, desc: '6 秒防护，抵挡一次攻击' }
  };
  var BOX_ROWS = 10;
  var BOX_LATERALS = [-15, 0, 15];
  var PICKUP_RADIUS = 7.4;
  var BOX_RESPAWN_SECONDS = 3.2;
  var NITRO_FRAMES = 180;
  var SHIELD_FRAMES = 360;
  var MISSILE_PENALTY_SECONDS = 2.4;
  var MINE_PENALTY_SECONDS = 1.9;
  var HIT_FRAMES = { missile: 96, mine: 72 };
  var HIT_SPEED_KEEP = { missile: 0.60, mine: 0.74 };
  var HIT_SLOW_FACTOR = { missile: 0.68, mine: 0.80 };
  var HIT_SHIELD_DAMAGE = { missile: 0.09, mine: 0.07 };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function num(v, fallback) { var n = Number(v); return Number.isFinite(n) ? n : fallback; }

  /** 按当前名次返回四种道具的权重（‰，合计 100）。领跑偏防御/布雷，后追偏氮气/导弹。 */
  function weightsFor(rank, total) {
    var r = Math.max(1, Math.round(num(rank, 1)));
    var t = Math.max(1, Math.round(num(total, 1)));
    if (t <= 1) return { nitro: 48, missile: 0, mine: 17, shield: 35 };
    if (r <= 1) return { nitro: 30, missile: 0, mine: 30, shield: 40 };
    if (r >= t) return { nitro: 44, missile: 34, mine: 10, shield: 12 };
    return { nitro: 31, missile: 30, mine: 17, shield: 22 };
  }

  /** 确定性道具抽取：rng 返回 [0,1)。 */
  function rollItem(rng, rank, total) {
    var w = weightsFor(rank, total);
    var sum = 0;
    for (var i = 0; i < ITEM_IDS.length; i++) sum += w[ITEM_IDS[i]];
    var x = clamp(typeof rng === 'function' ? Number(rng()) : 0.5, 0, 0.999999) * sum;
    var acc = 0;
    for (i = 0; i < ITEM_IDS.length; i++) {
      var id = ITEM_IDS[i];
      acc += w[id];
      if (x < acc) return id;
    }
    return 'shield';
  }

  /** 每圈道具箱排布：等距 10 排，避开起终点。 */
  function boxRows(count) {
    var n = Math.max(1, Math.min(24, Math.round(num(count, BOX_ROWS))));
    var out = [];
    // 第一排放在起步直道约 2% 处，让新玩家尽快体验拾取；之后等距排布到约 92%。
    for (var i = 0; i < n; i++) out.push((i + 0.22) / n);
    return out;
  }

  function hashString(str) {
    var h = 2166136261 >>> 0;
    var s = String(str || 'hexrush');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = (Number(seed) >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 点到线段距离（XZ 平面），用于高速穿越道具箱的连续碰撞。 */
  function segmentDistance2D(px, pz, ax, az, bx, bz) {
    var dx = bx - ax, dz = bz - az;
    var l2 = dx * dx + dz * dz;
    var t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
    t = clamp(t, 0, 1);
    var qx = ax + dx * t, qz = az + dz * t;
    return Math.sqrt((px - qx) * (px - qx) + (pz - qz) * (pz - qz));
  }

  function pointInPolygon(px, py, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  var ns = {
    VERSION: VERSION, ITEM_IDS: ITEM_IDS, ITEM_DEFS: ITEM_DEFS, BOX_ROWS: BOX_ROWS, BOX_LATERALS: BOX_LATERALS,
    PICKUP_RADIUS: PICKUP_RADIUS, NITRO_FRAMES: NITRO_FRAMES, SHIELD_FRAMES: SHIELD_FRAMES,
    HIT_FRAMES: HIT_FRAMES, HIT_SPEED_KEEP: HIT_SPEED_KEEP, HIT_SLOW_FACTOR: HIT_SLOW_FACTOR, HIT_SHIELD_DAMAGE: HIT_SHIELD_DAMAGE,
    weightsFor: weightsFor, rollItem: rollItem, boxRows: boxRows, hashString: hashString, mulberry32: mulberry32,
    segmentDistance2D: segmentDistance2D, pointInPolygon: pointInPolygon,
    // runtime hooks filled below
    build: function () { return null; }, reset: function () {}, syncRivals: function () {}, update: function () {},
    use: function () { return null; }, applyEvent: function () {}, getHud: function () { return null; }, getDebug: function () { return null; }
  };

  if (typeof window === 'undefined' || typeof document === 'undefined') return ns;

  function libGet(ctx, key) {
    try { return ctx.track.lib.get('geometries', key); } catch (e) { return null; }
  }
  function geomFor(state, id) {
    if (state.geos[id]) return state.geos[id];
    var key = 'item.' + id;
    var geo = libGet(state.ctx, key);
    if (!geo) {
      // 资源缺失时不阻塞比赛：用可读的发光方盒/球体兜底。
      if (id === 'box') geo = new THREE.CubeGeometry(6.2, 6.2, 6.2);
      else if (id === 'mine') geo = new THREE.SphereGeometry(3.2, 10, 8);
      else if (id === 'shield') geo = new THREE.CylinderGeometry(3.4, 3.4, 1.6, 6);
      else if (id === 'nitro') geo = new THREE.CylinderGeometry(1.7, 1.7, 7, 12);
      else geo = new THREE.CylinderGeometry(1.5, 1.5, 7.5, 12);
    }
    state.geos[id] = geo;
    return geo;
  }
  function vertexMat(state) {
    if (!state.materials.item) state.materials.item = new THREE.MeshBasicMaterial({
      color: 0xffffff, side: THREE.DoubleSide, fog: false, vertexColors: THREE.VertexColors
    });
    return state.materials.item;
  }
  function additiveMat(color, opacity) {
    return new THREE.MeshBasicMaterial({
      color: color, transparent: true, opacity: opacity, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false, side: THREE.DoubleSide
    });
  }

  function routeAt(state, progress) {
    var arr = state.route;
    if (!arr || arr.length < 2) return null;
    var n = arr.length - 1;
    var frac = progress - Math.floor(progress);
    if (frac < 0) frac += 1;
    var idx = frac * n;
    var i = Math.floor(idx) % n;
    var j = (i + 1) % n;
    var t = idx - Math.floor(idx);
    var a = arr[i], b = arr[j];
    var c = arr[(i - 1 + n) % n], d = arr[(i + 2) % n];
    var tx = d[0] - c[0], tz = d[1] - c[1];
    var l = Math.sqrt(tx * tx + tz * tz) || 1;
    tx /= l; tz /= l;
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, tx: tx, tz: tz, rx: tz, rz: -tx };
  }
  function deckHeightAt(ship, x, z, fallback) {
    try {
      if (!ship || !ship.heightMap || !ship.heightMap.pixels) return fallback;
      var hm = ship.heightMap;
      var px = hm.pixels.width / 2 + x * ship.heightPixelRatio;
      var pz = hm.pixels.height / 2 + z * ship.heightPixelRatio;
      if (px < 0 || pz < 0 || px >= hm.pixels.width || pz >= hm.pixels.height) return fallback;
      var v = hm.getPixelFBilinear(px, pz);
      if (!(v < 16777)) return fallback;
      return v / 10 - 1;
    } catch (e) { return fallback; }
  }

  function setNotice(state, text) {
    state.notice = String(text || '');
    state.noticeSeq = (state.noticeSeq || 0) + 1;
  }

  function buildBoxes(state) {
    var geo = geomFor(state, 'box');
    var mat = vertexMat(state);
    var palette = [0xffd15c, 0x63e8ff, 0xff6fd8];
    var rows = boxRows(BOX_ROWS);
    var fallbackY = state.ship && state.ship.dummy ? state.ship.dummy.position.y : 40;
    for (var r = 0; r < rows.length; r++) {
      var p = rows[r];
      var c = routeAt(state, p);
      if (!c) continue;
      for (var li = 0; li < BOX_LATERALS.length; li++) {
        var lat = BOX_LATERALS[li];
        var x = c.x + c.rx * lat;
        var z = c.z + c.rz * lat;
        var y = deckHeightAt(state.ship, x, z, fallbackY) + 6.4;
        var group = new THREE.Object3D();
        group.position.set(x, y, z);
        var mesh = new THREE.Mesh(geo, mat);
        mesh.scale.set(0.62, 0.62, 0.62);
        mesh.frustumCulled = false;
        group.add(mesh);
        var ring = new THREE.Mesh(new THREE.TorusGeometry(4.15, 0.34, 6, 24), additiveMat(palette[r % palette.length], 0.74));
        ring.rotation.x = Math.PI / 2;
        ring.frustumCulled = false;
        group.add(ring);
        state.scene.add(group);
        state.boxes.push({ group: group, mesh: mesh, ring: ring, row: r, lateral: lat, progress: p, x: x, z: z, baseY: y, phase: r * 0.71 + li * 1.37, active: true, respawnAt: 0 });
      }
    }
  }

  function buildBubble(state) {
    try {
      var geo = new THREE.SphereGeometry(6.4, 14, 9);
      var mat = new THREE.MeshBasicMaterial({ color: 0x5cffc8, transparent: true, opacity: 0.28, wireframe: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      var bubble = new THREE.Mesh(geo, mat);
      bubble.visible = false; bubble.frustumCulled = false;
      state.scene.add(bubble);
      state.bubble = bubble;
    } catch (e) { state.bubble = null; }
  }

  ns.build = function (env) {
    if (!env || !env.scene || !env.ctx || !env.shipControls) return null;
    var state = {
      scene: env.scene, ctx: env.ctx, ship: env.shipControls, route: env.route || (typeof HEXRUSH_CIRCUIT !== 'undefined' && HEXRUSH_CIRCUIT ? HEXRUSH_CIRCUIT.route : null),
      geos: {}, materials: {}, boxes: [], traps: {}, projectiles: [], bubble: null,
      clock: 0, active: false, online: false, rng: mulberry32(1), ghostPenalty: null,
      inventory: null, pickups: 0, uses: 0, notice: '', noticeSeq: 0,
      singleRivals: [], prevRivalProgress: {}, localProgress: 0, localRank: 1, racerCount: 1, nextTrapId: 1,
      stats: { pickups: 0, uses: 0, hits: 0, blocked: 0, missiles: 0, mines: 0, nitros: 0, shields: 0 }
    };
    try { buildBoxes(state); } catch (e) { state.boxes = []; }
    try { buildBubble(state); } catch (e2) { state.bubble = null; }
    return state;
  };

  function clearTraps(state) {
    Object.keys(state.traps).forEach(function (id) {
      var t = state.traps[id];
      if (t && t.group) state.scene.remove(t.group);
    });
    state.traps = {};
  }
  function clearProjectiles(state) {
    for (var i = 0; i < state.projectiles.length; i++) state.scene.remove(state.projectiles[i].mesh);
    state.projectiles = [];
  }

  ns.reset = function (state, options) {
    if (!state) return;
    var opt = options || {};
    state.active = true;
    state.online = !!opt.online;
    state.ghostPenalty = typeof opt.onGhostHit === 'function' ? opt.onGhostHit : null;
    state.rng = mulberry32(hashString(opt.seed || 'hexrush-items') ^ ((Date.now ? Date.now() : 1) & 0xffff));
    state.clock = 0;
    state.inventory = null;
    state.pickups = 0; state.uses = 0;
    state.notice = ''; state.noticeSeq = 0;
    state.singleRivals = []; state.prevRivalProgress = {};
    state.localProgress = 0; state.localRank = 1; state.racerCount = 1;
    state.stats = { pickups: 0, uses: 0, hits: 0, blocked: 0, missiles: 0, mines: 0, nitros: 0, shields: 0 };
    clearTraps(state); clearProjectiles(state);
    for (var i = 0; i < state.boxes.length; i++) {
      var b = state.boxes[i];
      b.active = true; b.respawnAt = 0; b.group.visible = true;
    }
    if (state.bubble) state.bubble.visible = false;
    if (state.ship) {
      state.ship.itemSlowFrames = 0; state.ship.itemShieldFrames = 0; state.ship.itemSlowFactor = 1;
    }
  };

  ns.syncRivals = function (state, list, meta) {
    if (!state) return;
    state.singleRivals = Array.isArray(list) ? list : [];
    if (meta && Number.isFinite(Number(meta.rank))) state.localRank = Math.max(1, Math.round(Number(meta.rank)));
    if (meta && Number.isFinite(Number(meta.total))) state.racerCount = Math.max(1, Math.round(Number(meta.total)));
  };

  function isRacing(state) {
    var ctx = state.ctx;
    if (!state.active || !ctx || ctx.paused || !ctx.active) return false;
    var g = ctx.gameplay || (ctx.manager && ctx.manager.get && ctx.manager.get('game'));
    if (!ctx.gameplay || ctx.gameplay.step < 4) return false;
    var ship = state.ship;
    return !!ship && !ship.destroyed;
  }

  function computeLocalProgress(state) {
    var arr = state.route;
    var ship = state.ship;
    if (!arr || arr.length < 2 || !ship || !ship.dummy) return state.localProgress;
    var n = arr.length - 1;
    var sx = ship.dummy.position.x, sz = ship.dummy.position.z;
    var best = Infinity, bestI = 0;
    for (var i = 0; i < n; i++) {
      var dx = arr[i][0] - sx, dz = arr[i][1] - sz;
      var d = dx * dx + dz * dz;
      if (d < best) { best = d; bestI = i; }
    }
    var laps = 0;
    try { if (state.ctx.gameplay && state.ctx.gameplay._hrSectors) laps = state.ctx.gameplay._hrSectors.current().lapsCompleted || 0; } catch (e) { /* ignore */ }
    state.localProgress = laps + bestI / n;
    return state.localProgress;
  }

  function updateRank(state) {
    if (state.online) return;
    var ahead = 0;
    for (var i = 0; i < state.singleRivals.length; i++) {
      var r = state.singleRivals[i];
      if (!r || r.status === 'finished') { if (r && r.status === 'finished') ahead += 1; continue; }
      if (num(r.progress, 0) > state.localProgress) ahead += 1;
    }
    state.localRank = 1 + ahead;
    state.racerCount = 1 + state.singleRivals.length;
  }

  function pickGhostAhead(state) {
    var best = null, bestP = Infinity;
    for (var i = 0; i < state.singleRivals.length; i++) {
      var r = state.singleRivals[i];
      if (!r || r.status !== 'racing') continue;
      var p = num(r.progress, -1);
      if (p > state.localProgress + 0.0003 && p < bestP) { bestP = p; best = r; }
    }
    return best;
  }

  function trapMesh(state, id) {
    var geo = geomFor(state, 'mine');
    var mesh = new THREE.Mesh(geo, vertexMat(state));
    mesh.scale.set(0.86, 0.86, 0.86);
    mesh.frustumCulled = false;
    var ring = new THREE.Mesh(new THREE.TorusGeometry(3.8, 0.32, 6, 22), additiveMat(0xff5fd2, 0.72));
    ring.rotation.x = Math.PI / 2; ring.frustumCulled = false;
    var group = new THREE.Object3D();
    group.add(mesh); group.add(ring);
    state.scene.add(group);
    return { id: id, group: group, mesh: mesh, ring: ring, phase: (state.nextTrapId++) * 0.9 };
  }

  function addTrap(state, id, x, y, z) {
    if (state.traps[id]) return state.traps[id];
    var t = trapMesh(state, id);
    t.x = num(x, 0); t.y = num(y, 0); t.z = num(z, 0); t.progress = state.localProgress;
    t.group.position.set(t.x, t.y + 2.5, t.z);
    state.traps[id] = t;
    return t;
  }
  function removeTrap(state, id) {
    var t = state.traps[id];
    if (!t) return;
    state.scene.remove(t.group);
    delete state.traps[id];
  }

  function dropPosition(state) {
    var ship = state.ship;
    var p = ship.dummy.position;
    var yaw = num(ship.rotation && ship.rotation.y, 0);
    var back = 9.0;
    var x = p.x - Math.sin(yaw) * back;
    var z = p.z - Math.cos(yaw) * back;
    return { x: x, y: p.y, z: z };
  }

  function spawnProjectile(state, targetId, targetName) {
    var geo = geomFor(state, 'missile');
    var mesh = new THREE.Mesh(geo, vertexMat(state));
    mesh.scale.set(0.82, 0.82, 0.82);
    mesh.frustumCulled = false;
    var p = state.ship.dummy.position;
    mesh.position.set(p.x, p.y + 2.2, p.z);
    state.scene.add(mesh);
    state.projectiles.push({ mesh: mesh, targetId: targetId, targetName: targetName || '', age: 0, life: 0.62, sx: p.x, sy: p.y + 2.2, sz: p.z });
  }

  function applyHit(state, kind) {
    var ship = state.ship;
    var def = ITEM_DEFS[kind] || ITEM_DEFS.missile;
    if (ship.itemShieldFrames > 0) {
      ship.itemShieldFrames = 0;
      state.stats.blocked += 1;
      setNotice(state, '能量护盾抵挡了' + def.name + '！');
      return false;
    }
    var keep = HIT_SPEED_KEEP[kind] || 0.65;
    var factor = HIT_SLOW_FACTOR[kind] || 0.75;
    ship.speed *= keep;
    ship.boost = 0; ship.boostHold = 0; ship.boostSource = null;
    ship.itemSlowFrames = HIT_FRAMES[kind] || 84;
    ship.itemSlowFactor = factor;
    ship.shield = Math.max(0, ship.shield - (HIT_SHIELD_DAMAGE[kind] || 0.08));
    ship.driftCharge = 0; ship._wasDrifting = false;
    state.stats.hits += 1;
    setNotice(state, '被' + def.name + '命中！速度暂时下降');
    return true;
  }

  ns.applyEvent = function (state, evt) {
    if (!state || !evt) return;
    var kind = evt.kind || evt.event || '';
    if (kind === 'trap-placed') {
      addTrap(state, evt.trapId || ('trap-' + state.nextTrapId), evt.x, evt.y, evt.z);
      if (evt.actorName) setNotice(state, evt.actorName + ' 布设了电磁地雷');
      return;
    }
    if (kind === 'mine-hit') {
      removeTrap(state, evt.trapId);
      if (evt.targetSelf) applyHit(state, 'mine');
      else if (evt.targetName && evt.actorSelf) setNotice(state, '电磁地雷命中 ' + evt.targetName + '！');
      return;
    }
    if (kind === 'missile-hit') {
      if (evt.actorSelf) {
        spawnProjectile(state, evt.targetId, evt.targetName);
        setNotice(state, '追踪导弹命中 ' + (evt.targetName || '前方对手') + '！');
        state.stats.hits += 1;
      }
      if (evt.targetSelf) applyHit(state, 'missile');
      return;
    }
    if (kind === 'missile-miss') {
      if (evt.actorSelf) setNotice(state, '导弹没有找到前方目标');
      return;
    }
  };

  ns.use = function (state) {
    if (!state || !state.inventory) return null;
    if (!isRacing(state)) return null;
    var id = state.inventory;
    var ship = state.ship;
    var def = ITEM_DEFS[id];
    if (!def) { state.inventory = null; return null; }
    state.inventory = null;
    state.uses += 1; state.stats.uses += 1;
    if (id === 'nitro') {
      state.stats.nitros += 1;
      ship.applyOverBoost(1.0, NITRO_FRAMES, 'item-nitro');
      setNotice(state, '氮气推进！+100 km/h 约 3 秒');
      try { if (typeof bkcore !== 'undefined' && bkcore.Audio) bkcore.Audio.play('boost'); } catch (e) { /* optional */ }
      return { item: id };
    }
    if (id === 'shield') {
      state.stats.shields += 1;
      ship.itemShieldFrames = SHIELD_FRAMES;
      ship.shield = Math.min(ship.maxShield || 1, ship.shield + 0.12);
      setNotice(state, '能量护盾展开 6 秒');
      return { item: id };
    }
    if (id === 'missile') {
      state.stats.missiles += 1;
      if (state.online) {
        setNotice(state, '导弹发射，正在锁定前方对手…');
        return { item: id, network: 'missile' };
      }
      var target = pickGhostAhead(state);
      if (target) {
        if (typeof state.ghostPenalty === 'function') state.ghostPenalty(target.id, MISSILE_PENALTY_SECONDS);
        state.stats.hits += 1;
        spawnProjectile(state, target.id, target.name);
        setNotice(state, '追踪导弹命中 ' + target.name + '！');
      } else setNotice(state, '导弹没有找到前方目标');
      return { item: id };
    }
    if (id === 'mine') {
      state.stats.mines += 1;
      var pos = dropPosition(state);
      if (state.online) {
        setNotice(state, '电磁地雷已布设在身后');
        return { item: id, network: 'mine', x: pos.x, y: pos.y, z: pos.z };
      }
      var lid = 'local-' + (state.nextTrapId++);
      addTrap(state, lid, pos.x, pos.y, pos.z);
      state.traps[lid].progress = state.localProgress;
      setNotice(state, '电磁地雷已布设在身后');
      return { item: id };
    }
    return null;
  };

  ns.getHud = function (state) {
    if (!state) return null;
    var ship = state.ship || {};
    var def = state.inventory ? ITEM_DEFS[state.inventory] : null;
    return {
      held: state.inventory || null,
      name: def ? def.name : '', short: def ? def.short : '', color: def ? def.color : '',
      desc: def ? def.desc : '',
      shieldMs: Math.max(0, Math.round((ship.itemShieldFrames || 0) / 60 * 1000)),
      slowMs: Math.max(0, Math.round((ship.itemSlowFrames || 0) / 60 * 1000)),
      notice: state.notice || '', noticeSeq: state.noticeSeq || 0,
      progress: Number(state.localProgress) || 0,
      pickups: state.pickups || 0, uses: state.uses || 0
    };
  };

  ns.getDebug = function (state) {
    if (!state) return null;
    var activeBoxes = 0;
    for (var i = 0; i < state.boxes.length; i++) if (state.boxes[i].active) activeBoxes += 1;
    return {
      version: VERSION, active: !!state.active, online: !!state.online, inventory: state.inventory,
      boxesTotal: state.boxes.length, boxesActive: activeBoxes, traps: Object.keys(state.traps).length,
      projectiles: state.projectiles.length, localProgress: state.localProgress, localRank: state.localRank, racerCount: state.racerCount,
      stats: state.stats, shieldFrames: state.ship ? state.ship.itemShieldFrames || 0 : 0, slowFrames: state.ship ? state.ship.itemSlowFrames || 0 : 0,
      notice: state.notice, noticeSeq: state.noticeSeq, pickups: state.pickups, uses: state.uses
    };
  };

  ns.update = function (state, dt, shipControls, time) {
    if (!state) return;
    var ship = state.ship || shipControls;
    var step = clamp(num(dt, 1), 0, 8);
    var dtSec = step / 60;
    state.clock += dtSec;
    var t = state.clock;
    // 道具箱旋转/浮动/重生
    for (var i = 0; i < state.boxes.length; i++) {
      var b = state.boxes[i];
      if (!b.active && t >= b.respawnAt) { b.active = true; b.group.visible = true; }
      if (!b.group.visible) continue;
      b.group.rotation.y = t * 1.45 + b.phase;
      b.mesh.rotation.x = Math.sin(t * 1.1 + b.phase) * 0.16;
      b.group.position.y = b.baseY + Math.sin(t * 2.4 + b.phase) * 0.55;
      if (b.ring && b.ring.material) b.ring.material.opacity = 0.55 + 0.25 * Math.sin(t * 3 + b.phase);
    }
    // 护盾气泡
    if (state.bubble) {
      var shieldOn = !!(ship && ship.itemShieldFrames > 0);
      state.bubble.visible = shieldOn;
      if (shieldOn) {
        var sp = ship.dummy.position;
        state.bubble.position.set(sp.x, sp.y + 2.1, sp.z);
        var bs = 1 + 0.06 * Math.sin(t * 6);
        state.bubble.scale.set(bs, bs * 0.72, bs);
        state.bubble.rotation.y = t * 1.2;
        state.bubble.material.opacity = 0.22 + 0.10 * Math.sin(t * 5);
      }
    }
    // 地雷 / 飞行中的导弹
    var ids = Object.keys(state.traps);
    for (i = 0; i < ids.length; i++) {
      var tr = state.traps[ids[i]];
      if (tr && tr.group) { tr.mesh.rotation.y = t * 2.2 + tr.phase; tr.group.position.y = tr.y + 2.5 + Math.sin(t * 3.1 + tr.phase) * 0.35; }
    }
    for (i = state.projectiles.length - 1; i >= 0; i--) {
      var pr = state.projectiles[i];
      pr.age += dtSec;
      var u = clamp(pr.age / pr.life, 0, 1);
      var target = null;
      for (var r = 0; r < state.singleRivals.length; r++) if (state.singleRivals[r] && state.singleRivals[r].id === pr.targetId) { target = state.singleRivals[r]; break; }
      var tx, ty, tz;
      if (target && Number.isFinite(Number(target.x))) {
        tx = num(target.x, pr.sx); ty = num(target.y, pr.sy) + 2.6; tz = num(target.z, pr.sz);
      } else {
        var yaw = num(ship && ship.rotation && ship.rotation.y, 0);
        tx = pr.sx + Math.sin(yaw) * 90; ty = pr.sy + 6; tz = pr.sz + Math.cos(yaw) * 90;
      }
      pr.mesh.position.set(pr.sx + (tx - pr.sx) * u, pr.sy + (ty - pr.sy) * u + Math.sin(u * Math.PI) * 4, pr.sz + (tz - pr.sz) * u);
      try { pr.mesh.lookAt(new THREE.Vector3(tx, ty, tz)); } catch (e) { /* optional */ }
      pr.mesh.rotation.z += dtSec * 14;
      if (u >= 1 || pr.age > pr.life + 0.2) { state.scene.remove(pr.mesh); state.projectiles.splice(i, 1); }
    }
    if (!isRacing(state)) return;
    computeLocalProgress(state);
    if (!state.online) updateRank(state);
    // 拾取：线段碰撞覆盖高速帧
    if (!state.inventory && ship && ship.dummy) {
      var prev = ship.collisionPreviousPosition || ship.dummy.position;
      var cur = ship.dummy.position;
      for (i = 0; i < state.boxes.length; i++) {
        b = state.boxes[i];
        if (!b.active) continue;
        var d = segmentDistance2D(b.x, b.z, prev.x, prev.z, cur.x, cur.z);
        if (d <= PICKUP_RADIUS) {
          b.active = false; b.group.visible = false; b.respawnAt = t + BOX_RESPAWN_SECONDS;
          var rank = state.online ? state.localRank : Math.max(1, Math.min(state.racerCount, state.localRank));
          state.inventory = rollItem(state.rng, rank, state.racerCount || 1);
          state.pickups += 1; state.stats.pickups += 1;
          setNotice(state, '拾取道具：' + ITEM_DEFS[state.inventory].name);
          try { if (typeof bkcore !== 'undefined' && bkcore.Audio) bkcore.Audio.play('boost'); } catch (e2) { /* optional */ }
          break;
        }
      }
    }
    // 单机 AI 幽灵压过地雷：按路线进度穿越判定，命中后增加其损失时间。
    if (!state.online && Object.keys(state.traps).length) {
      var trapIds = Object.keys(state.traps);
      for (var ti = 0; ti < trapIds.length; ti++) {
        var trap = state.traps[trapIds[ti]];
        if (!trap || trap.progress == null) continue;
        for (r = 0; r < state.singleRivals.length; r++) {
          var gh = state.singleRivals[r];
          if (!gh || gh.status !== 'racing') continue;
          var gp = num(gh.progress, 0);
          var old = state.prevRivalProgress[gh.id];
          if (old != null && old <= trap.progress && gp >= trap.progress) {
            removeTrap(state, trap.id);
            if (typeof state.ghostPenalty === 'function') state.ghostPenalty(gh.id, MINE_PENALTY_SECONDS);
            state.stats.hits += 1;
            setNotice(state, '电磁地雷命中 ' + (gh.name || '对手') + '！');
            break;
          }
        }
      }
    }
    // 记录本次遥测到达时的幽灵进度（供下一次穿越判定）
    for (r = 0; r < state.singleRivals.length; r++) {
      gh = state.singleRivals[r];
      if (gh && gh.id && Number.isFinite(Number(gh.progress))) state.prevRivalProgress[gh.id] = Number(gh.progress);
    }
  };

  return ns;
});

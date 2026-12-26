/*
 * HexRush host bridge for the vendored HexGL runtime.
 * This file is original glue code: load the engine, accept PC/phone input through postMessage,
 * expose telemetry to the host HUD and emit a finish payload for the backend leaderboard.
 */
(function () {
  'use strict';

  var SOURCE = 'hexgl-frame';
  var parentWindow = window.parent;
  var engine = null;
  var ready = false;
  var booting = false;
  var ended = false;
  var telemetryTimer = null;
  var starting = false;
  var zeroInput = { steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 };
  // v8: the iframe URL (?track=aurora|magma|neon|cryo|solar) picks the pack at
  // script-load time; the bridge reports the active id back to the host.
  var activeTrack = (typeof HEXRUSH_ACTIVE_TRACK !== 'undefined' && HEXRUSH_ACTIVE_TRACK) ? HEXRUSH_ACTIVE_TRACK : null;
  var trackId = (typeof HEXRUSH_TRACK_ID !== 'undefined' && HEXRUSH_TRACK_ID) ? String(HEXRUSH_TRACK_ID) : 'aurora';
  var trackName = activeTrack && activeTrack.name ? String(activeTrack.name) : 'Cityscape';

  function post(type, data) {
    parentWindow.postMessage({ source: SOURCE, type: type, data: data || {} }, '*');
  }

  function num(v, fallback) {
    var n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // v7.2: hull ids are a closed allowlist shared with the backend and UI catalogs.
  var SHIP_IDS = ['feisar', 'overtone', 'xstarfighter', 'fighter', 'ship03'];
  function normalizeShipId(raw) {
    if (bkcore.hexgl.hexrushShips && typeof bkcore.hexgl.hexrushShips.normalize === 'function') {
      return bkcore.hexgl.hexrushShips.normalize(raw);
    }
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    return SHIP_IDS.indexOf(s) >= 0 ? s : 'feisar';
  }

  function applyLocalShip(shipId) {
    var id = normalizeShipId(shipId);
    if (engine && bkcore.hexgl.hexrushShips && typeof bkcore.hexgl.hexrushShips.select === 'function') {
      id = bkcore.hexgl.hexrushShips.select(engine, id);
    }
    window.HEXRUSH_SHIP_ID = id;
    return id;
  }

  function audioPause(paused) {
    try {
      var ctx = bkcore.Audio && bkcore.Audio._ctx;
      if (!ctx) return;
      if (paused && ctx.state === 'running' && typeof ctx.suspend === 'function') {
        var p = ctx.suspend();
        if (p && p.catch) p.catch(function () {});
      } else if (!paused && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var r = ctx.resume();
        if (r && r.catch) r.catch(function () {});
      }
    } catch (e) { /* audio is optional; gameplay never depends on it */ }
  }

  // v10: single-player holographic pace ghosts are deliberately gentler than
  // the v7.4 defaults (54/62/70 s laps were faster than any human). Their lap
  // time now scales from the active track's own speed estimate, so every one
  // of the five circuits gets three beatable AI pace setters.
  var GHOST_DEFS = [
    { id: 'ghost-vega', name: 'VEGA', color: 0x5fe8ff, css: '#5fe8ff', shipId: 'overtone', paceFactor: 1.06, lateral: -14, start: 0.0035 },
    { id: 'ghost-lyra', name: 'LYRA', color: 0x8f7cff, css: '#8f7cff', shipId: 'fighter', paceFactor: 1.16, lateral: 15, start: 0.0065 },
    { id: 'ghost-orion', name: 'ORION', color: 0xffb454, css: '#ffb454', shipId: 'xstarfighter', paceFactor: 1.28, lateral: 1, start: 0.0095 }
  ];
  var GHOST_REFERENCE_LAP_SECONDS = 95.3;
  var ghostsEnabled = false;
  var ghosts = [];
  var ghostLapsTotal = 3;

  function routeData() {
    if (typeof HEXRUSH_CIRCUIT !== 'undefined' && HEXRUSH_CIRCUIT && HEXRUSH_CIRCUIT.route) return HEXRUSH_CIRCUIT.route;
    return null;
  }

  function resetGhosts(enabled, laps) {
    ghostsEnabled = !!enabled;
    ghostLapsTotal = Math.max(1, Math.round(num(laps, 3)));
    ghosts = [];
    if (!ghostsEnabled) return;
    var paceBase = GHOST_REFERENCE_LAP_SECONDS;
    try {
      if (activeTrack && Number(activeTrack.lapEstimateSec) > 0) paceBase = Number(activeTrack.lapEstimateSec);
    } catch (e) { /* fallback */ }
    for (var i = 0; i < GHOST_DEFS.length; i++) {
      var def = GHOST_DEFS[i];
      ghosts.push({
        id: def.id, name: def.name, color: def.color, css: def.css, shipId: def.shipId,
        lapSeconds: Math.round(paceBase * def.paceFactor * 10) / 10, paceFactor: def.paceFactor, lateral: def.lateral, start: def.start,
        lostSeconds: 0,
        x: 0, y: null, z: 0, yaw: 0, progress: def.start, lap: 1, speedKph: 0,
        status: 'racing', placed: false
      });
    }
  }

  // Sample the height map the same way ShipControls.heightCheck does so ghosts
  // hug the deck through Frost Crown / Aurora Ridge / Neon Trough.
  function deckHeightAt(shipControls, x, z) {
    try {
      if (!shipControls || !shipControls.heightMap || !shipControls.heightMap.pixels) return null;
      var px = shipControls.heightMap.pixels.width / 2 + x * shipControls.heightPixelRatio;
      var pz = shipControls.heightMap.pixels.height / 2 + z * shipControls.heightPixelRatio;
      if (px < 0 || pz < 0 || px >= shipControls.heightMap.pixels.width || pz >= shipControls.heightMap.pixels.height) return null;
      var v = shipControls.heightMap.getPixelFBilinear(px, pz);
      if (!(v < 16777)) return null;
      return v / 10 - 1;
    } catch (e) {
      return null;
    }
  }

  function sampleGhost(def, progress, shipControls, fallbackY) {
    var arr = routeData();
    if (!arr || arr.length < 2) return { x: 0, z: 0, yaw: 0, y: fallbackY };
    var n = arr.length - 1;
    var frac = progress >= ghostLapsTotal ? 0 : progress - Math.floor(progress);
    if (frac < 0) frac = 0;
    var idx = frac * n;
    var i = Math.floor(idx) % n;
    var j = (i + 1) % n;
    var t = idx - Math.floor(idx);
    var a = arr[i], b = arr[j];
    var x = a[0] + (b[0] - a[0]) * t;
    var z = a[1] + (b[1] - a[1]) * t;
    var c = arr[(i - 1 + n) % n], d = arr[(i + 2) % n];
    var tx = d[0] - c[0], tz = d[1] - c[1];
    var l = Math.sqrt(tx * tx + tz * tz) || 1;
    tx /= l; tz /= l;
    // right-hand vector of the travel direction (x,z): (tz, -tx)
    x += tz * def.lateral;
    z += -tx * def.lateral;
    var y = deckHeightAt(shipControls, x, z);
    if (y == null) y = fallbackY;
    return { x: x, y: y, z: z, yaw: Math.atan2(tx, tz) };
  }

  function localRouteProgress(ship, sectorState) {
    var arr = routeData();
    var laps = sectorState && sectorState.lapsCompleted ? sectorState.lapsCompleted : 0;
    if (!arr || arr.length < 2 || !ship) return laps;
    var n = arr.length - 1;
    var sx = ship.dummy.position.x, sz = ship.dummy.position.z;
    var best = Infinity, bestI = 0;
    for (var i = 0; i < n; i++) {
      var dx = arr[i][0] - sx, dz = arr[i][1] - sz;
      var d = dx * dx + dz * dz;
      if (d < best) { best = d; bestI = i; }
    }
    return laps + bestI / n;
  }

  function updateGhosts(g, ship, sectorState, phase, maxLaps) {
    if (!ghostsEnabled || !ghosts.length) return null;
    var elapsedSec = 0;
    if (g && g.step >= 4) {
      elapsedSec = Math.max(0, (g.timer && g.timer.time ? g.timer.time.elapsed : 0) / 1000);
      if (phase === 'finishing' && g.finishTime) elapsedSec = Math.min(elapsedSec, Math.max(0, g.finishTime) / 1000);
    }
    var fallbackY = ship && ship.dummy ? ship.dummy.position.y : 40;
    var list = [];
    for (var i = 0; i < ghosts.length; i++) {
      var gh = ghosts[i];
      // v10 items: missile / mine hits add lostSeconds, slowing the pace ghost rather than freezing it.
      var effectiveElapsed = Math.max(0, elapsedSec - (gh.lostSeconds || 0));
      var raw = gh.start + effectiveElapsed / gh.lapSeconds;
      var capped = Math.min(raw, maxLaps || ghostLapsTotal);
      gh.progress = capped;
      var done = raw >= (maxLaps || ghostLapsTotal);
      gh.lap = Math.min(maxLaps || ghostLapsTotal, Math.floor(capped) + 1);
      gh.status = done ? 'finished' : 'racing';
      gh.speedKph = done ? 0 : Math.min(600, Math.round(600 * GHOST_REFERENCE_LAP_SECONDS / gh.lapSeconds));
      var p = sampleGhost(gh, capped, ship, fallbackY);
      gh.x = p.x; gh.z = p.z; gh.y = p.y; gh.yaw = p.yaw;
      list.push({
        id: gh.id, name: gh.name, color: gh.color, shipId: gh.shipId,
        x: gh.x, y: gh.y, z: gh.z, yaw: gh.yaw, status: gh.status,
        lap: gh.lap, progress: gh.progress, speedKph: gh.speedKph
      });
    }
    return list;
  }

  function standingsPayload(ghostList, ship, g, sectorState, phase) {
    var localProgress = localRouteProgress(ship, sectorState);
    var localLap = Math.min(g.maxLaps || 3, (sectorState ? sectorState.lapsCompleted : 0) + 1);
    var localSpeed = Math.round(ship.getRealSpeed(100) || 0);
    var rows = [{
      id: 'player', local: true, name: '你', color: '#eafcff', shipId: normalizeShipId(window.HEXRUSH_SHIP_ID),
      lap: localLap, progress: localProgress, speedKph: localSpeed,
      status: phase === 'finishing' ? 'finished' : 'racing', gapMeters: 0
    }];
    if (ghostList && ghostList.length) {
      var LAP_METERS = 32107;
      for (var i = 0; i < ghostList.length; i++) {
        var gv = ghostList[i];
        rows.push({
          id: gv.id, local: false, name: gv.name, color: gv.css, shipId: gv.shipId,
          lap: gv.lap, progress: gv.progress, speedKph: gv.speedKph,
          status: gv.status,
          gapMeters: Math.round((gv.progress - localProgress) * LAP_METERS)
        });
      }
    }
    rows.sort(function (a, b) { return b.progress - a.progress; });
    for (var r = 0; r < rows.length; r++) rows[r].rank = r + 1;
    return rows;
  }

  // ---- v10 items: engine-side state shared by single-player and arena ----
  function itemsModule() {
    try { return (typeof bkcore !== 'undefined' && bkcore.hexgl && bkcore.hexgl.hexrushItems) || null; } catch (e) { return null; }
  }
  function itemsState() {
    try { return (engine && engine.components && engine.components.arena && engine.components.arena.items) || null; } catch (e) { return null; }
  }
  function penalizeGhost(id, seconds) {
    var loss = Math.max(0, Number(seconds) || 0);
    if (!loss) return;
    for (var i = 0; i < ghosts.length; i++) {
      if (ghosts[i].id === id) {
        ghosts[i].lostSeconds = (ghosts[i].lostSeconds || 0) + loss;
        ghosts[i].status = 'racing';
        return;
      }
    }
  }

  function sendTelemetry() {
    if (!ready || !engine) return;
    var g = engine.gameplay;
    var ship = engine.components.shipControls;
    var payload = { phase: 'idle' };
    if (g && ship) {
      var phase = 'countdown';
      if (!engine.active) phase = g.step === 100 ? 'finishing' : 'ready';
      else if (engine.paused) phase = 'paused';
      else if (g.step >= 100) phase = 'finishing';
      else if (g.step >= 4) phase = 'racing';
      var lapTimes = (g.lapTimes || []).map(function (v) { return Math.round(v); });
      var sectorTracker = g._hrSectors || null;
      var sectorState = sectorTracker ? sectorTracker.current() : { nextCheckpoint: 0, lapsCompleted: 0 };
      var ghostList = updateGhosts(g, ship, sectorState, phase, g.maxLaps);
      var itemMod = itemsModule();
      var itemState = itemsState();
      if (!ghostsEnabled && itemMod && itemState) {
        try { itemMod.syncRivals(itemState, []); } catch (e) { /* ignore */ }
      }
      if (ghostsEnabled && ghostList && engine.components.arena && bkcore.hexgl.hexrushRivals) {
        try {
          bkcore.hexgl.hexrushRivals.sync(engine.components.arena.rivals, ghostList);
          if (itemMod && itemState) itemMod.syncRivals(itemState, ghostList);
        } catch (e) { /* ghosts are optional */ }
      }
      payload = {
        phase: phase,
        trackId: trackId,
        step: g.step,
        lap: g.lap,
        maxLaps: g.maxLaps,
        checkpoint: sectorState.nextCheckpoint,
        checkpointsTotal: (typeof HEXRUSH_CIRCUIT_V7 !== 'undefined' && HEXRUSH_CIRCUIT_V7) ? HEXRUSH_CIRCUIT_V7.checkpoints.length : 0,
        // Hide the countdown portion: race timing starts at GO.
        timeMs: g.step >= 4 ? Math.max(0, Math.round(g.timer.time.elapsed)) : 0,
        lapTimesMs: lapTimes,
        bestLapMs: lapTimes.length ? Math.min.apply(null, lapTimes) : 0,
        speed: ship.getRealSpeed(100),
        speedRatio: ship.getRealSpeedRatio(),
        shield: ship.getShield(100),
        shieldRatio: ship.getShieldRatio(),
        boostRatio: ship.getBoostRatio(),
        topSpeedKph: Math.round((ship.stats ? ship.stats.topSpeed : 0) * 100),
        boostCount: ship.stats ? ship.stats.boostCount : 0,
        collisions: ship.stats ? ship.stats.collisions : 0,
        drifting: typeof ship.isDrifting === 'function' ? ship.isDrifting() : false,
        driftCharge: typeof ship.getDriftChargeRatio === 'function' ? ship.getDriftChargeRatio() : 0,
        driftBoosts: ship.stats && ship.stats.driftBoosts ? ship.stats.driftBoosts : 0,
        x: ship.dummy.position.x,
        y: ship.dummy.position.y,
        z: ship.dummy.position.z,
        yaw: ship.rotation.y || 0,
        roll: ship.roll || 0,
        jumping: !!(ship.jumpSystem && ship.jumpSystem.active),
        // v7.4 single-player live map: ghost rivals + ranked standings.
        rivals: ghostList || [],
        standings: standingsPayload(ghostList, ship, g, sectorState, phase),
        // v10: inventory / shield / slow timers / one-shot notice for the host HUD.
        item: (itemMod && itemState) ? itemMod.getHud(itemState) : null
      };
    }
    post('telemetry', payload);
  }

  function onFinish(gameplay) {
    ended = true;
    var ship = engine.components.shipControls;
    var laps = (gameplay.lapTimes || []).slice().map(function (v) { return Math.max(0, Math.round(v)); });
    var stats = ship.stats || { topSpeed: 0, boostCount: 0, collisions: 0, driftBoosts: 0 };
    var finished = gameplay.result === gameplay.results.FINISH;
    post('finish', {
      finished: finished,
      result: finished ? 'FINISH' : 'DESTROYED',
      totalMs: finished ? Math.max(0, Math.round(gameplay.finishTime || 0)) : 0,
      lapTimesMs: laps,
      bestLapMs: laps.length ? Math.min.apply(null, laps) : 0,
      topSpeedKph: Math.max(0, Math.round(stats.topSpeed * 100)),
      boostCount: Math.max(0, Math.round(stats.boostCount || 0)),
      collisions: Math.max(0, Math.round(stats.collisions || 0)),
      driftBoosts: Math.max(0, Math.round(stats.driftBoosts || 0)),
      shield: Math.round(ship.getShield(100))
    });
    sendTelemetry();
  }

  function boot(message) {
    if (engine || booting) return;
    booting = true;
    if (message && message.trackId && String(message.trackId) !== trackId) {
      booting = false;
      post('error', { message: '赛道与已加载的赛道包不一致：' + message.trackId + ' != ' + trackId });
      return;
    }
    // A hull chosen before boot is applied when Cityscape builds the scene;
    // later starts can switch hulls again without reloading the iframe.
    window.HEXRUSH_SHIP_ID = normalizeShipId(message.shipId || window.HEXRUSH_SHIP_ID);
    if (typeof THREE === 'undefined' || typeof bkcore === 'undefined' || !bkcore.hexgl) {
      post('error', { message: 'HexGL 运行库没有加载完整' });
      return;
    }
      var quality = [0, 1, 2, 3].indexOf(Number(message.quality)) >= 0 ? Number(message.quality) : 2;
      // The party client preloads this iframe while the lobby is visible. A
      // display:none iframe reports innerWidth/innerHeight as 0, which would
      // create a 0×0 WebGL drawing buffer; the host therefore supplies a
      // guaranteed-landscape viewport size for the preload.
      var hostWidth = Math.max(1, Math.round(num(message.width, window.innerWidth || 1280)));
      var hostHeight = Math.max(1, Math.round(num(message.height, window.innerHeight || 720)));
      try {
        engine = new bkcore.hexgl.HexGL({
          document: document,
          width: hostWidth,
          height: hostHeight,
        container: document.getElementById('hex-main'),
        overlay: document.getElementById('hex-overlay'),
        quality: quality,
        difficulty: 0,
        hud: message.hud !== false,
        controlType: 99, // host supplies all controls; original HexGL key/touch paths stay available upstream
        godmode: false,
        track: 'Cityscape',
        mode: 'timeattack'
      });
      engine.onRaceFinish = onFinish;
      window.hexGL = engine;
      engine.load({
        onProgress: function (progress) {
          var percent = progress.total > 0 ? Math.min(100, Math.round(progress.loaded / progress.total * 100)) : 0;
          post('loading', { percent: percent, loaded: progress.loaded, total: progress.total });
        },
        onError: function (name) {
          booting = false;
          post('error', { message: 'HexGL 资源加载失败：' + name });
        },
        onLoad: function () {
          try {
            engine.init();
            if (engine.hud) engine.hud.disableTelemetryText = true;
            engine.components.shipControls.externalInput = zeroInput;
            if (engine.gameplay) {
              engine.gameplay.onHexRushSector = function (evt) {
                post('sector', evt);
              };
            }
            ready = true;
            booting = false;
            post('ready', { quality: quality, track: 'Cityscape', trackId: trackId, name: trackName, shipId: normalizeShipId(window.HEXRUSH_SHIP_ID) });
            telemetryTimer = setInterval(sendTelemetry, 50);
          } catch (e) {
            post('error', { message: 'HexGL 初始化失败：' + (e && e.message ? e.message : e) });
          }
        }
      });
    } catch (e) {
      booting = false;
      engine = null;
      post('error', { message: 'WebGL 初始化失败：' + (e && e.message ? e.message : e) });
    }
  }

  function startRace(cfg) {
    if (!ready || starting) return;
    starting = true;
    try {
      cfg = cfg || {};
      var laps = Math.max(1, Math.min(20, Math.round(num(cfg.laps, 3))));
      var difficulty = num(cfg.difficulty, 0) === 1 ? 1 : 0;
      // v7.4: single-player holographic pace ghosts (visual only, no physics authority).
      var ghostsOn = cfg.ghosts === true;
      resetGhosts(ghostsOn, laps);
      var itemMod = itemsModule();
      var itemState = itemsState();
      if (itemMod && itemState) {
        itemMod.reset(itemState, {
          online: !!cfg.sync,
          seed: trackId + ':v10:' + Date.now(),
          onGhostHit: penalizeGhost
        });
      }
      // Swap only the visual hull; ShipControls physics stay identical for all five ships.
      var shipId = applyLocalShip(cfg.shipId || window.HEXRUSH_SHIP_ID);
      var ship = engine.components.shipControls;
      ship.externalInput = zeroInput;
      engine.difficulty = difficulty;
      engine.raceConfig = { maxLaps: laps, shipId: shipId };
      engine.paused = false;
      engine._pausedAt = 0;
      engine.tweakShipControls();
      audioPause(false);
      ended = false;
      // v7 online starting grid: two columns, staggered rows. Each phone uses
      // its server-assigned slot so rivals line up beside/behind one another
      // instead of rendering all ships on exactly the same point.
      var originalSpawn = engine.track.spawn;
      var v7 = (typeof HEXRUSH_CIRCUIT_V7 !== 'undefined') ? HEXRUSH_CIRCUIT_V7 : null;
      var gridSlot = Number(cfg.gridSlot);
      if (Number.isInteger(gridSlot) && gridSlot >= 0 && gridSlot < 8 && v7 && v7.start) {
        var row = Math.floor(gridSlot / 2), col = gridSlot % 2;
        var lateral = col === 0 ? -18 : 18;
        var back = row * 23;
        engine.track.spawn = {
          x: originalSpawn.x - v7.start.tx * back + v7.start.rx * lateral,
          y: originalSpawn.y,
          z: originalSpawn.z - v7.start.tz * back + v7.start.rz * lateral
        };
      }
      try {
        if (!engine.gameplay) {
          engine.active = true;
          engine.start();
        } else {
          engine.gameplay.maxLaps = laps;
          engine.reset();
        }
        // Online party races use a shared server GO timestamp rather than the
        // engine's local 7-second countdown. Legacy single-player omits sync.
        if (cfg.sync && Number.isFinite(Number(cfg.goAt))) {
          var clockOffset = num(cfg.clockOffsetMs, 0);
          engine.gameplay.startSynced(Number(cfg.goAt), function () {
            return Date.now() + clockOffset;
          });
        }
      } finally {
        engine.track.spawn = originalSpawn;
      }
      engine.gameplay.onHexRushSector = function (evt) { post('sector', evt); };
      post('started', { laps: laps, difficulty: difficulty, shipId: shipId, sync: !!cfg.sync, goAt: cfg.goAt || null, ghosts: ghostsOn, trackId: trackId });
      if (itemMod && itemState) itemMod.syncRivals(itemState, ghostsOn ? updateGhosts(engine.gameplay, ship, engine.gameplay._hrSectors ? engine.gameplay._hrSectors.current() : null, 'countdown', laps) || [] : []);
    } catch (e) {
      post('error', { message: '无法开始比赛：' + (e && e.message ? e.message : e) });
    } finally {
      starting = false;
      sendTelemetry();
    }
  }

  function abortRace() {
    if (!engine) return;
    if (engine.components && engine.components.shipControls) {
      engine.components.shipControls.externalInput = zeroInput;
    }
    if (typeof engine.stopRenderLoop === 'function') {
      engine.stopRenderLoop();
    } else {
      engine.active = false;
      engine.paused = true;
      engine._pausedAt = 0;
    }
    audioPause(true);
    ended = true;
    resetGhosts(false, 0);
    var abortItemsMod = itemsModule();
    var abortItems = itemsState();
    if (abortItemsMod && abortItems) {
      try {
        abortItemsMod.reset(abortItems, { online: false });
        abortItems.active = false;
        // 清空残留的护盾/减速计时，下一局由 startRace 完整重置。
        if (engine.components && engine.components.shipControls) {
          engine.components.shipControls.itemSlowFrames = 0;
          engine.components.shipControls.itemShieldFrames = 0;
        }
      } catch (e) { /* optional */ }
    }
    if (engine.components && engine.components.arena && bkcore.hexgl.hexrushRivals) {
      bkcore.hexgl.hexrushRivals.sync(engine.components.arena.rivals, []);
    }
    sendTelemetry();
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parentWindow) return;
    var msg = event.data;
    if (!msg || msg.source !== 'hexrush-host' || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'boot':
        boot(msg);
        break;
      case 'input': {
        if (!engine || !engine.components || !engine.components.shipControls) break;
        var steer = clamp(num(msg.steer, 0), -1, 1);
        var throttle = clamp(num(msg.throttle, 0), 0, 1);
        var brake = clamp(num(msg.brake, 0), 0, 1);
        var airbrake = clamp(num(msg.airbrake, 0), -1, 1);
        var drift = clamp(num(msg.drift, 0), 0, 1);
        // Only the values are copied, never an object supplied by the host.
        engine.components.shipControls.externalInput = {
          steer: steer, throttle: throttle, brake: brake, airbrake: airbrake, drift: drift
        };
        break;
      }
      case 'start':
        startRace(msg.config);
        break;
      case 'pause':
        if (engine && engine.gameplay && engine.active) {
          engine.paused = !!msg.paused;
          if (!engine.paused && engine.components.shipControls) {
            engine.components.shipControls.externalInput = zeroInput;
          }
          audioPause(engine.paused);
        }
        break;
      case 'abort':
        abortRace();
        break;
      case 'rivals': {
        if (engine && engine.components && engine.components.arena &&
            bkcore.hexgl.hexrushRivals) {
          var rivalsIn = Array.isArray(msg.rivals) ? msg.rivals : [];
          bkcore.hexgl.hexrushRivals.sync(engine.components.arena.rivals, rivalsIn);
          var rItemMod = itemsModule();
          var rItems = itemsState();
          if (rItemMod && rItems) {
            rItemMod.syncRivals(rItems, rivalsIn, {
              rank: msg.localRank != null ? msg.localRank : (msg.rank != null ? msg.rank : undefined),
              total: msg.racerCount != null ? msg.racerCount : (msg.total != null ? msg.total : undefined)
            });
          }
        }
        break;
      }
      case 'use-item': {
        var useMod = itemsModule();
        var useItems = itemsState();
        if (useMod && useItems) {
          var itemUse = useMod.use(useItems);
          if (itemUse && itemUse.network) post('item-action', itemUse);
        }
        break;
      }
      case 'item-event': {
        var eventMod = itemsModule();
        var eventItems = itemsState();
        if (eventMod && eventItems) eventMod.applyEvent(eventItems, msg.event || {});
        break;
      }
      default:
        break;
    }
  });

  // Read-only-ish debug handle for browser automation; all commands above still run through postMessage.
  window.__hexRushFrame = {
    snapshot: function () {
      var g = engine && engine.gameplay;
      var ship = engine && engine.components && engine.components.shipControls;
      return {
        ready: ready,
        ended: ended,
        trackId: trackId,
        trackName: trackName,
        shipId: normalizeShipId(window.HEXRUSH_SHIP_ID),
        phase: !engine ? 'booting' : (!g ? 'ready' : (engine.paused ? 'paused' : (g.step < 4 ? 'countdown' : (g.step >= 100 ? 'finishing' : 'racing')))),
        lap: g ? g.lap : 0,
        maxLaps: g ? g.maxLaps : 0,
        timeMs: g && g.step >= 4 ? g.timer.time.elapsed : 0,
        lapTimesMs: g ? g.lapTimes.slice() : [],
        speed: ship ? ship.getRealSpeed(100) : 0,
        shield: ship ? ship.getShield(100) : 100,
        checkpoint: g && g._hrSectors ? g._hrSectors.current().nextCheckpoint : 0,
        checkpointsTotal: (typeof HEXRUSH_CIRCUIT_V7 !== 'undefined' && HEXRUSH_CIRCUIT_V7) ? HEXRUSH_CIRCUIT_V7.checkpoints.length : 0,
        lapsCompleted: g && g._hrSectors ? g._hrSectors.current().lapsCompleted : 0,
        stats: ship && ship.stats ? { topSpeed: ship.stats.topSpeed, boostCount: ship.stats.boostCount, collisions: ship.stats.collisions, driftBoosts: ship.stats.driftBoosts || 0, jumps: ship.stats.jumps || 0 } : null,
        drifting: ship && typeof ship.isDrifting === 'function' ? ship.isDrifting() : false,
        driftCharge: ship && typeof ship.getDriftChargeRatio === 'function' ? ship.getDriftChargeRatio() : 0,
        jumping: !!(ship && ship.jumpSystem && ship.jumpSystem.active),
        ship: ship ? { x: ship.dummy.position.x, y: ship.dummy.position.y, z: ship.dummy.position.z, speed: ship.speed, boost: ship.boost, angular: ship.angular, roll: ship.roll, drift: ship.drift, driftCharge: ship.driftCharge, yaw: ship.rotation.y || 0 } : null,
        rivals: engine && engine.components && engine.components.arena && engine.components.arena.rivals && bkcore.hexgl.hexrushRivals ? bkcore.hexgl.hexrushRivals.count(engine.components.arena.rivals) : 0,
        ghosts: ghostsEnabled ? ghosts.length : 0,
        aiPace: ghosts.map(function (gh) { return { id: gh.id, lapSeconds: gh.lapSeconds, lostSeconds: gh.lostSeconds || 0, progress: gh.progress }; }),
        items: itemsModule() && itemsState() ? itemsModule().getDebug(itemsState()) : null,
        arena: engine && engine.components && engine.components.arena ? {
          dividers: engine.components.arena.roadworks ? engine.components.arena.roadworks.dividers.length : 0,
          checkpoints: engine.components.arena.sectors ? engine.components.arena.sectors.sectors.length : 0,
          finishSign: !!(engine.components.arena.sectors && engine.components.arena.sectors.finish),
          crown: !!(engine.components.arena.arch && engine.components.arena.arch.crown)
        } : null
      };
    }
  };

  window.addEventListener('error', function (event) {
    if (!ready) post('error', { message: 'HexGL 脚本错误：' + (event.message || 'unknown') });
  });
})();

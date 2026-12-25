/*
 * HexRush v8 · FIVE FUTURE CIRCUITS — runtime track pack.
 *
 * Loaded after the legacy aurora data scripts and BEFORE jumps/runway/
 * roadworks/sectors/arena. It selects one of five offline-baked packs
 * (window.HEXRUSH_TRACK_PACKS["aurora"|"magma"|"neon"|"cryo"|"solar"]) from
 * the `?track=` query, converts it into the legacy runtime data globals, and
 * renders the pack-specific road, sky backdrop, direction arrows and energy
 * jump barriers on top of the vendored HexGL renderer.
 *
 * Collision / height physics maps are baked by tools/build-tracks.py; this
 * module never changes physics at runtime for prebaked tracks.
 */
(function (root) {
  'use strict';
  var bk = root.bkcore = root.bkcore || {};
  var hexgl = bk.hexgl = bk.hexgl || {};
  var ns = hexgl.hexrushTrackPack = {};
  var PACKS = root.HEXRUSH_TRACK_PACKS || {};
  var ORDER = ['aurora', 'magma', 'neon', 'cryo', 'solar'];
  var TAU = Math.PI * 2;
  var RING_WIDTH = 9.0;

  function queryTrackId() {
    var search = '';
    try { search = String((root.location && root.location.search) || ''); } catch (e) { search = ''; }
    var m = /[?&]track=([a-z0-9_-]+)/i.exec(search);
    if (m && PACKS[m[1].toLowerCase()]) return m[1].toLowerCase();
    if (PACKS.aurora) return 'aurora';
    for (var i = 0; i < ORDER.length; i++) if (PACKS[ORDER[i]]) return ORDER[i];
    for (var k in PACKS) if (Object.prototype.hasOwnProperty.call(PACKS, k)) return k;
    return '';
  }

  var trackId = queryTrackId();
  var pack = PACKS[trackId] || null;
  ns.id = trackId;
  ns.pack = pack;
  ns.available = function () { return !!pack; };
  if (!pack) return;

  var theme = pack.theme;
  ns.theme = theme;
  root.HEXRUSH_TRACK_ID = trackId;
  root.HEXRUSH_ACTIVE_TRACK = pack;
  // v9 circuit 01: the original v7 AURORA VERTIGO runs the untouched legacy
  // engine pipeline (original collision-aurora.png + height-wide.png, runtime
  // MAGLEAP ramps, lane dividers, deep-space dressing). Do NOT publish pack
  // overrides or legacy data adapters for it: aurora-vertigo.js / aurora-v7.js /
  // aurora-jumps.js stay in charge, exactly like the v7.6 build.
  ns.legacyRuntime = (pack.legacy && pack.legacy.runtime === 'legacy-v7-pipeline') ? 'legacy-v7-pipeline' : null;
  if (ns.legacyRuntime) {
    ns.legacy = true;
    return;
  }
  // Cityscape.load() reads these instead of the legacy Aurora maps.
  root.HEXRUSH_PHYSICS_URLS = { collision: pack.collisionUrl, height: pack.heightUrl };

  /* ------------------------------------------------------------------ *
   * Legacy runtime data adapters
   * ------------------------------------------------------------------ */

  var ROUTE3 = null; // pack.route with deck elevation appended: [x, z, y, halfWidth]
  function buildCircuitData(p) {
    var route = [], ry = p.routeY || [];
    for (var i = 0; i < p.route.length; i++) route.push([p.route[i][0], p.route[i][1], Number(ry[i]) || 0, p.halfWidth]);
    ROUTE3 = route;
    var features = [];
    for (i = 0; i < p.terrain.features.length; i++) {
      var f = p.terrain.features[i];
      features.push({ id: 'terrain-' + i, name: 'RIDGE ' + (i + 1), nameZh: '地形隆起', kind: 'ridge',
        x: f.x, z: f.z, amount: f.amount, rx: f.rx, rz: f.rz, color: theme.primary });
    }
    return {
      version: 8, name: p.name, subtitle: p.subtitle, source: 'track-packs',
      lapLength: p.lapLength, quality: 'pack', route: route, features: features,
      shortcuts: [], gates: [{ s: p.start.station, r: 96, color: theme.primary }]
    };
  }

  function buildV7Data(p) {
    return {
      version: 8, name: p.name, trackId: p.id, stationCount: p.checkpoints.length,
      start: p.start, finish: p.finish, checkpoints: p.checkpoints,
      // v8 bulwark walls are rendered by this module (pack.barriers), while the
      // original-pattern circuits publish their v7 lane dividers here so
      // hexrush-roadworks.js draws the very same capsule islands as v7 aurora.
      barriers: (p.dividers || []).slice(), grid: p.grid
    };
  }

  function buildJumpData(p) {
    var cfg = p.jumps.config;
    return {
      version: 8, name: 'MAGLEAP', subtitle: p.name, trackId: p.id, prebaked: true,
      note: 'Pre-baked kicker ramps + energy bulwarks; no runtime repaint.',
      ramp: {
        length: 64, halfWidth: p.jumps && p.jumps.pattern === 'legacy' ? 15 : 17, rise: 12,
        landingInset: 28, lipScan: 55,
        minLaunchSpeed: cfg.minLaunchSpeed, cruiseSpeed: cfg.cruiseSpeed,
        minFlightFrames: cfg.minFlightFrames, maxFlightFrames: cfg.maxFlightFrames
      },
      jumps: p.jumps.ramps, ramps: p.jumps.ramps
    };
  }

  root.HEXRUSH_CIRCUIT = buildCircuitData(pack);
  root.HEXRUSH_CIRCUIT_V7 = buildV7Data(pack);
  root.HEXRUSH_JUMPS = buildJumpData(pack);

  /* ------------------------------------------------------------------ *
   * Colour + small helpers
   * ------------------------------------------------------------------ */

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function hex(n) { return '#' + ('000000' + (Number(n) >>> 0).toString(16)).slice(-6); }
  function rgb(n) { return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; }
  function shade(n, f) {
    var c = rgb(n);
    return 'rgb(' + clamp(Math.round(c.r * f), 0, 255) + ',' + clamp(Math.round(c.g * f), 0, 255) + ',' + clamp(Math.round(c.b * f), 0, 255) + ')';
  }
  function rgba(n, a) { var c = rgb(n); return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')'; }
  function mix(a, b, t) { var x = rgb(a), y = rgb(b); return ((Math.round(lerp(x.r, y.r, t)) << 16) | (Math.round(lerp(x.g, y.g, t)) << 8) | Math.round(lerp(x.b, y.b, t))) >>> 0; }
  function seeded(seed) { var s = seed >>> 0; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

  ns.terrainHeight = function (x, z) {
    var t = pack.terrain, y = t.base;
    for (var i = 0; i < t.features.length; i++) {
      var f = t.features[i];
      var dx = (x - f.x) / f.rx, dz = (z - f.z) / f.rz;
      y += f.amount * Math.exp(-(dx * dx + dz * dz));
    }
    var h = Math.max(60, Math.round((y + 1) * 10)) / 10 - 1;
    // v8.2: carve a canyon/embankment under the elevated viaduct so the ground
    // never pokes through low deck sections and tall sections float on piers.
    var route = pack.route, ry = pack.routeY;
    if (route && ry) {
      var limit = pack.halfWidth + 205, lim2 = limit * limit;
      for (var k = 0; k < route.length - 1; k += 2) {
        var rx = x - route[k][0], rz = z - route[k][1], d2 = rx * rx + rz * rz;
        if (d2 < lim2) {
          var carve = ry[k] - 22 - 0.85 * Math.sqrt(d2);
          if (carve < h) h = carve;
        }
      }
    }
    return h < 5 ? 5 : h;
  };

  function decodeHeight(data, i) { return data[i] + data[i + 1] * 255 + data[i + 2] * 65025; }
  function deckAt(heightData, maps, x, z) {
    if (!heightData || !maps) return ns.terrainHeight(x, z);
    var px = Math.round(maps.width / 2 + x * maps.ratio);
    var py = Math.round(maps.height / 2 + z * maps.ratio);
    if (px < 0 || py < 0 || px >= maps.width || py >= maps.height) return ns.terrainHeight(x, z);
    var v = decodeHeight(heightData, (py * maps.width + px) * 4);
    return v < 16777 ? v / 10 - 1 : ns.terrainHeight(x, z);
  }

  function canvasTexture(c, wrapS, wrapT) {
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.wrapS = wrapS;
    tex.wrapT = wrapT;
    tex.minFilter = THREE.LinearMipMapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 16;
    return tex;
  }

  /* ------------------------------------------------------------------ *
   * Procedural road + shoulder textures
   * ------------------------------------------------------------------ */

  function roadTexture(p, th) {
    // Authored in a 512x1024 logical space and rasterised at 2x so the deck
    // stays crisp on large/hi-dpi windows where the road fills much of the view.
    var W = 512, H = 1024, SS = 2;
    var c = document.createElement('canvas'); c.width = W * SS; c.height = H * SS;
    var g = c.getContext('2d');
    g.scale(SS, SS);
    var base = g.createLinearGradient(0, 0, W, 0);
    base.addColorStop(0, hex(th.roadA));
    base.addColorStop(0.22, shade(th.roadB, 0.88));
    base.addColorStop(0.5, hex(th.roadB));
    base.addColorStop(0.78, shade(th.roadB, 0.88));
    base.addColorStop(1, hex(th.roadA));
    g.fillStyle = base; g.fillRect(0, 0, W, H);
    var rnd = seeded(p.order * 7919 + 13);
    var i, x, y, wrap;
    var edge = rgb(th.edge), line = rgb(th.roadLine), prim = rgb(th.primary), sec = rgb(th.secondary);

    // Per-track deck pattern, tiled vertically with wrap copies for seamless V.
    g.save();
    if (th.pattern === 'hex') {
      g.strokeStyle = rgba(th.roadLine, 0.11); g.lineWidth = 1.4;
      var r = 34, dx = r * Math.sqrt(3), dy = r * 1.5;
      for (var row = -1; row < H / dy + 2; row++) {
        for (var col = -1; col < W / dx + 2; col++) {
          var cx = col * dx + (row % 2 ? dx / 2 : 0), cy = row * dy;
          g.beginPath();
          for (i = 0; i < 6; i++) {
            var a = Math.PI / 6 + i * Math.PI / 3;
            var px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
            if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
          }
          g.closePath(); g.stroke();
        }
      }
    } else if (th.pattern === 'lava') {
      for (i = 0; i < 26; i++) {
        var sx = 28 + rnd() * (W - 56), sy = rnd() * H, len = 50 + rnd() * 170;
        g.strokeStyle = i % 4 === 0 ? rgba(th.warn, 0.42) : rgba(th.secondary, 0.30);
        g.shadowColor = hex(th.accent); g.shadowBlur = 10; g.lineWidth = 1 + rnd() * 2.6;
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath(); g.moveTo(sx, sy + wrap);
          var lx = sx, ly = sy + wrap;
          for (var seg = 0; seg < 5; seg++) {
            lx = clamp(lx + (rnd() - 0.5) * 46, 6, W - 6); ly += len / 5;
            g.lineTo(lx, ly);
          }
          g.stroke();
        }
      }
      g.shadowBlur = 0;
      for (i = 0; i < 16; i++) {
        var bx = rnd() * W, by = rnd() * H;
        g.fillStyle = rgba(th.roadA, 0.35);
        for (wrap = -H; wrap <= H; wrap += H) { g.beginPath(); g.ellipse(bx, by + wrap, 22 + rnd() * 34, 12 + rnd() * 24, rnd() * 3, 0, TAU); g.fill(); }
      }
    } else if (th.pattern === 'circuit') {
      g.strokeStyle = rgba(th.primary, 0.16); g.lineWidth = 1.5;
      g.fillStyle = rgba(th.accent, 0.28);
      for (i = 0; i < 22; i++) {
        var tx = 40 + Math.floor(rnd() * 8) * 54, ty = Math.floor(rnd() * 16) * 64;
        var pts = [[tx, ty]];
        var dir = rnd() < 0.5 ? 1 : 0;
        for (var step = 0; step < 3; step++) {
          if ((step + dir) % 2 === 0) pts.push([clamp(pts[pts.length - 1][0] + (rnd() < 0.5 ? -1 : 1) * 54, 24, W - 24), pts[pts.length - 1][1]]);
          else pts.push([pts[pts.length - 1][0], pts[pts.length - 1][1] + 64]);
        }
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath(); g.moveTo(pts[0][0], pts[0][1] + wrap);
          for (step = 1; step < pts.length; step++) g.lineTo(pts[step][0], pts[step][1] + wrap);
          g.stroke();
          g.beginPath(); g.arc(pts[pts.length - 1][0], pts[pts.length - 1][1] + wrap, 4, 0, TAU); g.fill();
        }
      }
    } else if (th.pattern === 'crystal') {
      for (i = 0; i < 30; i++) {
        var fx = rnd() * W, fy = rnd() * H, fw = 40 + rnd() * 90, fh = 40 + rnd() * 110;
        var poly = [[fx, fy], [fx + fw, fy + fh * 0.2], [fx + fw * 0.6, fy + fh], [fx - fw * 0.2, fy + fh * 0.72]];
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath();
          g.moveTo(poly[0][0], poly[0][1] + wrap);
          for (var q = 1; q < poly.length; q++) g.lineTo(poly[q][0], poly[q][1] + wrap);
          g.closePath();
          g.fillStyle = rgba(i % 2 ? th.accent : th.primary, 0.035 + rnd() * 0.045); g.fill();
          g.strokeStyle = rgba(th.edge, 0.13); g.lineWidth = 1.2; g.stroke();
        }
      }
    } else if (th.pattern === 'solar') {
      g.strokeStyle = rgba(th.secondary, 0.20); g.lineWidth = 1.4;
      for (i = -W; i < H + W; i += 56) {
        g.beginPath(); g.moveTo(0, i); g.lineTo(W, i + W * 0.65); g.stroke();
        g.beginPath(); g.moveTo(0, i + W * 0.325); g.lineTo(W, i - W * 0.325); g.stroke();
      }
      g.strokeStyle = rgba(th.edge, 0.16); g.lineWidth = 2.2;
      for (i = 0; i < 4; i++) {
        g.beginPath(); g.arc(W / 2, H * 0.25 + i * H * 0.25, 120 + i * 28, 0.2, Math.PI - 0.2); g.stroke();
      }
    } else if (th.pattern === 'basalt') {
      // v9 CINDER CALDERA: cooled lava crust — jagged glowing fissures between charred plates.
      for (i = 0; i < 30; i++) {
        var bsx = rnd() * W, bsy = rnd() * H, bsegs = 4 + Math.floor(rnd() * 3), bhot = i % 3 === 0;
        g.strokeStyle = bhot ? rgba(th.warn, 0.52) : rgba(th.secondary, 0.36);
        g.shadowColor = hex(th.accent); g.shadowBlur = bhot ? 16 : 9;
        g.lineWidth = bhot ? 2.0 + rnd() * 2.2 : 1.0 + rnd() * 1.6;
        g.lineJoin = 'miter';
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath(); g.moveTo(bsx, bsy + wrap);
          var bjx = bsx, bjy = bsy + wrap;
          for (var bg = 0; bg < bsegs; bg++) {
            bjx = clamp(bjx + (rnd() - 0.5) * 96, 4, W - 4);
            bjy += (rnd() - 0.35) * 84;
            g.lineTo(bjx, bjy);
          }
          g.stroke();
        }
      }
      g.shadowBlur = 0;
      // Charred crust plates with ember-lit rims.
      for (i = 0; i < 28; i++) {
        var bpx = rnd() * W, bpy = rnd() * H, bpw = 34 + rnd() * 70, bph = 26 + rnd() * 54, bsk = (rnd() - 0.5) * 30;
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath();
          g.moveTo(bpx - bpw * 0.5, bpy + wrap);
          g.lineTo(bpx + bpw * 0.5, bpy + wrap + bsk * 0.3);
          g.lineTo(bpx + bpw * 0.5 - bsk, bpy + wrap + bph);
          g.lineTo(bpx - bpw * 0.5, bpy + wrap + bph - bsk * 0.2);
          g.closePath();
          g.fillStyle = 'rgba(8,4,3,' + (0.22 + rnd() * 0.24) + ')'; g.fill();
          g.strokeStyle = rgba(th.primary, 0.20); g.lineWidth = 1.2; g.stroke();
        }
      }
      for (i = 0; i < 70; i++) {
        g.fillStyle = rgba(i % 4 === 0 ? th.warn : th.secondary, 0.35 + rnd() * 0.45);
        g.beginPath(); g.arc(rnd() * W, rnd() * H, 0.8 + rnd() * 1.8, 0, TAU); g.fill();
      }
    } else if (th.pattern === 'cyber') {
      // v9 NEON METROPOLIS: rain-slick LED tarmac — lit data panels, scanlines and wet reflections.
      g.strokeStyle = rgba(th.secondary, 0.26); g.lineWidth = 1.4;
      for (i = 1; i < 6; i++) { var cpx = i * W / 6; g.beginPath(); g.moveTo(cpx, 0); g.lineTo(cpx, H); g.stroke(); }
      for (i = 0; i < 16; i++) { var cpy = i * H / 16; g.beginPath(); g.moveTo(0, cpy); g.lineTo(W, cpy); g.stroke(); }
      for (i = 0; i < 44; i++) {
        var ccol = i % 3 === 0 ? th.primary : (i % 3 === 1 ? th.secondary : th.accent);
        var cgx = (1 + Math.floor(rnd() * 5)) * W / 6, cgy = Math.floor(rnd() * 16) * H / 16;
        g.fillStyle = rgba(ccol, 0.18 + rnd() * 0.28);
        g.shadowColor = hex(ccol); g.shadowBlur = 8;
        if (rnd() < 0.6) g.fillRect(cgx - 24 - rnd() * 30, cgy + 10, 14 + rnd() * 42, 4 + rnd() * 6);
        else g.fillRect(cgx + 8, cgy + 8 + rnd() * 30, 5 + rnd() * 5, 20 + rnd() * 40);
      }
      g.shadowBlur = 0;
      // Wet reflections: vertical cyan/magenta light streaks.
      for (i = 0; i < 26; i++) {
        var wrx = rnd() * W, wry = rnd() * H, wrh = 40 + rnd() * 130;
        var wrg = g.createLinearGradient(0, wry, 0, wry + wrh);
        var wrc = i % 2 ? th.primary : th.secondary;
        wrg.addColorStop(0, rgba(wrc, 0)); wrg.addColorStop(0.5, rgba(wrc, 0.22 + rnd() * 0.18)); wrg.addColorStop(1, rgba(wrc, 0));
        g.fillStyle = wrg; g.fillRect(wrx, wry, 2 + rnd() * 5, wrh);
      }
      g.fillStyle = 'rgba(0,0,0,0.10)';
      for (i = 0; i < H; i += 6) g.fillRect(0, i, W, 1);
    } else if (th.pattern === 'moss') {
      // v9 VERDANT MAW: ancient forest flagstones overgrown with moss, roots and glowing spores.
      var mSlabs = 10, mRow, mCol;
      for (mRow = 0; mRow < mSlabs; mRow++) {
        var my0 = mRow * H / mSlabs, mhh = H / mSlabs, mOff = (rnd() - 0.5) * 26;
        for (mCol = -1; mCol < 3; mCol++) {
          var mx0 = mCol * (W / 2.4) + mOff, mww = W / 2.4 - 5 - rnd() * 8;
          g.fillStyle = 'rgba(10,24,14,' + (0.10 + rnd() * 0.22) + ')';
          g.beginPath();
          if (g.roundRect) g.roundRect(mx0 + 3, my0 + 3, mww, mhh - 6, 12 + rnd() * 8); else g.rect(mx0 + 3, my0 + 3, mww, mhh - 6);
          g.fill();
          g.strokeStyle = rgba(mRow % 3 === 0 ? th.secondary : th.primary, 0.16); g.lineWidth = 1.6; g.stroke();
        }
      }
      // Moss cushions creeping in from both edges.
      for (i = 0; i < 34; i++) {
        var mSide = rnd() < 0.5 ? 1 : -1;
        var mmx = mSide > 0 ? rnd() * 90 : W - rnd() * 90, mmy = rnd() * H;
        g.fillStyle = rgba(i % 2 ? th.primary : th.secondary, 0.10 + rnd() * 0.14);
        for (wrap = -H; wrap <= H; wrap += H) { g.beginPath(); g.ellipse(mmx, mmy + wrap, 20 + rnd() * 46, 12 + rnd() * 32, rnd() * 3, 0, TAU); g.fill(); }
      }
      // Glowing root veins.
      for (i = 0; i < 9; i++) {
        var rvx = rnd() * W, rvy = rnd() * H;
        g.strokeStyle = rgba(th.accent, 0.34); g.lineWidth = 2.2 + rnd() * 1.8; g.shadowColor = hex(th.accent); g.shadowBlur = 12;
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath(); g.moveTo(rvx, rvy + wrap);
          var rlx = rvx, rly = rvy + wrap;
          for (var rvs = 0; rvs < 6; rvs++) { rlx = clamp(rlx + (rnd() - 0.5) * 90, 6, W - 6); rly += 26 + rnd() * 34; g.lineTo(rlx, rly); }
          g.stroke();
        }
      }
      g.shadowBlur = 0;
      // Bioluminescent spores.
      for (i = 0; i < 46; i++) {
        g.fillStyle = rgba(i % 3 ? th.accent : th.warn, 0.5 + rnd() * 0.4);
        g.beginPath(); g.arc(rnd() * W, rnd() * H, 1 + rnd() * 2.2, 0, TAU); g.fill();
      }
    } else if (th.pattern === 'sand') {
      // v9 DUNE EMPIRE: wind-rippled desert causeway — dune ripples, blown sand and pebbles.
      for (i = 0; i < 46; i++) {
        var sry = i * H / 46 + rnd() * 6, samp = 4 + rnd() * 9, sph = rnd() * TAU, slw = 1.2 + rnd() * 2.2;
        g.strokeStyle = i % 4 === 0 ? rgba(th.edge, 0.16) : rgba(th.roadLine, 0.13 + rnd() * 0.10);
        g.lineWidth = slw;
        for (wrap = -H; wrap <= H; wrap += H) {
          g.beginPath();
          for (x = 0; x <= W; x += 16) {
            var syy = sry + wrap + Math.sin(x / 58 + sph) * samp + Math.sin(x / 23 + sph * 2) * samp * 0.35;
            if (x === 0) g.moveTo(x, syy); else g.lineTo(x, syy);
          }
          g.stroke();
        }
      }
      // Blown sand drifts along the edges.
      for (i = 0; i < 20; i++) {
        var sdx = rnd() < 0.5 ? rnd() * 84 : W - rnd() * 84, sdy = rnd() * H;
        g.fillStyle = rgba(th.warn, 0.06 + rnd() * 0.08);
        for (wrap = -H; wrap <= H; wrap += H) { g.beginPath(); g.ellipse(sdx, sdy + wrap, 24 + rnd() * 48, 10 + rnd() * 18, (rnd() - 0.5) * 0.8, 0, TAU); g.fill(); }
      }
      // Scattered pebbles and sun-cracked chips.
      for (i = 0; i < 40; i++) {
        g.fillStyle = 'rgba(30,18,8,' + (0.25 + rnd() * 0.3) + ')';
        g.beginPath(); g.ellipse(rnd() * W, rnd() * H, 1.4 + rnd() * 3.0, 1 + rnd() * 2.0, rnd() * 3, 0, TAU); g.fill();
      }
    }
    g.restore();

    // Brushed surface scratches + energy pores.
    for (i = 0; i < 260; i++) {
      var gx = rnd() * W, gy = rnd() * H, glen = 10 + rnd() * 54;
      g.strokeStyle = i % 3 === 0 ? 'rgba(235,248,255,' + (0.025 + rnd() * 0.045) + ')' : 'rgba(0,0,0,' + (0.04 + rnd() * 0.09) + ')';
      g.lineWidth = 0.6 + rnd() * 0.9;
      g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx + (rnd() - 0.5) * 2.4, gy + glen); g.stroke();
    }

    // Recessed lane channels + centre dashes + edge light strips.
    g.fillStyle = 'rgba(0,0,0,0.26)'; g.fillRect(W / 2 - 5, 0, 10, H);
    g.fillStyle = rgba(th.roadLine, 0.20); g.fillRect(W / 2 - 1.2, 0, 2.4, H);
    g.save();
    g.shadowColor = hex(th.roadLine); g.shadowBlur = 14; g.fillStyle = rgba(th.roadLine, 0.86);
    for (y = -40; y < H + 80; y += 128) g.fillRect(W / 2 - 4, y, 8, 72);
    g.restore();
    g.fillStyle = rgba(th.roadLine, 0.82); g.fillRect(26, 0, 4, H); g.fillRect(W - 30, 0, 4, H);
    g.fillStyle = rgba(th.roadLine, 0.24); g.fillRect(34, 0, 12, H); g.fillRect(W - 46, 0, 12, H);
    // Thin quarter-lane guide ticks.
    g.fillStyle = 'rgba(235,250,255,0.20)';
    for (y = 0; y < H; y += 64) { g.fillRect(W * 0.26 - 1.5, y + 18, 3, 26); g.fillRect(W * 0.74 - 1.5, y + 18, 3, 26); }
    // Edge light channels = physical deck edge.
    var el = g.createLinearGradient(0, 0, 22, 0);
    el.addColorStop(0, rgba(th.edge, 0.92)); el.addColorStop(0.45, rgba(th.primary, 0.32)); el.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = el; g.fillRect(0, 0, 22, H);
    var er = g.createLinearGradient(W, 0, W - 22, 0);
    er.addColorStop(0, rgba(th.edge, 0.92)); er.addColorStop(0.45, rgba(th.primary, 0.32)); er.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = er; g.fillRect(W - 22, 0, 22, H);
    // top/bottom vignette to add depth to the deck tile.
    var vg = g.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, 'rgba(255,255,255,0.04)'); vg.addColorStop(0.5, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.08)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);

    return canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  }

  function shoulderTexture(p, th) {
    var W = 128, H = 512, SS = 2;
    var c = document.createElement('canvas'); c.width = W * SS; c.height = H * SS;
    var g = c.getContext('2d');
    g.scale(SS, SS);
    var grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, shade(th.armor, 0.72));
    grad.addColorStop(0.18, shade(th.armor, 1.12));
    grad.addColorStop(0.52, shade(th.armor, 1.42));
    grad.addColorStop(0.84, shade(th.armor, 1.05));
    grad.addColorStop(1, shade(th.armor, 0.62));
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    var rnd = seeded(p.order * 3301 + 7);
    for (var i = 0; i < 170; i++) {
      var x = rnd() * W, y = rnd() * H, len = 18 + rnd() * 90;
      g.strokeStyle = i % 3 === 0 ? rgba(th.edge, 0.05 + rnd() * 0.07) : 'rgba(0,0,0,' + (0.07 + rnd() * 0.12) + ')';
      g.lineWidth = 0.6 + rnd() * 1.1;
      for (var wrap = -H; wrap <= H; wrap += H) { g.beginPath(); g.moveTo(x, y + wrap); g.lineTo(x + (rnd() - 0.5) * 1.5, y + wrap + len); g.stroke(); }
    }
    // Alloy plate seams with a forward chevron.
    g.lineJoin = 'bevel';
    for (var sy = -64; sy < H; sy += 128) {
      g.strokeStyle = rgba(th.edge, 0.22); g.lineWidth = 2;
      g.beginPath(); g.moveTo(10, sy + 84); g.lineTo(64, sy + 24); g.lineTo(118, sy + 84); g.stroke();
      g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(10, sy + 90); g.lineTo(64, sy + 30); g.lineTo(118, sy + 90); g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.32)'; g.fillRect(40, 0, 3, H); g.fillRect(88, 0, 3, H);
    g.fillStyle = rgba(th.primary, 0.72);
    for (var dy = -20; dy < H; dy += 96) g.fillRect(60, dy + 20, 7, 42);
    // Outer kerb + luminous boundary line.
    g.fillStyle = shade(th.armor, 0.58); g.fillRect(106, 0, 22, H);
    g.fillStyle = rgba(th.primary, 0.58); g.fillRect(112, 0, 10, H);
    g.fillStyle = rgba(th.edge, 0.92); g.fillRect(115, 0, 3, H);
    g.fillStyle = rgba(th.edge, 0.55); g.fillRect(2, 0, 2, H);
    return canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
  }

  /* ------------------------------------------------------------------ *
   * Direction arrow textures
   * ------------------------------------------------------------------ */

  function drawChevron(g, cx, tipY, halfW, depth, color, width) {
    // Points UP the canvas (tip above the arms).
    g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.lineCap = 'round';
    g.shadowColor = color; g.shadowBlur = 18;
    g.beginPath(); g.moveTo(cx - halfW, tipY + depth); g.lineTo(cx, tipY); g.lineTo(cx + halfW, tipY + depth); g.stroke();
    g.shadowBlur = 0;
  }

  function arrowTexture(kind, th) {
    var W = 256, H = 384;
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    // r53 PlaneGeometry lies in XZ (normal +Y) and its UVs put canvas TOP at local -Z,
    // so with yaw = atan2(-tx,-tz) canvas top = heading, canvas right = driver's right.
    var main = kind === 'jump' ? hex(th.warn) : hex(th.edge || th.roadLine);
    var glow = kind === 'jump' ? hex(th.accent) : hex(th.primary);
    if (kind === 'straight') {
      drawChevron(g, W / 2, H * 0.70, 80, 58, rgba(th.primary, 0.55), 26);
      drawChevron(g, W / 2, H * 0.68, 72, 58, main, 18);
      drawChevron(g, W / 2, H * 0.46, 72, 58, rgba(th.primary, 0.80), 15);
      drawChevron(g, W / 2, H * 0.24, 72, 58, rgba(th.edge, 0.88), 12);
    } else if (kind === 'jump') {
      g.strokeStyle = rgba(th.warn, 0.9); g.lineWidth = 9; g.shadowColor = glow; g.shadowBlur = 20;
      g.strokeRect(22, 18, W - 44, H - 36);
      g.shadowBlur = 0;
      drawChevron(g, W / 2, H * 0.72, 90, 66, rgba(th.warn, 0.55), 32);
      drawChevron(g, W / 2, H * 0.70, 82, 64, main, 22);
      drawChevron(g, W / 2, H * 0.47, 82, 64, glow, 18);
      drawChevron(g, W / 2, H * 0.26, 82, 64, rgba(th.edge, 0.92), 14);
      g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '900 46px "Arial Black", Arial, sans-serif';
      g.shadowColor = glow; g.shadowBlur = 14;
      g.fillText('JUMP', W / 2, H - 46);
      g.shadowBlur = 0;
    } else {
      var sgn = kind === 'left' ? -1 : 1;
      var cx = W / 2;
      // Curved turning arrow: enters from the bottom centre, sweeps to the turn side.
      g.strokeStyle = rgba(th.primary, 0.55); g.lineWidth = 34; g.lineCap = 'round'; g.lineJoin = 'round';
      g.shadowColor = glow; g.shadowBlur = 18;
      g.beginPath(); g.moveTo(cx - sgn * 24, H * 0.88);
      g.quadraticCurveTo(cx - sgn * 24, H * 0.50, cx + sgn * 64, H * 0.46); g.stroke();
      g.shadowBlur = 0;
      g.strokeStyle = main; g.lineWidth = 22;
      g.beginPath(); g.moveTo(cx - sgn * 24, H * 0.88);
      g.quadraticCurveTo(cx - sgn * 24, H * 0.50, cx + sgn * 62, H * 0.46); g.stroke();
      // Arrow head pointing sideways.
      g.fillStyle = main; g.shadowColor = glow; g.shadowBlur = 16;
      var hx = cx + sgn * 74, hy = H * 0.46;
      g.beginPath();
      g.moveTo(hx + sgn * 40, hy); g.lineTo(hx - sgn * 8, hy - 46); g.lineTo(hx - sgn * 8, hy + 46); g.closePath(); g.fill();
      g.shadowBlur = 0;
      // Leading hint chevrons on the approach side.
      g.save();
      g.translate(cx - sgn * 2, H * 0.72); g.rotate(sgn * 0.42);
      drawChevron(g, 0, 20, 42, 30, rgba(th.edge, 0.86), 11);
      drawChevron(g, 0, 0, 42, 30, rgba(th.primary, 0.72), 9);
      g.restore();
      g.fillStyle = rgba(th.edge, 0.94); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '900 34px "Arial Black", Arial, sans-serif';
      g.fillText(kind === 'left' ? 'LEFT' : 'RIGHT', W / 2, 38);
    }
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipMapLinearFilter; tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  /* ------------------------------------------------------------------ *
   * Barrier (energy bulwark) texture
   * ------------------------------------------------------------------ */

  function barrierTexture(p, th) {
    var W = 1024, H = 256;
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    var bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, shade(th.armor, 0.62)); bg.addColorStop(0.5, shade(th.armor, 1.15)); bg.addColorStop(1, shade(th.armor, 0.55));
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    // Hazard diagonal stripes on the upper and lower bands.
    g.save();
    g.beginPath(); g.rect(0, 0, W, 52); g.rect(0, H - 52, W, 52); g.clip();
    for (var x = -120; x < W + 120; x += 72) {
      g.fillStyle = rgba(th.warn, 0.92);
      g.beginPath(); g.moveTo(x, 52); g.lineTo(x + 34, 52); g.lineTo(x + 86, 0); g.lineTo(x + 52, 0); g.closePath(); g.fill();
      g.fillStyle = rgba(th.primary, 0.82);
      g.beginPath(); g.moveTo(x + 36, 52); g.lineTo(x + 46, 52); g.lineTo(x + 98, 0); g.lineTo(x + 88, 0); g.closePath(); g.fill();
      g.fillStyle = rgba(th.warn, 0.92);
      g.beginPath(); g.moveTo(x, H); g.lineTo(x + 34, H); g.lineTo(x + 86, H - 52); g.lineTo(x + 52, H - 52); g.closePath(); g.fill();
      g.fillStyle = rgba(th.primary, 0.82);
      g.beginPath(); g.moveTo(x + 36, H); g.lineTo(x + 46, H); g.lineTo(x + 98, H - 52); g.lineTo(x + 88, H - 52); g.closePath(); g.fill();
    }
    g.restore();
    // Central energy band + big warning chevrons.
    g.fillStyle = 'rgba(3,10,18,0.72)'; g.fillRect(0, 62, W, H - 124);
    g.fillStyle = rgba(th.primary, 0.9); g.fillRect(0, 62, W, 5); g.fillRect(0, H - 67, W, 5);
    for (x = 40; x < W; x += 128) {
      g.strokeStyle = rgba(th.warn, 0.86); g.lineWidth = 9; g.lineJoin = 'miter';
      g.beginPath(); g.moveTo(x, 128 - 34); g.lineTo(x + 34, 128); g.lineTo(x, 128 + 34); g.stroke();
      g.strokeStyle = rgba(th.edge, 0.55); g.lineWidth = 3;
      g.beginPath(); g.moveTo(x + 14, 128 - 34); g.lineTo(x + 48, 128); g.lineTo(x + 14, 128 + 34); g.stroke();
    }
    // Armour bolts along both borders.
    for (x = 24; x < W; x += 64) {
      g.fillStyle = rgba(th.edge, 0.72); g.beginPath(); g.arc(x, 20, 4, 0, TAU); g.fill();
      g.beginPath(); g.arc(x, H - 20, 4, 0, TAU); g.fill();
    }
    return canvasTexture(c, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping);
  }

  /* ------------------------------------------------------------------ *
   * Sky backdrop (replaces the stock dawn-cloud cube for each pack)
   * ------------------------------------------------------------------ */

  function skyTexture(p, th) {
    var W = 1024, H = 512;
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    var rnd = seeded(p.order * 9973 + 5);
    // Equirectangular dome: v=0.5 is eye level, so the painted horizon sits on the equator.
    var horizon = 256;
    function glow(x, y, r, color, alpha) {
      var gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, rgba(color, alpha)); gr.addColorStop(0.45, rgba(color, alpha * 0.38)); gr.addColorStop(1, rgba(color, 0));
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    var sky = g.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, hex(th.skyTop)); sky.addColorStop(0.55, hex(th.skyMid)); sky.addColorStop(1, hex(th.skyBottom));
    g.fillStyle = sky; g.fillRect(0, 0, W, horizon);
    var ground = g.createLinearGradient(0, horizon, 0, H);
    ground.addColorStop(0, shade(th.fog, 1.12)); ground.addColorStop(0.35, hex(th.fog)); ground.addColorStop(1, shade(th.skyTop, 0.7));
    g.fillStyle = ground; g.fillRect(0, horizon, W, H - horizon);
    // Subtle horizon haze line.
    var hz = g.createLinearGradient(0, horizon - 46, 0, horizon + 24);
    hz.addColorStop(0, rgba(th.skyBottom, 0)); hz.addColorStop(0.68, rgba(th.skyBottom, 0.55)); hz.addColorStop(1, rgba(th.fog, 0.9));
    g.fillStyle = hz; g.fillRect(0, horizon - 46, W, 70);

    var i, x, y;
    // Stars above the horizon. Daylight desert keeps only a faint few high up.
    var starTotal = th.backdrop === 'desert' ? 24 : 210;
    for (i = 0; i < starTotal; i++) {
      x = rnd() * W; y = rnd() * (horizon - 34) * (th.backdrop === 'desert' ? 0.5 : 1);
      var sr = 0.6 + rnd() * 1.8;
      g.fillStyle = rgba(i % 5 === 0 ? th.primary : 0xffffff, (th.backdrop === 'desert' ? 0.10 : 0.22) + rnd() * (th.backdrop === 'desert' ? 0.2 : 0.62));
      g.beginPath(); g.arc(x, y, sr, 0, TAU); g.fill();
    }

    if (th.backdrop === 'aurora') {
      for (var band = 0; band < 7; band++) {
        var bx = 40 + band * 150 + rnd() * 40, amp = 26 + rnd() * 28;
        g.save();
        g.globalCompositeOperation = 'lighter';
        for (var k = 0; k < 4; k++) {
          g.strokeStyle = rgba(k % 2 ? th.secondary : th.accent, 0.16 - k * 0.025);
          g.lineWidth = 26 + k * 16; g.lineCap = 'round';
          g.shadowColor = hex(th.accent); g.shadowBlur = 24;
          g.beginPath();
          for (x = 0; x <= W; x += 24) {
            y = 120 + Math.sin((x + band * 90) / 130 + band) * amp + band * 9;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
        g.restore();
      }
      glow(790, 118, 210, th.primary, 0.26);
    } else if (th.backdrop === 'magma') {
      glow(W * 0.5, horizon, 420, th.secondary, 0.36);
      glow(W * 0.5, horizon + 6, 160, th.warn, 0.50);
      for (i = 0; i < 9; i++) {
        var mx = i * 130 - 30, mh = 26 + rnd() * 58;
        g.fillStyle = shade(th.skyTop, 1.45);
        g.beginPath(); g.moveTo(mx - 90, horizon + 6); g.lineTo(mx, horizon - mh); g.lineTo(mx + 96, horizon + 6); g.closePath(); g.fill();
        g.fillStyle = rgba(th.secondary, 0.55);
        g.beginPath(); g.moveTo(mx - 5, horizon - mh + 8); g.lineTo(mx + 6, horizon - mh + 8); g.lineTo(mx + 22, horizon + 4); g.lineTo(mx - 2, horizon + 4); g.closePath(); g.fill();
      }
      for (i = 0; i < 70; i++) {
        x = rnd() * W; y = 90 + rnd() * (horizon - 60);
        g.fillStyle = rgba(i % 3 ? th.warn : th.primary, 0.30 + rnd() * 0.5);
        g.beginPath(); g.arc(x, y, 0.8 + rnd() * 2.0, 0, TAU); g.fill();
      }
    } else if (th.backdrop === 'neon') {
      // Striped synthwave sun.
      var sunX = W * 0.5, sunY = horizon - 62, sunR = 122;
      g.save();
      g.beginPath(); g.arc(sunX, sunY, sunR, 0, TAU); g.clip();
      var sg = g.createLinearGradient(0, sunY - sunR, 0, sunY + sunR);
      sg.addColorStop(0, hex(th.warn)); sg.addColorStop(0.5, hex(th.primary)); sg.addColorStop(1, hex(th.secondary));
      g.fillStyle = sg; g.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);
      g.fillStyle = hex(th.skyMid);
      for (i = 0; i < 7; i++) g.fillRect(sunX - sunR, sunY + 6 + i * 18, sunR * 2, 5 + i * 1.4);
      g.restore();
      glow(sunX, sunY, 260, th.primary, 0.28);
      // Neon city skyline blocks.
      for (i = 0; i < 34; i++) {
        var bw = 16 + rnd() * 38, bh = 20 + rnd() * 88, bx2 = rnd() * W;
        g.fillStyle = shade(th.skyTop, 1.9 + rnd() * 0.8);
        g.fillRect(bx2, horizon - bh, bw, bh + 4);
        g.fillStyle = rgba(i % 2 ? th.accent : th.primary, 0.72);
        for (y = horizon - bh + 8; y < horizon - 4; y += 13) for (x = bx2 + 4; x < bx2 + bw - 4; x += 9) if (rnd() < 0.42) g.fillRect(x, y, 4, 5);
      }
      // Perspective ground grid.
      g.strokeStyle = rgba(th.primary, 0.44); g.lineWidth = 1.6;
      for (i = 0; i < 16; i++) { g.beginPath(); g.moveTo(W / 2, horizon); g.lineTo(i * 88 - 220, H); g.stroke(); }
      for (i = 1; i < 8; i++) { var gy = horizon + (i * i * 3.2); g.beginPath(); g.moveTo(0, gy); g.lineTo(W, gy); g.stroke(); }
    } else if (th.backdrop === 'crystal') {
      glow(255, 100, 220, th.accent, 0.26);
      // Frozen moon.
      g.fillStyle = rgba(th.edge, 0.92); g.beginPath(); g.arc(255, 100, 44, 0, TAU); g.fill();
      g.fillStyle = rgba(th.secondary, 0.35); g.beginPath(); g.arc(239, 90, 9, 0, TAU); g.arc(268, 116, 6, 0, TAU); g.arc(263, 82, 4, 0, TAU); g.fill();
      // Faceted ice-crystal mountain spires.
      for (i = 0; i < 26; i++) {
        var cx = i * 42 + rnd() * 30 - 20, ch = 34 + rnd() * 106, cw = 34 + rnd() * 38;
        g.beginPath(); g.moveTo(cx, horizon + 8); g.lineTo(cx + cw * 0.5, horizon - ch); g.lineTo(cx + cw, horizon + 8); g.closePath();
        g.fillStyle = rgba(i % 2 ? th.skyMid : th.primary, 0.25 + rnd() * 0.16); g.fill();
        g.strokeStyle = rgba(th.edge, 0.22); g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(cx + cw * 0.5, horizon - ch); g.lineTo(cx + cw * 0.46, horizon + 8); g.stroke();
        g.fillStyle = rgba(th.edge, 0.12);
        g.beginPath(); g.moveTo(cx + cw * 0.5, horizon - ch); g.lineTo(cx + cw * 0.5, horizon + 8); g.lineTo(cx + cw, horizon + 8); g.closePath(); g.fill();
      }
      for (i = 0; i < 46; i++) { x = rnd() * W; y = 60 + rnd() * (horizon - 80); g.fillStyle = rgba(th.edge, 0.5); g.fillRect(x, y, 2 + rnd() * 2, 2 + rnd() * 2); }
    } else if (th.backdrop === 'solar') {
      // Huge golden star + orbital rings.
      var sx2 = W * 0.72, sy2 = 170;
      glow(sx2, sy2, 290, th.primary, 0.34);
      var sunGrad = g.createRadialGradient(sx2 - 26, sy2 - 30, 8, sx2, sy2, 112);
      sunGrad.addColorStop(0, '#fff8dd'); sunGrad.addColorStop(0.45, hex(th.warn)); sunGrad.addColorStop(0.82, hex(th.primary)); sunGrad.addColorStop(1, rgba(th.primary, 0.05));
      g.fillStyle = sunGrad; g.beginPath(); g.arc(sx2, sy2, 112, 0, TAU); g.fill();
      g.save(); g.translate(sx2, sy2); g.rotate(-0.32);
      g.strokeStyle = rgba(th.edge, 0.56); g.lineWidth = 7; g.beginPath(); g.ellipse(0, 0, 196, 50, 0, 0, TAU); g.stroke();
      g.strokeStyle = rgba(th.warn, 0.62); g.lineWidth = 4; g.beginPath(); g.ellipse(0, 0, 242, 66, 0, 0, TAU); g.stroke();
      g.restore();
      // Orbital station arcs and solar flares.
      g.strokeStyle = rgba(th.primary, 0.42); g.lineWidth = 2;
      for (i = 0; i < 4; i++) { g.beginPath(); g.ellipse(210, horizon - 20, 160 + i * 120, 46 + i * 24, -0.12, Math.PI * 1.08, Math.PI * 1.92); g.stroke(); }
      for (i = 0; i < 26; i++) {
        var fx2 = 40 + rnd() * 420; g.fillStyle = shade(th.skyTop, 2.0);
        g.fillRect(fx2, horizon - 20 - rnd() * 26, 20 + rnd() * 46, 30);
        g.fillStyle = rgba(th.primary, 0.7); g.fillRect(fx2 + 4, horizon - 22 - rnd() * 18, 6, 2);
      }
      g.fillStyle = rgba(th.warn, 0.22);
      g.beginPath(); g.moveTo(0, horizon); g.lineTo(0, H); g.lineTo(W, H); g.lineTo(W, horizon); g.closePath(); g.fill();
      for (i = 0; i < 12; i++) { g.beginPath(); g.moveTo(W / 2, horizon); g.lineTo(i * 92 - 40, H); g.strokeStyle = rgba(th.secondary, 0.22); g.lineWidth = 2; g.stroke(); }
    } else if (th.backdrop === 'cosmos') {
      // v9 AURORA SECTOR (cosmos): layered aurora curtains, ringed ice giant, nebula veils.
      for (var cb = 0; cb < 8; cb++) {
        var cbx = 30 + cb * 128 + rnd() * 36, camp = 24 + rnd() * 30;
        g.save(); g.globalCompositeOperation = 'lighter';
        for (var ck = 0; ck < 4; ck++) {
          g.strokeStyle = rgba(ck % 2 ? th.secondary : th.accent, 0.17 - ck * 0.028);
          g.lineWidth = 24 + ck * 16; g.lineCap = 'round';
          g.shadowColor = hex(th.accent); g.shadowBlur = 24;
          g.beginPath();
          for (x = 0; x <= W; x += 24) {
            y = 112 + Math.sin((x + cb * 90) / 130 + cb) * camp + cb * 8;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
        g.restore();
      }
      for (cb = 0; cb < 5; cb++) glow(110 + cb * 210, 196 + (cb % 2) * 64, 150, cb % 2 ? th.accent : th.secondary, 0.13);
      // Ringed ice giant.
      var plx = 770, ply = 122;
      glow(plx, ply, 240, th.primary, 0.22);
      var pgr = g.createRadialGradient(plx - 26, ply - 30, 10, plx, ply, 92);
      pgr.addColorStop(0, shade(th.secondary, 1.5)); pgr.addColorStop(0.6, hex(th.secondary)); pgr.addColorStop(1, shade(th.primary, 0.4));
      g.fillStyle = pgr; g.beginPath(); g.arc(plx, ply, 92, 0, TAU); g.fill();
      g.save(); g.translate(plx, ply); g.rotate(-0.42);
      g.strokeStyle = rgba(th.edge, 0.55); g.lineWidth = 7; g.beginPath(); g.ellipse(0, 0, 168, 40, 0, 0, TAU); g.stroke();
      g.strokeStyle = rgba(th.accent, 0.5); g.lineWidth = 4; g.beginPath(); g.ellipse(0, 0, 204, 52, 0, 0, TAU); g.stroke();
      g.restore();
      for (i = 0; i < 130; i++) { g.fillStyle = rgba(i % 4 === 0 ? th.primary : 0xffffff, 0.2 + rnd() * 0.55); g.fillRect(rnd() * W, rnd() * (horizon - 22), 1.5, 1.5); }
    } else if (th.backdrop === 'volcano') {
      // v9 CINDER CALDERA (volcano): ash-choked eruption night with ember rain.
      for (i = 0; i < 24; i++) {
        g.fillStyle = rgba(th.skyTop, 0.5 + rnd() * 0.3);
        g.beginPath(); g.ellipse(rnd() * W, 56 + rnd() * 150, 90 + rnd() * 150, 26 + rnd() * 40, 0, 0, TAU); g.fill();
      }
      glow(W * 0.5, horizon + 4, 430, th.secondary, 0.40);
      glow(W * 0.5, horizon - 6, 190, th.warn, 0.55);
      // Erupting cone with lava fountain and ash column.
      g.fillStyle = shade(th.skyTop, 1.5);
      g.beginPath(); g.moveTo(W * 0.5 - 210, horizon + 8); g.lineTo(W * 0.5 - 34, horizon - 132); g.lineTo(W * 0.5 + 6, horizon - 150); g.lineTo(W * 0.5 + 44, horizon - 136); g.lineTo(W * 0.5 + 220, horizon + 8); g.closePath(); g.fill();
      g.fillStyle = rgba(th.warn, 0.92);
      g.beginPath(); g.moveTo(W * 0.5 - 34, horizon - 132); g.lineTo(W * 0.5 + 6, horizon - 150); g.lineTo(W * 0.5 + 44, horizon - 136); g.lineTo(W * 0.5 + 22, horizon - 118); g.lineTo(W * 0.5 - 18, horizon - 116); g.closePath(); g.fill();
      // Lava streams running down both flanks.
      for (i = 0; i < 5; i++) {
        g.strokeStyle = rgba(i % 2 ? th.warn : th.primary, 0.75); g.lineWidth = 3 + rnd() * 4;
        g.shadowColor = hex(th.accent); g.shadowBlur = 16;
        var lsx = W * 0.5 - 18 + i * 10, lsy = horizon - 118;
        g.beginPath(); g.moveTo(lsx, lsy);
        for (var lss = 0; lss < 5; lss++) { lsx += (i - 2) * 16 + (rnd() - 0.5) * 20; lsy += 22 + rnd() * 14; g.lineTo(lsx, lsy); }
        g.stroke();
      }
      g.shadowBlur = 0;
      // Ash plume drifting across the sky.
      for (i = 0; i < 16; i++) {
        g.fillStyle = rgba(th.skyMid, 0.22 + rnd() * 0.2);
        g.beginPath(); g.ellipse(W * 0.5 + (rnd() - 0.3) * 180, horizon - 190 - rnd() * 170, 30 + rnd() * 80, 16 + rnd() * 36, 0, 0, TAU); g.fill();
      }
      // Distant basalt ridges.
      for (i = 0; i < 10; i++) {
        var vx2 = i * 118 - 40, vh2 = 20 + rnd() * 54;
        g.fillStyle = shade(th.skyTop, 1.35);
        g.beginPath(); g.moveTo(vx2 - 90, horizon + 6); g.lineTo(vx2, horizon - vh2); g.lineTo(vx2 + 100, horizon + 6); g.closePath(); g.fill();
      }
      // Ember rain.
      for (i = 0; i < 90; i++) { g.fillStyle = rgba(i % 3 ? th.warn : th.primary, 0.28 + rnd() * 0.55); g.beginPath(); g.arc(rnd() * W, 60 + rnd() * (horizon - 40), 0.7 + rnd() * 2.0, 0, TAU); g.fill(); }
      // Lava-lit ground haze.
      var vhd = g.createLinearGradient(0, horizon, 0, H);
      vhd.addColorStop(0, rgba(th.secondary, 0.42)); vhd.addColorStop(0.4, rgba(th.fog, 0.9)); vhd.addColorStop(1, hex(th.skyTop));
      g.fillStyle = vhd; g.fillRect(0, horizon, W, H - horizon);
    } else if (th.backdrop === 'cyber') {
      // v9 NEON METROPOLIS (cyber): rain-soaked megacity, holo-ring moon, stacked skyline, neon signage.
      var cyR = 132, skyX = W * 0.68, skyY = horizon - 96;
      glow(skyX, skyY, 300, th.primary, 0.24);
      g.strokeStyle = rgba(th.primary, 0.5); g.lineWidth = 6; g.beginPath(); g.arc(skyX, skyY, cyR, 0, TAU); g.stroke();
      g.strokeStyle = rgba(th.secondary, 0.55); g.lineWidth = 3; g.beginPath(); g.arc(skyX, skyY, cyR - 22, 0.4, Math.PI * 1.6); g.stroke();
      g.strokeStyle = rgba(th.accent, 0.4); g.lineWidth = 2; g.beginPath(); g.arc(skyX, skyY, cyR + 20, 1.1, 0.4 + Math.PI * 2); g.stroke();
      // Back skyline (fogged).
      for (i = 0; i < 46; i++) {
        var cbw = 20 + rnd() * 52, cbh = 40 + rnd() * 150, cbx2 = rnd() * W;
        g.fillStyle = shade(th.skyMid, 1.25 + rnd() * 0.5); g.fillRect(cbx2, horizon - cbh, cbw, cbh + 4);
      }
      // Front skyline with lit windows, roof beacons and vertical neon signs.
      for (i = 0; i < 30; i++) {
        var cfw = 26 + rnd() * 44, cfh = 82 + rnd() * 170, cfx = rnd() * W;
        g.fillStyle = shade(th.skyTop, 2.0 + rnd() * 0.9); g.fillRect(cfx, horizon - cfh, cfw, cfh + 4);
        g.fillStyle = rgba(i % 2 ? th.accent : th.primary, 0.78);
        for (y = horizon - cfh + 8; y < horizon - 6; y += 12) for (x = cfx + 4; x < cfx + cfw - 5; x += 9) if (rnd() < 0.42) g.fillRect(x, y, 4, 5);
        if (i % 3 === 0) { g.fillStyle = rgba(i % 6 === 0 ? th.secondary : th.primary, 0.85); g.fillRect(cfx + cfw * 0.32, horizon - cfh + 12, 7, 34 + rnd() * 46); }
        if (i % 4 === 0) { g.fillStyle = rgba(th.warn, 0.9); g.fillRect(cfx + cfw * 0.5 - 1.5, horizon - cfh - 10, 3, 12); }
      }
      // Wet street perspective grid.
      g.strokeStyle = rgba(th.primary, 0.42); g.lineWidth = 1.6;
      for (i = 0; i < 18; i++) { g.beginPath(); g.moveTo(W / 2 + (i - 9) * 14, horizon); g.lineTo(i * 82 - 240, H); g.stroke(); }
      for (i = 1; i < 9; i++) { var cgy2 = horizon + (i * i * 2.8); g.beginPath(); g.moveTo(0, cgy2); g.lineTo(W, cgy2); g.stroke(); }
      // Diagonal rain.
      g.strokeStyle = 'rgba(190,225,255,0.18)'; g.lineWidth = 1.2;
      for (i = 0; i < 170; i++) { var rax = rnd() * W, ray = rnd() * H, ral = 14 + rnd() * 26; g.beginPath(); g.moveTo(rax, ray); g.lineTo(rax - 5, ray + ral); g.stroke(); }
    } else if (th.backdrop === 'forest') {
      // v9 VERDANT MAW (forest): golden-hour mist, layered canopy, giant trunks, light shafts, fireflies.
      glow(W * 0.24, 92, 260, th.warn, 0.24);
      // Far canopy layers.
      for (var fl = 0; fl < 3; fl++) {
        var fbh = 36 + fl * 26;
        g.fillStyle = shade(th.skyMid, 1.6 - fl * 0.32);
        g.beginPath(); g.moveTo(0, horizon + 8);
        for (x = 0; x <= W; x += 34) {
          var cth = fbh + Math.sin(x / (70 - fl * 14) + fl * 2.1) * (16 + fl * 8) + Math.sin(x / 23 + fl) * 7;
          g.lineTo(x, horizon - cth);
        }
        g.lineTo(W, horizon + 8); g.closePath(); g.fill();
      }
      // Giant trunks.
      for (i = 0; i < 13; i++) {
        var trx = i * 82 + rnd() * 40 - 20, trw = 12 + rnd() * 24, trh = 120 + rnd() * 150;
        var tgd = g.createLinearGradient(trx - trw, 0, trx + trw, 0);
        tgd.addColorStop(0, shade(th.armor, 0.9)); tgd.addColorStop(0.5, shade(th.armor, 1.5)); tgd.addColorStop(1, shade(th.armor, 0.8));
        g.fillStyle = tgd; g.fillRect(trx - trw * 0.5, horizon - trh, trw, trh + 6);
        g.fillStyle = rgba(th.primary, 0.16); g.fillRect(trx - trw * 0.5 + 2, horizon - trh, 3, trh);
      }
      // Mist band.
      var fgm = g.createLinearGradient(0, horizon - 110, 0, horizon + 30);
      fgm.addColorStop(0, rgba(th.fog, 0)); fgm.addColorStop(0.55, rgba(th.fog, 0.55)); fgm.addColorStop(1, rgba(th.fog, 0.92));
      g.fillStyle = fgm; g.fillRect(0, horizon - 110, W, 140);
      // Light shafts through the canopy.
      g.save(); g.globalCompositeOperation = 'lighter';
      for (i = 0; i < 7; i++) {
        var shx = 90 + i * 140 + rnd() * 40;
        g.fillStyle = rgba(th.warn, 0.05 + rnd() * 0.04);
        g.beginPath(); g.moveTo(shx, 0); g.lineTo(shx + 30, 0); g.lineTo(shx + 170, horizon + 20); g.lineTo(shx + 60, horizon + 20); g.closePath(); g.fill();
      }
      g.restore();
      // Fireflies.
      for (i = 0; i < 80; i++) { x = rnd() * W; y = horizon - 60 - rnd() * 130; g.fillStyle = rgba(i % 4 === 0 ? th.accent : th.warn, 0.35 + rnd() * 0.6); g.beginPath(); g.arc(x, y, 1 + rnd() * 2.2, 0, TAU); g.fill(); }
      // Leaf silhouettes along the lower band.
      for (i = 0; i < 26; i++) { var lfx = rnd() * W, lfy = horizon + rnd() * 40; g.fillStyle = shade(th.fog, 0.7); g.beginPath(); g.ellipse(lfx, lfy, 30 + rnd() * 50, 10 + rnd() * 16, rnd() * 0.8 - 0.4, 0, TAU); g.fill(); }
    } else if (th.backdrop === 'desert') {
      // v9 DUNE EMPIRE (desert): blazing noon sun, heat halo, layered dunes, rock arch and monuments.
      var dsx = W * 0.5, dsy = 118;
      glow(dsx, dsy, 340, th.warn, 0.42);
      var dsg = g.createRadialGradient(dsx - 12, dsy - 14, 6, dsx, dsy, 74);
      dsg.addColorStop(0, '#fffdf2'); dsg.addColorStop(0.6, hex(th.edge)); dsg.addColorStop(1, rgba(th.warn, 0.4));
      g.fillStyle = dsg; g.beginPath(); g.arc(dsx, dsy, 74, 0, TAU); g.fill();
      // Dune layers darkening toward the viewer.
      for (var dl = 0; dl < 4; dl++) {
        var dcol = mix(th.fog, dl % 2 ? th.warn : th.secondary, 0.12 + dl * 0.10);
        g.fillStyle = hex(dcol);
        g.beginPath(); g.moveTo(0, H);
        for (x = 0; x <= W; x += 24) {
          var dyy = horizon - 26 + dl * 16 + Math.sin(x / (190 - dl * 24) + dl * 1.9) * (26 - dl * 3) + Math.sin(x / 61 + dl) * 6;
          g.lineTo(x, dyy);
        }
        g.lineTo(W, H); g.closePath(); g.fill();
      }
      // Distant rock arch, obelisk and pyramids.
      g.fillStyle = rgba(th.armor, 0.9);
      g.beginPath(); g.moveTo(150, horizon + 2); g.lineTo(150, horizon - 40); g.quadraticCurveTo(190, horizon - 92, 232, horizon - 40); g.lineTo(232, horizon + 2); g.lineTo(214, horizon + 2); g.lineTo(214, horizon - 40); g.quadraticCurveTo(190, horizon - 64, 168, horizon - 40); g.lineTo(168, horizon + 2); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(660, horizon + 6); g.lineTo(706, horizon - 112); g.lineTo(752, horizon + 6); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(880, horizon + 4); g.lineTo(935, horizon - 70); g.lineTo(992, horizon + 4); g.closePath(); g.fill();
      // Heat shimmer lines.
      for (i = 0; i < 20; i++) { g.strokeStyle = rgba(th.edge, 0.10 + rnd() * 0.08); g.lineWidth = 1.5; g.beginPath(); g.moveTo(rnd() * W, horizon - 60 + rnd() * 60); g.lineTo(rnd() * W, horizon - 60 + rnd() * 60); g.stroke(); }
      // Sand haze band on the horizon.
      g.fillStyle = rgba(th.skyBottom, 0.36); g.fillRect(0, horizon - 26, W, 52);
    }
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipMapLinearFilter; tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  /* ------------------------------------------------------------------ *
   * Geometry builders
   * ------------------------------------------------------------------ */

  function ribbonGeometry(route, offsetInner, offsetOuter, lift, texture, name) {
    var N = route.length - 1, geo = new THREE.Geometry();
    geo.faceVertexUvs = [[]];
    var v = 0, total = 0;
    var i;
    for (i = 0; i < N; i++) {
      var prev = route[(i - 1 + N) % N], cur = route[i], next = route[(i + 1) % N];
      var tx = next[0] - prev[0], tz = next[1] - prev[1], tl = Math.sqrt(tx * tx + tz * tz) || 1;
      tx /= tl; tz /= tl;
      var rx = -tz, rz = tx; // right_of(tangent)
      var a = { x: cur[0] - rx * offsetOuter, z: cur[1] - rz * offsetOuter };
      var b = { x: cur[0] + rx * offsetOuter, z: cur[1] + rz * offsetOuter };
      if (offsetInner > 0) {
        // Shoulder strip: built for the requested side only via sign of offsets.
        a = { x: cur[0] - rx * offsetInner, z: cur[1] - rz * offsetInner };
        b = { x: cur[0] + rx * offsetInner, z: cur[1] + rz * offsetInner };
      }
      var cy = Number(cur[2]) || 0;
      geo.vertices.push(new THREE.Vector3(a.x, cy + lift, a.z));
      geo.vertices.push(new THREE.Vector3(b.x, cy + lift, b.z));
      if (i > 0) total += Math.sqrt((cur[0] - route[i - 1][0]) * (cur[0] - route[i - 1][0]) + (cur[1] - route[i - 1][1]) * (cur[1] - route[i - 1][1]));
      cur._v = total / 62.0;
    }
    for (i = 0; i < N; i++) {
      var j = (i + 1) % N;
      var a0 = i * 2, b0 = a0 + 1, a1 = j * 2, b1 = a1 + 1;
      var v0 = route[i]._v, v1 = j === 0 ? total / 62.0 : route[j]._v;
      geo.faces.push(new THREE.Face3(a0, b0, b1)); geo.faces.push(new THREE.Face3(a0, b1, a1));
      geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v0), new THREE.UV(1, v1)]);
      geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v1), new THREE.UV(0, v1)]);
    }
    geo.computeFaceNormals(); geo.computeVertexNormals();
    var mat = new THREE.MeshBasicMaterial({ map: texture, color: 0xffffff, side: THREE.DoubleSide, fog: false });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.doubleSided = true; mesh.frustumCulled = false; mesh.name = name;
    return mesh;
  }

  function buildDeck(route, offsetA, offsetB, lift, texture, name, sideChoice) {
    // General two-rail ribbon between lateral offsets offsetA and offsetB on the signed side.
    var N = route.length - 1, geo = new THREE.Geometry();
    geo.faceVertexUvs = [[]];
    var total = 0, vs = [];
    var i;
    for (i = 0; i < N; i++) {
      if (i > 0) total += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
      vs.push(total / 62.0);
    }
    function pt(i, off) {
      var prev = route[(i - 1 + N) % N], cur = route[i], next = route[(i + 1) % N];
      var tx = next[0] - prev[0], tz = next[1] - prev[1], tl = Math.sqrt(tx * tx + tz * tz) || 1;
      tx /= tl; tz /= tl;
      var rx = -tz * off, rz = tx * off;
      return { x: cur[0] + rx, z: cur[1] + rz };
    }
    for (i = 0; i < N; i++) {
      var p0 = pt(i, offsetA), p1 = pt(i, offsetB);
      var dy = Number(route[i][2]) || 0; // v8.2 elevated viaduct deck height
      geo.vertices.push(new THREE.Vector3(p0.x, dy + lift, p0.z));
      geo.vertices.push(new THREE.Vector3(p1.x, dy + lift, p1.z));
    }
    for (i = 0; i < N; i++) {
      var j = (i + 1) % N, a0 = i * 2, b0 = a0 + 1, a1 = j * 2, b1 = a1 + 1;
      var v0 = vs[i], v1 = j === 0 ? total / 62.0 : vs[j];
      geo.faces.push(new THREE.Face3(a0, b0, b1)); geo.faces.push(new THREE.Face3(a0, b1, a1));
      geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v0), new THREE.UV(1, v1)]);
      geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v1), new THREE.UV(0, v1)]);
    }
    geo.computeFaceNormals(); geo.computeVertexNormals();
    var mat = new THREE.MeshBasicMaterial({ map: texture, color: 0xffffff, side: THREE.DoubleSide, fog: false });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.doubleSided = true; mesh.frustumCulled = false; mesh.name = name;
    return mesh;
  }

  function buildSkirts(route, halfEdge, depth, color) {
    var N = route.length - 1, geo = new THREE.Geometry(), i;
    for (i = 0; i < N; i++) {
      var prev = route[(i - 1 + N) % N], cur = route[i], next = route[(i + 1) % N];
      var tx = next[0] - prev[0], tz = next[1] - prev[1], tl = Math.sqrt(tx * tx + tz * tz) || 1;
      tx /= tl; tz /= tl;
      var rx = -tz, rz = tx;
      for (var side = -1; side <= 1; side += 2) {
        var px = cur[0] + rx * halfEdge * side, pz = cur[1] + rz * halfEdge * side;
        var top = (Number(cur[2]) || 0) + 0.05;
        geo.vertices.push(new THREE.Vector3(px, top, pz));
        geo.vertices.push(new THREE.Vector3(px, top - depth, pz));
      }
    }
    for (i = 0; i < N; i++) {
      var j = (i + 1) % N, a = i * 4, b = j * 4;
      // side -1 wall then side +1 wall (double sided material covers winding).
      geo.faces.push(new THREE.Face3(a, a + 1, b + 1)); geo.faces.push(new THREE.Face3(a, b + 1, b));
      geo.faces.push(new THREE.Face3(a + 2, b + 2, b + 3)); geo.faces.push(new THREE.Face3(a + 2, b + 3, a + 3));
    }
    geo.computeFaceNormals(); geo.computeVertexNormals();
    var mat = new THREE.MeshBasicMaterial({ color: color, side: THREE.DoubleSide, fog: false });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.doubleSided = true; mesh.frustumCulled = false; mesh.name = 'trackpack:skirt';
    return mesh;
  }

  function buildSky(env) {
    var setup = env.ctx && env.ctx.manager && env.ctx.manager.get('sky');
    if (!setup || !setup.scene) return null;
    var scene = setup.scene, camera = setup.camera;
    for (var i = scene.children.length - 1; i >= 0; i--) {
      if (scene.children[i] !== camera) scene.remove(scene.children[i]);
    }
    var tex = skyTexture(pack, theme);
    var mat = new THREE.MeshBasicMaterial({ map: tex, fog: false, depthWrite: false, depthTest: true, side: THREE.BackSide });
    var dome = new THREE.Mesh(new THREE.SphereGeometry(82, 36, 24), mat);
    dome.flipSided = true; dome.doubleSided = true; dome.frustumCulled = false; dome.name = 'trackpack:sky';
    scene.add(dome);
    return dome;
  }

  /**
   * v8.2 viaduct substructure: one bent (cap beam + two legs) every 8 stations,
   * rising from the carved ground to the underside of the elevated deck.
   */
  function buildPiers(route, half, edge, color) {
    var N = route.length - 1, group = new THREE.Object3D();
    group.name = 'trackpack:piers';
    var box = new THREE.CubeGeometry(1, 1, 1);
    var legMat = new THREE.MeshBasicMaterial({ color: shade(color, 1.35), fog: false });
    var capMat = new THREE.MeshBasicMaterial({ color: shade(color, 1.85), fog: false });
    var bandMat = glowMat(theme.primary, 0.55, true);
    var step = 8, count = 0;
    for (var i = 3; i < N; i += step) {
      var cur = route[i], y = Number(cur[2]) || 0;
      var base = ns.terrainHeight(cur[0], cur[1]) - 2.0;
      var depth = y - 9.0 - base;
      if (depth < 6) continue;
      var prev = route[(i - 1 + N) % N], next = route[(i + 1) % N];
      var tx = next[0] - prev[0], tz = next[1] - prev[1], tl = Math.sqrt(tx * tx + tz * tz) || 1;
      tx /= tl; tz /= tl;
      var rx = -tz, rz = tx, yaw = Math.atan2(tx, tz);
      // Cap beam just under the deck slab.
      var cap = new THREE.Mesh(box, capMat);
      cap.position.set(cur[0], y - 7.4, cur[1]);
      cap.scale.set((edge + 1.5) * 2 * 0.94, 4.4, 13.5);
      cap.rotation.y = yaw; cap.doubleSided = true; cap.frustumCulled = false;
      group.add(cap);
      for (var s = -1; s <= 1; s += 2) {
        var lx = cur[0] + rx * s * half * 0.52, lz = cur[1] + rz * s * half * 0.52;
        var leg = new THREE.Mesh(box, legMat);
        leg.position.set(lx, base + depth * 0.5, lz);
        leg.scale.set(10.5, depth, 13.5);
        leg.rotation.y = yaw; leg.doubleSided = true; leg.frustumCulled = false;
        group.add(leg);
        // Luminous collar on tall piers only (keeps draw calls down).
        if (depth > 120 && (count % 2 === 0)) {
          var collar = new THREE.Mesh(box, bandMat);
          collar.position.set(lx, base + depth * 0.74, lz);
          collar.scale.set(12.2, 2.6, 15.4);
          collar.rotation.y = yaw; collar.doubleSided = true; collar.frustumCulled = false;
          group.add(collar);
        }
      }
      count++;
    }
    return group;
  }

  ns.buildRoad = function (env) {
    var route = ROUTE3 || pack.route, half = pack.halfWidth, edge = half + RING_WIDTH, i;
    var group = new THREE.Object3D(); group.name = 'trackpack:road';
    var roadTex = roadTexture(pack, theme);
    var shTex = shoulderTexture(pack, theme);
    // Offset convention: buildDeck(offA, offB) places two rails at signed lateral offsets.
    group.add(buildDeck(route, -half, half, 0.08, roadTex, 'trackpack:deck'));
    group.add(buildDeck(route, -edge, -half, 0.10, shTex, 'trackpack:shoulder-left'));
    group.add(buildDeck(route, half, edge, 0.10, shTex, 'trackpack:shoulder-right'));
    group.add(buildSkirts(route, edge, 9.5, theme.armor));
    // Two thin edge light rails (additive) make the deck boundary readable at speed.
    group.add(buildDeck(route, edge - 0.45, edge + 0.15, 0.72, edgeStripTexture(theme), 'trackpack:edge-left'));
    group.add(buildDeck(route, -edge - 0.15, -edge + 0.45, 0.72, edgeStripTexture(theme), 'trackpack:edge-right'));
    var root = new THREE.Object3D(); root.name = 'trackpack:viaduct';
    root.add(group);
    root.add(buildPiers(route, half, edge, theme.armor));
    env.scene.add(root);
    return root;
  };

  var _edgeMatTex = null;
  function edgeStripTexture(th) {
    if (_edgeMatTex) return _edgeMatTex;
    var c = document.createElement('canvas'); c.width = 8; c.height = 64;
    var g = c.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 8, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, hex(th.edge)); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 8, 64);
    _edgeMatTex = canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
    return _edgeMatTex;
  }

  ns.buildArrows = function (env, heightData, maps) {
    var out = [], tex = {};
    for (var i = 0; i < pack.arrows.length; i++) {
      var a = pack.arrows[i];
      if (!tex[a.kind]) tex[a.kind] = arrowTexture(a.kind, theme);
      var size = Number(a.size) || 1;
      var w = (a.kind === 'jump' ? 34 : 25) * size;
      var len = (a.kind === 'jump' ? 48 : 37) * size;
      var mat = new THREE.MeshBasicMaterial({ map: tex[a.kind], color: 0xffffff, transparent: true, opacity: a.kind === 'jump' ? 0.96 : 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
      var mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, len), mat);
      var y = deckAt(heightData, maps, a.x, a.z);
      mesh.position.set(a.x, y + 0.82, a.z);
      // r53 PlaneGeometry already lies in XZ; canvas top faces local -Z, so this yaw
      // points the painted arrow tip along the route tangent.
      mesh.rotation.y = Math.atan2(-a.tx, -a.tz);
      mesh.doubleSided = true; mesh.frustumCulled = false; mesh.name = 'trackpack:arrow:' + a.kind;
      env.scene.add(mesh);
      out.push({ mesh: mesh, mat: mat, kind: a.kind, phase: i * 0.73, baseOpacity: mat.opacity, baseY: y + 0.82 });
    }
    return out;
  };

  ns.buildBarriers = function (env, heightData, maps) {
    var out = [], tex = barrierTexture(pack, theme);
    var route = pack.route;
    for (var i = 0; i < pack.barriers.length; i++) {
      var b = pack.barriers[i];
      var baseY = deckAt(heightData, maps, b.x, b.z);
      var group = new THREE.Object3D(); group.name = 'trackpack:bulwark:' + b.id;
      var width = b.halfSpan * 2;
      var depth = Math.max(3.6, b.thickness * 2);
      var mat = new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff, fog: false, side: THREE.DoubleSide });
      var wall = new THREE.Mesh(new THREE.CubeGeometry(width, b.height, depth), mat);
      wall.position.set(b.x, baseY + b.height * 0.5 + 0.12, b.z);
      wall.rotation.y = Math.atan2(b.tx, b.tz);
      wall.doubleSided = true; wall.name = 'bulwark-wall';
      group.add(wall);
      // Top energy rail.
      var topMat = new THREE.MeshBasicMaterial({ color: theme.warn, transparent: true, opacity: 0.92, fog: false });
      var rail = new THREE.Mesh(new THREE.CubeGeometry(width + 1.2, 0.72, depth + 0.8), topMat);
      rail.position.set(b.x, baseY + b.height + 0.42, b.z);
      rail.rotation.y = wall.rotation.y; rail.doubleSided = true;
      group.add(rail);
      // Edge pylons sit at the ends of the blocked span (not in the bypass lanes).
      var beacons = [];
      var postMat = new THREE.MeshBasicMaterial({ color: mix(theme.armor, theme.primary, 0.35), fog: false });
      var beaconMat = new THREE.MeshBasicMaterial({ color: theme.warn, transparent: true, opacity: 0.95, fog: false });
      for (var s = -1; s <= 1; s += 2) {
        var off = s * (b.halfSpan - 0.9);
        var px = b.x + b.rx * off, pz = b.z + b.rz * off;
        var post = new THREE.Mesh(new THREE.CubeGeometry(1.8, b.height + 7.0, depth + 2.2), postMat);
        post.position.set(px, baseY + (b.height + 7.0) * 0.5, pz);
        post.rotation.y = wall.rotation.y; post.doubleSided = true;
        group.add(post);
        var beacon = new THREE.Mesh(new THREE.OctahedronGeometry(2.2, 0), beaconMat);
        beacon.position.set(px, baseY + b.height + 8.4, pz);
        beacon.scale.set(1.0, 1.25, 1.0); beacon.doubleSided = true;
        group.add(beacon);
        beacons.push(beacon);
      }
      // Painted bypass hints between the blocked span and the road edge.
      var laneMat = new THREE.MeshBasicMaterial({ color: theme.accent, transparent: true, opacity: 0.78, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
      for (s = -1; s <= 1; s += 2) {
        var lo = Math.min(b.halfSpan + 0.6, b.roadHalfWidth - 0.6);
        var gap = b.roadHalfWidth - b.halfSpan;
        var laneOff = s * (b.halfSpan + Math.max(2.0, gap * 0.5));
        var lx = b.x + b.rx * laneOff, lz = b.z + b.rz * laneOff;
        var strip = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(2.2, gap * 0.62), 22), laneMat);
        strip.position.set(lx, deckAt(heightData, maps, lx, lz) + 0.55, lz);
        strip.rotation.y = Math.atan2(-b.tx, -b.tz);
        strip.doubleSided = true;
        group.add(strip);
      }
      env.scene.add(group);
      out.push({ group: group, topMat: topMat, beacons: beacons, phase: i * 1.9, x: b.x, z: b.z, baseY: baseY });
    }
    return out;
  };

  function groundTexture(p, th) {
    var W = 512, H = 512;
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    var rnd = seeded(p.order * 6151 + 29);
    var base = g.createLinearGradient(0, 0, W, H);
    base.addColorStop(0, shade(th.fog, 0.82)); base.addColorStop(0.5, shade(th.armor, 0.72)); base.addColorStop(1, shade(th.skyTop, 1.15));
    g.fillStyle = base; g.fillRect(0, 0, W, H);
    // Tileable survey grid.
    g.strokeStyle = rgba(th.primary, 0.16); g.lineWidth = 1.6;
    for (var k = 0; k <= 8; k++) {
      var q = k * 64 + 0.5;
      g.beginPath(); g.moveTo(q, 0); g.lineTo(q, H); g.stroke();
      g.beginPath(); g.moveTo(0, q); g.lineTo(W, q); g.stroke();
    }
    g.strokeStyle = rgba(th.edge, 0.10); g.lineWidth = 1;
    for (k = 0; k < 8; k++) {
      var q2 = k * 64 + 32.5;
      g.beginPath(); g.moveTo(q2, 0); g.lineTo(q2, H); g.stroke();
      g.beginPath(); g.moveTo(0, q2); g.lineTo(W, q2); g.stroke();
    }
    // Pattern-specific terrain motif stamped inside tiles (kept faint: it scrolls fast).
    var i, x, y;
    if (th.pattern === 'hex') {
      g.strokeStyle = rgba(th.accent, 0.10); g.lineWidth = 1.2;
      for (y = 0; y < 4; y++) for (x = 0; x < 4; x++) {
        var hx = x * 128 + (y % 2 ? 64 : 0), hy = y * 128 + 64, r = 30;
        g.beginPath();
        for (i = 0; i < 6; i++) { var a = Math.PI / 6 + i * Math.PI / 3; var px = hx + Math.cos(a) * r, py = hy + Math.sin(a) * r; if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); }
        g.closePath(); g.stroke();
      }
    } else if (th.pattern === 'lava') {
      for (i = 0; i < 46; i++) {
        var lx = rnd() * W, ly = rnd() * H, len = 20 + rnd() * 70;
        g.strokeStyle = rgba(i % 3 === 0 ? th.warn : th.secondary, 0.10 + rnd() * 0.12);
        g.lineWidth = 1 + rnd() * 2.4;
        g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx + (rnd() - 0.5) * 40, ly + len); g.lineTo(lx + (rnd() - 0.5) * 60, ly + len + 30); g.stroke();
      }
    } else if (th.pattern === 'circuit') {
      g.strokeStyle = rgba(th.accent, 0.12); g.lineWidth = 2;
      for (i = 0; i < 14; i++) {
        var tx = Math.floor(rnd() * 8) * 64 + 8, ty = Math.floor(rnd() * 8) * 64 + 8;
        g.beginPath(); g.moveTo(tx, ty); g.lineTo(tx + 48, ty); g.lineTo(tx + 48, ty + (rnd() < 0.5 ? 48 : -48)); g.stroke();
      }
    } else if (th.pattern === 'crystal') {
      for (i = 0; i < 22; i++) {
        var fx = rnd() * W, fy = rnd() * H, fs = 14 + rnd() * 34;
        g.fillStyle = rgba(i % 2 ? th.accent : th.secondary, 0.07 + rnd() * 0.06);
        g.beginPath(); g.moveTo(fx, fy - fs); g.lineTo(fx + fs * 0.5, fy); g.lineTo(fx, fy + fs); g.lineTo(fx - fs * 0.5, fy); g.closePath(); g.fill();
      }
    } else if (th.pattern === 'solar') {
      g.strokeStyle = rgba(th.secondary, 0.14); g.lineWidth = 2;
      for (i = 0; i < 4; i++) { g.beginPath(); g.arc(256, 256, 60 + i * 56, 0, TAU); g.stroke(); }
      g.strokeStyle = rgba(th.warn, 0.12);
      for (i = 0; i < 8; i++) { var sa = i * Math.PI / 4; g.beginPath(); g.moveTo(256 + Math.cos(sa) * 60, 256 + Math.sin(sa) * 60); g.lineTo(256 + Math.cos(sa) * 256, 256 + Math.sin(sa) * 256); g.stroke(); }
    } else if (th.pattern === 'basalt') {
      // Charged basalt plain: lava veins glowing between cooled crust plates.
      for (i = 0; i < 34; i++) {
        var blx = rnd() * W, bly = rnd() * H;
        g.strokeStyle = rgba(i % 3 === 0 ? th.warn : th.primary, 0.10 + rnd() * 0.14);
        g.shadowColor = hex(th.accent); g.shadowBlur = 8; g.lineWidth = 1 + rnd() * 2.2;
        g.beginPath(); g.moveTo(blx, bly);
        var bax = blx, bay = bly;
        for (var bk = 0; bk < 4; bk++) { bax = clamp(bax + (rnd() - 0.5) * 80, 0, W); bay = clamp(bay + (rnd() - 0.4) * 70, 0, H); g.lineTo(bax, bay); }
        g.stroke();
      }
      g.shadowBlur = 0;
      for (i = 0; i < 10; i++) {
        var lpx = rnd() * W, lpy = rnd() * H, lpr = 10 + rnd() * 26;
        var lgr = g.createRadialGradient(lpx, lpy, 1, lpx, lpy, lpr);
        lgr.addColorStop(0, rgba(th.warn, 0.42)); lgr.addColorStop(0.5, rgba(th.secondary, 0.20)); lgr.addColorStop(1, rgba(th.secondary, 0));
        g.fillStyle = lgr; g.beginPath(); g.arc(lpx, lpy, lpr, 0, TAU); g.fill();
      }
    } else if (th.pattern === 'cyber') {
      // City grid seen from above: dark blocks with lit window dots and neon roads.
      for (i = 0; i < 9; i++) {
        var cgx2 = (i % 3) * 170 + 22, cgy2 = Math.floor(i / 3) * 170 + 22;
        g.fillStyle = 'rgba(0,0,0,0.20)'; g.fillRect(cgx2, cgy2, 128, 128);
        g.strokeStyle = rgba(i % 2 ? th.secondary : th.primary, 0.18); g.lineWidth = 1.6; g.strokeRect(cgx2, cgy2, 128, 128);
        for (var by2 = 0; by2 < 8; by2++) for (var bx2 = 0; bx2 < 8; bx2++) {
          if (rnd() < 0.38) { g.fillStyle = rgba(i % 3 === 0 ? th.accent : th.warn, 0.20 + rnd() * 0.3); g.fillRect(cgx2 + 8 + bx2 * 14, cgy2 + 8 + by2 * 14, 5 + rnd() * 4, 4); }
        }
      }
    } else if (th.pattern === 'moss') {
      // Living forest floor: leaf litter, moss clumps and bioluminescent rings.
      for (i = 0; i < 90; i++) {
        var lgx = rnd() * W, lgy = rnd() * H, lgl = 6 + rnd() * 16, lga = rnd() * TAU;
        g.fillStyle = rgba(i % 3 === 0 ? th.accent : (i % 3 === 1 ? th.primary : th.secondary), 0.07 + rnd() * 0.10);
        g.beginPath(); g.ellipse(lgx, lgy, lgl, lgl * 0.42, lga, 0, TAU); g.fill();
      }
      for (i = 0; i < 7; i++) {
        var mgx = rnd() * W, mgy = rnd() * H, mgr = 14 + rnd() * 30;
        g.strokeStyle = rgba(th.accent, 0.16); g.lineWidth = 2; g.beginPath(); g.arc(mgx, mgy, mgr, 0, TAU); g.stroke();
        g.fillStyle = rgba(th.warn, 0.28); g.beginPath(); g.arc(mgx, mgy, 3, 0, TAU); g.fill();
      }
    } else if (th.pattern === 'sand') {
      // Wind-sculpted dunes: long parallel crest ripples and scattered oasis glints.
      for (i = 0; i < 22; i++) {
        var dgy = i * 24 + rnd() * 10;
        g.strokeStyle = rgba(i % 3 === 0 ? th.edge : th.warn, 0.10 + rnd() * 0.10); g.lineWidth = 1.4 + rnd() * 2.2;
        g.beginPath();
        for (var dgx = 0; dgx <= W; dgx += 16) {
          var dgy2 = dgy + Math.sin(dgx / 70 + i) * 10 + Math.sin(dgx / 31 + i * 2) * 4;
          if (dgx === 0) g.moveTo(dgx, dgy2); else g.lineTo(dgx, dgy2);
        }
        g.stroke();
      }
      for (i = 0; i < 5; i++) {
        var ogx = rnd() * W, ogy = rnd() * H;
        g.fillStyle = rgba(th.secondary, 0.16); g.beginPath(); g.ellipse(ogx, ogy, 26 + rnd() * 24, 12 + rnd() * 10, 0.2, 0, TAU); g.fill();
      }
    }
    for (i = 0; i < 240; i++) {
      x = rnd() * W; y = rnd() * H;
      g.fillStyle = i % 4 === 0 ? rgba(th.primary, 0.18 + rnd() * 0.2) : 'rgba(0,0,0,' + (0.08 + rnd() * 0.16) + ')';
      var s2 = 0.8 + rnd() * 2.0;
      g.fillRect(x, y, s2, s2);
    }
    var tex = canvasTexture(c, THREE.RepeatWrapping, THREE.RepeatWrapping);
    tex.repeat.set(18, 18);
    return tex;
  }

  /** Rolling themed terrain under the circuit (the stock Cityscape mesh is hidden). */
  ns.buildGround = function (env) {
    var SPAN = 9800, SEG = 160;
    var geo = new THREE.PlaneGeometry(SPAN, SPAN, SEG, SEG);
    for (var i = 0; i < geo.vertices.length; i++) {
      var v = geo.vertices[i];
      v.y = ns.terrainHeight(v.x, v.z) - 1.1;
    }
    geo.computeFaceNormals(); geo.computeVertexNormals();
    var mat = new THREE.MeshBasicMaterial({ map: groundTexture(pack, theme), color: 0xffffff, fog: false });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.name = 'trackpack:ground';
    env.scene.add(mesh);
    return mesh;
  };

  /* ------------------------------------------------------------------ *
   * Off-circuit scenery: themed skyline, landmarks and atmosphere
   * ------------------------------------------------------------------ */

  var _sceneryRoute = null;
  function routeSamples() {
    if (_sceneryRoute) return _sceneryRoute;
    var r = pack.route, out = [], i;
    for (i = 0; i < r.length - 1; i += 2) out.push([r[i][0], r[i][1]]);
    _sceneryRoute = out;
    return out;
  }

  function clearOfRoad(x, z, margin) {
    var pts = routeSamples(), lim = pack.halfWidth + margin + 34, lim2 = lim * lim, i;
    for (i = 0; i < pts.length; i++) {
      var dx = x - pts[i][0], dz = z - pts[i][1];
      if (dx * dx + dz * dz < lim2) return false;
    }
    return true;
  }

  function scatterSpots(rnd, count, minR, maxR, margin, spacing, tries) {
    var spots = [], guard = 0, i;
    tries = tries || count * 60;
    while (spots.length < count && guard < tries) {
      guard++;
      var ang = rnd() * TAU, rad = minR + Math.sqrt(rnd()) * (maxR - minR);
      var x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (!clearOfRoad(x, z, margin)) continue;
      var ok = true;
      for (i = 0; i < spots.length; i++) {
        var dx = spots[i].x - x, dz = spots[i].z - z;
        if (dx * dx + dz * dz < spacing * spacing) { ok = false; break; }
      }
      if (ok) spots.push({ x: x, z: z });
    }
    return spots;
  }

  function facadeTexture(th, variant) {
    var W = 128, H = 256, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d'), rnd = seeded((variant + 1) * 811 + (th.primary & 0xffff));
    var body = g.createLinearGradient(0, 0, 0, H);
    body.addColorStop(0, shade(th.skyMid, 1.35));
    body.addColorStop(0.55, shade(th.armor, 1.15));
    body.addColorStop(1, shade(th.fog, 1.05));
    g.fillStyle = body; g.fillRect(0, 0, W, H);
    g.strokeStyle = rgba(th.edge, 0.14); g.lineWidth = 1;
    for (var x = 8; x < W; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    var pal = [th.primary, th.secondary, th.accent, th.warn, th.edge];
    for (var row = 0; row < 22; row++) {
      var y = 10 + row * 11;
      for (var col = 0; col < 6; col++) {
        if (rnd() < 0.42) {
          g.fillStyle = rgba(pal[Math.floor(rnd() * pal.length)], 0.35 + rnd() * 0.55);
          g.fillRect(6 + col * 20, y, 12 + (rnd() < 0.3 ? 8 : 0), 4);
        }
      }
    }
    g.fillStyle = rgba(th.primary, 0.8); g.fillRect(0, 0, W, 5);
    g.fillStyle = rgba(th.accent, 0.45); g.fillRect(0, 0, 4, H); g.fillRect(W - 4, 0, 4, H);
    if (variant % 2 === 1) { g.fillStyle = rgba(th.warn, 0.35); g.fillRect(0, H * 0.62, W, 3); }
    return canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
  }

  function holoTexture(th, variant) {
    var W = 256, H = 128, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d'), rnd = seeded(variant * 733 + 19);
    g.fillStyle = rgba(th.fog, 0.82); g.fillRect(0, 0, W, H);
    g.strokeStyle = rgba(th.primary, 0.55); g.lineWidth = 2;
    for (var x = 16; x < W; x += 32) { g.beginPath(); g.moveTo(x, 6); g.lineTo(x, H - 6); g.stroke(); }
    for (var y = 16; y < H; y += 24) { g.beginPath(); g.moveTo(6, y); g.lineTo(W - 6, y); g.stroke(); }
    g.strokeStyle = rgba(th.accent, 0.95); g.lineWidth = 5; g.strokeRect(5, 5, W - 10, H - 10);
    for (var i = 0; i < 7; i++) {
      var bx = 24 + rnd() * 170, bh = 14 + rnd() * 54;
      g.fillStyle = rgba(i % 2 ? th.secondary : th.primary, 0.55 + rnd() * 0.4);
      g.fillRect(bx, H - 22 - bh, 12 + rnd() * 18, bh);
    }
    g.fillStyle = rgba(th.warn, 0.9);
    g.beginPath(); g.moveTo(198, 26); g.lineTo(236, 54); g.lineTo(198, 82); g.lineTo(218, 54); g.closePath(); g.fill();
    g.fillStyle = rgba(th.primary, 0.3);
    for (y = 8; y < H; y += 8) g.fillRect(0, y, W, 2);
    return canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
  }

  function ribbonTexture(th) {
    var W = 512, H = 96, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d'), cols = [th.primary, th.secondary, th.accent];
    g.clearRect(0, 0, W, H);
    for (var k = 0; k < 5; k++) {
      g.strokeStyle = rgba(cols[k % 3], 0.34 + k * 0.08);
      g.lineWidth = 10 + k * 5; g.lineCap = 'round';
      g.shadowColor = hex(cols[k % 3]); g.shadowBlur = 22;
      g.beginPath();
      for (var x = 0; x <= W; x += 16) {
        var y = H * 0.5 + Math.sin(x / 54 + k * 1.1) * (12 + k * 4) + Math.cos(x / 29 + k) * 6;
        if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    return canvasTexture(c, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping);
  }

  function solarPanelTexture(th) {
    var W = 128, H = 128, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d');
    g.fillStyle = shade(th.fog, 1.0); g.fillRect(0, 0, W, H);
    g.fillStyle = rgba(th.secondary, 0.28); g.fillRect(6, 6, W - 12, H - 12);
    g.strokeStyle = rgba(th.primary, 0.85); g.lineWidth = 2;
    for (var i = 0; i <= 4; i++) {
      g.beginPath(); g.moveTo(6 + i * 29, 6); g.lineTo(6 + i * 29, H - 6); g.stroke();
      g.beginPath(); g.moveTo(6, 6 + i * 29); g.lineTo(W - 6, 6 + i * 29); g.stroke();
    }
    g.strokeStyle = rgba(th.warn, 0.9); g.lineWidth = 4; g.strokeRect(3, 3, W - 6, H - 6);
    return canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
  }

  function glowMat(color, opacity, additive) {
    return new THREE.MeshBasicMaterial({
      color: color, transparent: true, opacity: opacity, fog: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: !additive, side: THREE.DoubleSide
    });
  }

  function addRing(group, sc, x, y, z, radius, tube, tiltX, tiltZ, color, opacity, spin, bob) {
    var pivot = new THREE.Object3D();
    pivot.position.set(x, y, z); pivot.rotation.x = tiltX; pivot.rotation.z = tiltZ || 0;
    var mat = glowMat(color, opacity, true);
    var mesh = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 6, 34), mat);
    mesh.rotation.x = Math.PI / 2; mesh.doubleSided = true; mesh.frustumCulled = false;
    pivot.add(mesh); group.add(pivot);
    sc.rings.push({ pivot: pivot, mat: mat, baseY: y, baseOp: opacity, phase: sc.rings.length * 1.37, spin: spin, bob: bob || 0 });
    return pivot;
  }

  function addFloater(group, sc, geo, mat, x, y, z, sx, sy, sz, spin, bob) {
    var mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz); mesh.doubleSided = true;
    mesh.rotation.set((x % 7) * 0.13, (z % 11) * 0.11, (y % 5) * 0.09);
    group.add(mesh);
    sc.floaters.push({ mesh: mesh, baseY: y, phase: sc.floaters.length * 0.91, spin: spin, bob: bob });
    return mesh;
  }

  function buildTowers(env, group, sc, rnd) {
    var th = theme, box = new THREE.CubeGeometry(1, 1, 1);
    var matA = new THREE.MeshBasicMaterial({ map: facadeTexture(th, 0), color: 0xffffff, fog: false });
    var matB = new THREE.MeshBasicMaterial({ map: facadeTexture(th, 1), color: 0xffffff, fog: false });
    var capMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.5), fog: false });
    var stripMat = glowMat(th.accent, 0.72, false);
    var beaconGeo = new THREE.OctahedronGeometry(1, 0);
    var beaconMats = [glowMat(th.warn, 0.9, true), glowMat(th.primary, 0.9, true)];
    var spots = scatterSpots(rnd, 58, 0, 2760, 140, 190, 3400);
    for (var i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z);
      var w = 78 + rnd() * 108, d = 78 + rnd() * 108;
      var h = 170 + Math.pow(rnd(), 1.65) * 560;
      if (th.backdrop === 'neon') h *= 1.12;
      else if (th.backdrop === 'crystal') h *= 0.82;
      var yaw = (Math.floor(rnd() * 4) * Math.PI) / 2 + (rnd() - 0.5) * 0.24;
      var tower = new THREE.Mesh(box, rnd() < 0.5 ? matA : matB);
      tower.position.set(x, baseY + h * 0.5 - 4, z); tower.scale.set(w, h, d);
      tower.rotation.y = yaw; tower.doubleSided = true; tower.name = 'trackpack:tower';
      group.add(tower);
      var cap = new THREE.Mesh(box, capMat);
      cap.position.set(x, baseY + h - 2, z); cap.scale.set(w * 0.64, 10, d * 64 / 100);
      cap.rotation.y = yaw; group.add(cap);
      if (i % 2 === 0) {
        var strip = new THREE.Mesh(box, stripMat);
        strip.position.set(x, baseY + h - 15, z); strip.scale.set(w * 1.015, 3.2, d * 1.015);
        strip.rotation.y = yaw; group.add(strip);
      }
      var beacon = new THREE.Mesh(beaconGeo, beaconMats[i % 2]);
      beacon.position.set(x, baseY + h + 9, z); beacon.scale.set(4.4, 6.5 + rnd() * 4, 4.4);
      beacon.doubleSided = true; beacon.name = 'trackpack:beacon';
      group.add(beacon);
      sc.beacons.push({ mesh: beacon, phase: rnd() * TAU, scale: beacon.scale.x });
    }
  }

  function buildAuroraLandmarks(env, group, sc, rnd) {
    var th = theme, i, k;
    var spireGeo = new THREE.CylinderGeometry(0, 1, 1, 6);
    var spireMats = [
      glowMat(mix(th.secondary, th.edge, 0.45), 0.74, false),
      glowMat(mix(th.accent, th.edge, 0.35), 0.64, false),
      glowMat(shade(th.primary, 1.25), 0.56, false)
    ];
    var spots = scatterSpots(rnd, 22, 520, 2840, 210, 210, 1800);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z) - 4;
      var cluster = new THREE.Object3D(); cluster.position.set(x, baseY, z);
      for (k = 0; k < 3 + Math.floor(rnd() * 3); k++) {
        var h = 170 + rnd() * 380, r = 34 + rnd() * 58;
        var spire = new THREE.Mesh(spireGeo, spireMats[k % 3]);
        spire.position.set((rnd() - 0.5) * 90, h * 0.5, (rnd() - 0.5) * 90);
        spire.scale.set(r, h, r); spire.rotation.y = rnd() * TAU; spire.rotation.z = (rnd() - 0.5) * 0.16;
        spire.doubleSided = true; cluster.add(spire);
      }
      group.add(cluster);
    }
    var ribTex = ribbonTexture(th);
    for (i = 0; i < 6; i++) {
      var mat = new THREE.MeshBasicMaterial({ map: ribTex, color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      var pivot = new THREE.Object3D();
      pivot.position.set((rnd() - 0.5) * 1200, 560 + i * 78 + rnd() * 90, (rnd() - 0.5) * 1200);
      pivot.rotation.y = rnd() * TAU; pivot.rotation.z = (rnd() - 0.5) * 0.35;
      var ribbon = new THREE.Mesh(new THREE.PlaneGeometry(1800 + rnd() * 700, 190 + rnd() * 90), mat);
      ribbon.rotation.x = Math.PI / 2; ribbon.doubleSided = true; ribbon.frustumCulled = false;
      pivot.add(ribbon); group.add(pivot);
      sc.ribbons.push({ pivot: pivot, mat: mat, baseOp: 0.34 + rnd() * 0.26, phase: rnd() * TAU, speed: 0.0005 + rnd() * 0.0006 });
    }
  }

  function buildMagmaLandmarks(env, group, sc, rnd) {
    var th = theme, i, k;
    var coneGeo = new THREE.CylinderGeometry(0.05, 1, 1, 12);
    var rockMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.4), fog: false });
    var pillarGeo = new THREE.CylinderGeometry(1, 1, 1, 6);
    var pillarMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 2.0), fog: false });
    var lavaMats = [glowMat(th.secondary, 0.85, true), glowMat(th.warn, 0.85, true), glowMat(th.primary, 0.75, true)];
    var spots = scatterSpots(rnd, 11, 620, 2760, 260, 280, 1400);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z) - 8;
      var h = 260 + rnd() * 280, r = 240 + rnd() * 190;
      var cone = new THREE.Mesh(coneGeo, rockMat);
      cone.position.set(x, baseY + h * 0.5, z); cone.scale.set(r, h, r * (0.82 + rnd() * 0.3));
      cone.rotation.y = rnd() * TAU; group.add(cone);
      addRing(group, sc, x, baseY + h - 4, z, r * 0.13, 5.5, 0.12, 0, i % 2 ? th.warn : th.secondary, 0.85, 0.004 + rnd() * 0.004, 4);
      var plumeMat = glowMat(th.secondary, 0.32, true);
      var plume = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.3, 1, 8), plumeMat);
      plume.position.set(x, baseY + h + 70, z); plume.scale.set(34, 150, 34);
      plume.frustumCulled = false; group.add(plume);
      sc.ribbons.push({ pivot: plume, mat: plumeMat, baseOp: 0.24 + rnd() * 0.14, phase: rnd() * TAU, speed: 0.002, plume: true });
    }
    var pillars = scatterSpots(rnd, 26, 380, 2820, 165, 130, 2400);
    for (i = 0; i < pillars.length; i++) {
      x = pillars[i].x; z = pillars[i].z;
      var ph = 120 + rnd() * 300, pr = 22 + rnd() * 34;
      var pil = new THREE.Mesh(pillarGeo, pillarMat);
      pil.position.set(x, ns.terrainHeight(x, z) + ph * 0.5 - 6, z);
      pil.scale.set(pr, ph, pr * (0.8 + rnd() * 0.4));
      pil.rotation.y = rnd() * TAU; pil.rotation.z = (rnd() - 0.5) * 0.18; group.add(pil);
      if (i % 3 === 0) addFloater(group, sc, new THREE.OctahedronGeometry(1, 0), lavaMats[i % 3], x, ns.terrainHeight(x, z) + ph + 34, z, 10, 16, 10, 0.01, 14);
    }
    var emberGeo = new THREE.OctahedronGeometry(1, 0);
    for (i = 0; i < 34; i++) {
      var ea = rnd() * TAU, er = 300 + rnd() * 2500;
      x = Math.cos(ea) * er; z = Math.sin(ea) * er;
      addFloater(group, sc, emberGeo, lavaMats[i % 3], x, ns.terrainHeight(x, z) + 90 + rnd() * 360, z,
        3 + rnd() * 5, 5 + rnd() * 8, 3 + rnd() * 5, 0.012 + rnd() * 0.01, 12 + rnd() * 16);
    }
  }

  function buildNeonLandmarks(env, group, sc, rnd) {
    var th = theme, i;
    var postGeo = new THREE.CubeGeometry(1, 1, 1);
    var postMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.8), fog: false });
    var spots = scatterSpots(rnd, 16, 600, 2760, 220, 250, 2000);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z);
      var w = 280 + rnd() * 190, h = 120 + rnd() * 100, lift = 120 + rnd() * 190;
      var pivot = new THREE.Object3D();
      pivot.position.set(x, baseY + lift + h * 0.5, z);
      pivot.rotation.y = Math.atan2(-x, -z) + (rnd() - 0.5) * 0.5;
      var mat = new THREE.MeshBasicMaterial({ map: holoTexture(th, i % 3), color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, fog: false });
      var board = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      board.rotation.x = Math.PI / 2; board.doubleSided = true; pivot.add(board);
      var post = new THREE.Mesh(postGeo, postMat);
      post.scale.set(w * 0.05, lift, w * 0.05);
      post.position.y = -(lift * 0.5 + h * 0.5);
      pivot.add(post);
      group.add(pivot);
      sc.billboards.push({ mat: mat, baseOp: 0.82 + rnd() * 0.12, phase: rnd() * TAU });
      if (i % 2 === 0) addRing(group, sc, x, baseY + 40 + rnd() * 60, z, 110 + rnd() * 100, 6, 0.95, rnd() * 0.3, i % 4 ? th.primary : th.accent, 0.7, 0.008 + rnd() * 0.008, 10);
    }
    for (i = 0; i < 7; i++) {
      var ra = rnd() * TAU, rr = 700 + rnd() * 1900;
      addRing(group, sc, Math.cos(ra) * rr, ns.terrainHeight(Math.cos(ra) * rr, Math.sin(ra) * rr) + 240 + rnd() * 260, Math.sin(ra) * rr,
        220 + rnd() * 320, 9 + rnd() * 5, 1.15 + rnd() * 0.3, rnd() * 0.6, i % 2 ? th.secondary : th.accent, 0.55, 0.004 + rnd() * 0.005, 14);
    }
  }

  function buildCryoLandmarks(env, group, sc, rnd) {
    var th = theme, i, k;
    var gemGeo = new THREE.OctahedronGeometry(1, 0);
    var gemMats = [
      glowMat(mix(th.accent, th.edge, 0.4), 0.7, false),
      glowMat(mix(th.secondary, th.edge, 0.25), 0.62, false),
      glowMat(shade(th.primary, 1.2), 0.58, false),
      glowMat(th.edge, 0.5, true)
    ];
    var monoMat = new THREE.MeshBasicMaterial({ color: mix(th.skyMid, th.edge, 0.35), transparent: true, opacity: 0.72, fog: false, side: THREE.DoubleSide });
    var spots = scatterSpots(rnd, 24, 460, 2820, 200, 210, 2000);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z) - 4;
      var cluster = new THREE.Object3D(); cluster.position.set(x, baseY, z);
      for (k = 0; k < 3 + Math.floor(rnd() * 3); k++) {
        var h = 130 + rnd() * 260, r = 36 + rnd() * 54;
        var gem = new THREE.Mesh(gemGeo, gemMats[(i + k) % 3]);
        gem.position.set((rnd() - 0.5) * 100, h * 0.55, (rnd() - 0.5) * 100);
        gem.scale.set(r, h, r); gem.rotation.y = rnd() * TAU; gem.rotation.z = (rnd() - 0.5) * 0.32;
        cluster.add(gem);
      }
      group.add(cluster);
      if (i % 3 === 0) {
        var mh = 260 + rnd() * 240;
        var mono = new THREE.Mesh(gemGeo, monoMat);
        mono.position.set(x + 110, baseY + mh * 0.5, z - 90); mono.scale.set(46, mh * 0.5, 46);
        mono.rotation.z = (rnd() - 0.5) * 0.16; group.add(mono);
      }
    }
    for (i = 0; i < 28; i++) {
      var a = rnd() * TAU, rad = 420 + rnd() * 2400;
      x = Math.cos(a) * rad; z = Math.sin(a) * rad;
      var s = 12 + rnd() * 20;
      addFloater(group, sc, gemGeo, gemMats[i % 4], x, ns.terrainHeight(x, z) + 120 + rnd() * 420, z, s, s * (1.3 + rnd() * 0.8), s, 0.006 + rnd() * 0.008, 10 + rnd() * 14);
    }
  }

  function buildSolarLandmarks(env, group, sc, rnd) {
    var th = theme, i;
    addRing(group, sc, 0, 640, 0, 1450, 12, 1.18, 0.1, th.primary, 0.5, 0.0025, 0);
    addRing(group, sc, 0, 760, 0, 1750, 15, 1.34, -0.14, th.warn, 0.42, 0.0018, 0);
    addRing(group, sc, 0, 880, 0, 2050, 18, 1.48, 0.06, th.secondary, 0.34, 0.0012, 0);
    var postGeo = new THREE.CylinderGeometry(0.55, 1, 1, 8);
    var postMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.9), fog: false });
    var panelGeo = new THREE.PlaneGeometry(1, 1);
    var panelMat = new THREE.MeshBasicMaterial({ map: solarPanelTexture(th), color: 0xffffff, side: THREE.DoubleSide, fog: false });
    var spots = scatterSpots(rnd, 15, 640, 2800, 230, 240, 2200);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z);
      var h = 150 + rnd() * 170, tilt = 0.85 + rnd() * 0.3;
      var post = new THREE.Mesh(postGeo, postMat);
      post.position.set(x, baseY + h * 0.5, z); post.scale.set(22, h, 22); group.add(post);
      var pivot = new THREE.Object3D(); pivot.position.set(x, baseY + h + 40, z);
      pivot.rotation.y = Math.atan2(-x, -z); pivot.rotation.z = tilt;
      var panel = new THREE.Mesh(panelGeo, panelMat);
      panel.rotation.x = Math.PI / 2; panel.scale.set(150 + rnd() * 50, 1, 105 + rnd() * 30);
      panel.doubleSided = true; pivot.add(panel); group.add(pivot);
      sc.floaters.push({ mesh: pivot, baseY: baseY + h + 40, phase: i * 0.7, spin: 0.0008, bob: 2.5 });
    }
    var satGeo = new THREE.CubeGeometry(1, 1, 1);
    var satMat = new THREE.MeshBasicMaterial({ color: shade(th.edge, 0.85), fog: false });
    var bodyMat = new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.8), fog: false });
    for (i = 0; i < 16; i++) {
      var a = rnd() * TAU, rad = 500 + rnd() * 2300;
      x = Math.cos(a) * rad; z = Math.sin(a) * rad;
      var y = ns.terrainHeight(x, z) + 280 + rnd() * 380;
      var sat = new THREE.Object3D(); sat.position.set(x, y, z);
      var body = new THREE.Mesh(satGeo, bodyMat); body.scale.set(26, 20, 34); sat.add(body);
      for (var s = -1; s <= 1; s += 2) {
        var wing = new THREE.Mesh(satGeo, satMat);
        wing.position.x = s * 40; wing.scale.set(46, 2.4, 22); sat.add(wing);
      }
      sat.rotation.set(rnd() * 0.6, rnd() * TAU, rnd() * 0.4); group.add(sat);
      sc.floaters.push({ mesh: sat, baseY: y, phase: rnd() * TAU, spin: 0.002 + rnd() * 0.002, bob: 8 + rnd() * 8 });
    }
  }

  /* ------------------------------------------------------------------ *
   * v9 scenery builders for the three non-city worlds (volcano / forest / desert).
   * The cyber world reuses the neon skyline + holo billboards; cosmos reuses
   * the aurora crystal spires + light ribbons.
   * ------------------------------------------------------------------ */

  /* three r50 (libs/Three.dev.js) ships no CircleGeometry / ConeGeometry — build them by hand. */
  function discGeometry(radius, segments) {
    var geo = new THREE.Geometry(), i, a;
    geo.vertices.push(new THREE.Vector3(0, 0, 0));
    for (i = 0; i < segments; i++) {
      a = (i / segments) * TAU;
      geo.vertices.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    for (i = 0; i < segments; i++) {
      geo.faces.push(new THREE.Face3(0, 1 + i, 1 + ((i + 1) % segments)));
    }
    geo.computeFaceNormals();
    return geo;
  }

  /** Open cone centred on the origin: base ring at y = -height/2, apex at y = +height/2. */
  function coneGeometry(radius, height, segments) {
    var geo = new THREE.Geometry(), i, a, half = height * 0.5;
    geo.vertices.push(new THREE.Vector3(0, half, 0));
    for (i = 0; i < segments; i++) {
      a = (i / segments) * TAU;
      geo.vertices.push(new THREE.Vector3(Math.cos(a) * radius, -half, Math.sin(a) * radius));
    }
    for (i = 0; i < segments; i++) {
      geo.faces.push(new THREE.Face3(0, 1 + ((i + 1) % segments), 1 + i));
    }
    geo.computeFaceNormals();
    return geo;
  }

  function buildVolcanoScenery(env, group, sc, rnd) {
    var th = theme, i;
    // Central caldera: terrain raises the cone at the map centre (magma cog hub);
    // scenery adds the molten crater lake, fountain plume, ash column and embers.
    var cx = 0, cz = 0, topY = ns.terrainHeight(cx, cz);
    var lakeMat = glowMat(th.warn, 0.92, true);
    var lake = new THREE.Mesh(discGeometry(150, 26), lakeMat);
    lake.position.set(cx, topY + 3.0, cz); lake.doubleSided = true; group.add(lake);
    var coreMat = glowMat(th.primary, 0.85, true);
    var core = new THREE.Mesh(discGeometry(78, 22), coreMat);
    core.position.set(cx, topY + 4.2, cz); core.doubleSided = true; group.add(core);
    var plumeMat = glowMat(th.secondary, 0.5, true);
    var plume = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.46, 1, 10), plumeMat);
    plume.position.set(cx, topY + 190, cz); plume.scale.set(120, 380, 120); plume.frustumCulled = false; group.add(plume);
    sc.ribbons.push({ pivot: plume, mat: plumeMat, baseOp: 0.34, phase: 0.7, speed: 0.0018, plume: true });
    var smokeMat = glowMat(th.fog, 0.30, false);
    for (i = 0; i < 4; i++) {
      var smoke = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), smokeMat);
      smoke.position.set(cx + (rnd() - 0.5) * 220, topY + 320 + i * 110, cz + (rnd() - 0.5) * 220);
      smoke.scale.set(220 - i * 26, 110 - i * 10, 220 - i * 26); smoke.doubleSided = true; group.add(smoke);
      sc.floaters.push({ mesh: smoke, baseY: smoke.position.y, phase: i * 1.3, spin: 0.0006 + i * 0.0002, bob: 18 + i * 6 });
    }
    addRing(group, sc, cx, topY + 8, cz, 168, 6, 0.0, 0.0, th.warn, 0.8, 0.0016, 0);
    addRing(group, sc, cx, topY + 20, cz, 235, 3.2, 0.05, 0.03, th.secondary, 0.5, -0.0012, 0);
    var lavaMats = [glowMat(th.secondary, 0.85, true), glowMat(th.warn, 0.85, true), glowMat(th.primary, 0.75, true)];
    var emberGeo = new THREE.OctahedronGeometry(1, 0);
    for (i = 0; i < 46; i++) {
      var ea = rnd() * TAU, er = 120 + rnd() * 2500;
      addFloater(group, sc, emberGeo, lavaMats[i % 3], Math.cos(ea) * er, ns.terrainHeight(Math.cos(ea) * er, Math.sin(ea) * er) + 80 + rnd() * 420, Math.sin(ea) * er,
        3 + rnd() * 5, 6 + rnd() * 9, 3 + rnd() * 5, 0.012 + rnd() * 0.01, 10 + rnd() * 18);
    }
    // Basalt column clusters ringing the caldera rim road.
    var colGeo = new THREE.CylinderGeometry(1, 1, 1, 6);
    var colMats = [new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.8), fog: false }), new THREE.MeshBasicMaterial({ color: shade(th.armor, 2.4), fog: false })];
    var spots = scatterSpots(rnd, 30, 300, 2760, 150, 124, 2600);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, ph = 90 + rnd() * 320, pr = 20 + rnd() * 34;
      var col = new THREE.Mesh(colGeo, colMats[i % 2]);
      col.position.set(x, ns.terrainHeight(x, z) + ph * 0.5 - 6, z);
      col.scale.set(pr, ph, pr * (0.8 + rnd() * 0.4)); col.rotation.y = rnd() * TAU; col.rotation.z = (rnd() - 0.5) * 0.14; group.add(col);
      if (i % 3 === 0) addRing(group, sc, x, ns.terrainHeight(x, z) + ph - 4, z, pr * 1.3, 3.4, 0.1, 0, i % 2 ? th.warn : th.secondary, 0.8, 0.003 + rnd() * 0.004, 3);
    }
    // Lava rivers crossing the plain (thin additive sheets hugging the ground).
    for (i = 0; i < 7; i++) {
      var la = rnd() * TAU, lrad = 500 + rnd() * 1900, lx0 = Math.cos(la) * lrad, lz0 = Math.sin(la) * lrad;
      var lm = glowMat(i % 2 ? th.warn : th.secondary, 0.34, true);
      var lp = new THREE.Mesh(new THREE.PlaneGeometry(420 + rnd() * 380, 26 + rnd() * 18), lm);
      lp.rotation.x = -Math.PI / 2; lp.rotation.z = rnd() * TAU;
      lp.position.set(lx0, ns.terrainHeight(lx0, lz0) + 4, lz0); lp.doubleSided = true; group.add(lp);
      sc.billboards.push({ mat: lm, baseOp: 0.22 + rnd() * 0.12, phase: rnd() * TAU });
    }
  }

  function buildForestScenery(env, group, sc, rnd) {
    var th = theme, i, k;
    var trunkGeo = new THREE.CylinderGeometry(0.55, 1.0, 1, 7);
    var trunkMats = [
      new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.25), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.7), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.armor, 0.95), fog: false })
    ];
    var leafGeo = new THREE.SphereGeometry(1, 9, 7);
    var leafMats = [
      new THREE.MeshBasicMaterial({ color: shade(th.secondary, 0.85), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.primary, 0.62), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.accent, 0.52), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.fog, 1.55), fog: false })
    ];
    // Ancient canopy trees: tapered trunks, buttress roots, layered crowns, hanging glow vines.
    var spots = scatterSpots(rnd, 40, 260, 2860, 150, 190, 900);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z) - 6;
      var h = 420 + rnd() * 520, r = 46 + rnd() * 54;
      var trunk = new THREE.Mesh(trunkGeo, trunkMats[i % 3]);
      trunk.position.set(x, baseY + h * 0.5, z); trunk.scale.set(r, h, r * (0.88 + rnd() * 0.24));
      trunk.rotation.y = rnd() * TAU; trunk.rotation.z = (rnd() - 0.5) * 0.07; trunk.doubleSided = true; group.add(trunk);
      for (k = 0; k < 3; k++) {
        var ra = rnd() * TAU, root = new THREE.Mesh(trunkGeo, trunkMats[(i + 1) % 3]);
        root.position.set(x + Math.cos(ra) * r * 0.85, baseY + 34, z + Math.sin(ra) * r * 0.85);
        root.scale.set(r * 0.34, 90, r * 0.34); root.rotation.z = Math.cos(ra) * 0.5; root.rotation.x = -Math.sin(ra) * 0.5; root.doubleSided = true; group.add(root);
      }
      var lobes = 4 + Math.floor(rnd() * 4);
      for (k = 0; k < lobes; k++) {
        var langle = (k / lobes) * TAU + rnd() * 0.6, lr = (k === 0 ? 0 : r * (1.1 + rnd() * 1.5));
        var lobe = new THREE.Mesh(leafGeo, leafMats[(i + k) % 4]);
        lobe.position.set(x + Math.cos(langle) * lr, baseY + h + 20 + rnd() * 90 - (k === 0 ? 0 : 36), z + Math.sin(langle) * lr);
        var ls = r * (2.1 + rnd() * 1.8);
        lobe.scale.set(ls, ls * (0.52 + rnd() * 0.25), ls); lobe.rotation.y = rnd() * TAU; lobe.doubleSided = true; group.add(lobe);
      }
      if (i % 2 === 0) {
        var vineMat = glowMat(th.accent, 0.5, true);
        for (k = 0; k < 3; k++) {
          var vangle = rnd() * TAU, vr = r * (1.2 + rnd() * 1.2), vlen = 120 + rnd() * 200;
          var vine = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 0.8, 1, 5), vineMat);
          vine.position.set(x + Math.cos(vangle) * vr, baseY + h - vlen * 0.5 + 30, z + Math.sin(vangle) * vr);
          vine.scale.set(3.4, vlen, 3.4); vine.doubleSided = true; group.add(vine);
          sc.ribbons.push({ pivot: vine, mat: vineMat, baseOp: 0.34, phase: rnd() * TAU, speed: 0.0026, plume: true });
        }
      }
      if (i % 3 === 0) addRing(group, sc, x, baseY + 26, z, r * 1.7, 4.2, 0.06, 0.05, i % 2 ? th.accent : th.warn, 0.55, 0.004 + rnd() * 0.005, 4);
    }
    // Giant bioluminescent mushrooms on the forest floor.
    var capGeo = new THREE.SphereGeometry(1, 10, 6, 0, TAU, 0, Math.PI * 0.55);
    var capMat = glowMat(th.accent, 0.62, false);
    var stemMat = new THREE.MeshBasicMaterial({ color: shade(th.edge, 0.62), fog: false });
    var sporeGeo = new THREE.OctahedronGeometry(1, 0);
    for (i = 0; i < 26; i++) {
      var ma = rnd() * TAU, mr = 380 + rnd() * 2360, mx = Math.cos(ma) * mr, mz = Math.sin(ma) * mr;
      if (!clearOfRoad(mx, mz, 120)) continue;
      var my = ns.terrainHeight(mx, mz), mh = 60 + rnd() * 120, mcap = 28 + rnd() * 46;
      var stem = new THREE.Mesh(trunkGeo, stemMat);
      stem.position.set(mx, my + mh * 0.5, mz); stem.scale.set(mcap * 0.24, mh, mcap * 0.24); stem.doubleSided = true; group.add(stem);
      var cap = new THREE.Mesh(capGeo, capMat);
      cap.position.set(mx, my + mh - 4, mz); cap.scale.set(mcap, mcap * 0.62, mcap); cap.doubleSided = true; group.add(cap);
      addFloater(group, sc, sporeGeo, glowMat(th.warn, 0.8, true), mx, my + mh + mcap * 0.6, mz, 3.4, 5.2, 3.4, 0.01, 6 + rnd() * 6);
    }
  }

  function buildDesertScenery(env, group, sc, rnd) {
    var th = theme, i, k;
    // Layered sandstone mesas (three stacked, shrinking strata).
    var mesaGeo = new THREE.CylinderGeometry(1, 1.14, 1, 9);
    var strataMats = [
      new THREE.MeshBasicMaterial({ color: shade(th.warn, 0.62), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.armor, 1.55), fog: false }),
      new THREE.MeshBasicMaterial({ color: shade(th.warn, 0.82), fog: false })
    ];
    var spots = scatterSpots(rnd, 22, 420, 2820, 190, 260, 2400);
    for (i = 0; i < spots.length; i++) {
      var x = spots[i].x, z = spots[i].z, baseY = ns.terrainHeight(x, z) - 10;
      var mh = 130 + rnd() * 300, mr = 80 + rnd() * 140;
      for (k = 0; k < 3; k++) {
        var layer = new THREE.Mesh(mesaGeo, strataMats[(i + k) % 3]);
        var lr = mr * (1 - k * 0.22), lh = mh * (k === 0 ? 0.56 : (k === 1 ? 0.30 : 0.16));
        var ly = baseY + (k === 0 ? lh * 0.5 : (k === 1 ? mh * 0.56 + lh * 0.5 : mh * 0.86 + lh * 0.5));
        layer.position.set(x + (k ? (rnd() - 0.5) * mr * 0.5 : 0), ly, z + (k ? (rnd() - 0.5) * mr * 0.5 : 0));
        layer.scale.set(lr, lh, lr * (0.78 + rnd() * 0.3)); layer.rotation.y = rnd() * TAU; layer.doubleSided = true; group.add(layer);
      }
    }
    // Sun-bleached obelisks (alternating with ruined colonnades).
    var obGeo = new THREE.CylinderGeometry(0.62, 1.0, 1, 4);
    var obMat = new THREE.MeshBasicMaterial({ color: shade(th.edge, 0.78), fog: false });
    var obMat2 = new THREE.MeshBasicMaterial({ color: shade(th.warn, 0.9), fog: false });
    var colGeo = new THREE.CylinderGeometry(1, 1.12, 1, 9);
    var pillars = scatterSpots(rnd, 34, 360, 2820, 130, 110, 2600);
    for (i = 0; i < pillars.length; i++) {
      x = pillars[i].x; z = pillars[i].z;
      if (i % 2 === 0) {
        var oh = 150 + Math.floor(rnd() * 3) * 55 + rnd() * 30, ow = 22 + rnd() * 16;
        var ob = new THREE.Mesh(obGeo, obMat);
        ob.position.set(x, ns.terrainHeight(x, z) + oh * 0.5 - 4, z); ob.scale.set(ow, oh, ow); ob.rotation.y = rnd() * TAU; ob.doubleSided = true; group.add(ob);
        var tip = new THREE.Mesh(new THREE.OctahedronGeometry(1, 0), glowMat(th.secondary, 0.8, true));
        tip.position.set(x, ns.terrainHeight(x, z) + oh + 10, z); tip.scale.set(ow * 0.62, ow * 1.1, ow * 0.62); tip.doubleSided = true; group.add(tip);
        sc.floaters.push({ mesh: tip, baseY: tip.position.y, phase: rnd() * TAU, spin: 0.004 + rnd() * 0.004, bob: 5 });
      } else {
        var ch = 90 + rnd() * 130, cr = 20 + rnd() * 12;
        for (k = 0; k < 3; k++) {
          var col = new THREE.Mesh(colGeo, k === 1 ? strataMats[0] : obMat2);
          var cxx = x + Math.cos(k * 2.1) * 64, czz = z + Math.sin(k * 2.1) * 64;
          var chh = ch * (k === 1 ? 0.62 : 1);
          col.position.set(cxx, ns.terrainHeight(cxx, czz) + chh * 0.5 - 4, czz);
          col.scale.set(cr, chh, cr); col.doubleSided = true; group.add(col);
        }
      }
    }
    // Wind-carved rock arches spanning the dunes.
    var archGeo = new THREE.TorusGeometry(1, 0.16, 6, 22, Math.PI);
    var archMat = new THREE.MeshBasicMaterial({ color: shade(th.warn, 0.58), fog: false });
    for (i = 0; i < 8; i++) {
      var aa = rnd() * TAU, ar = 760 + rnd() * 1900, ax = Math.cos(aa) * ar, az = Math.sin(aa) * ar;
      if (!clearOfRoad(ax, az, 200)) continue;
      var arch = new THREE.Mesh(archGeo, archMat);
      arch.position.set(ax, ns.terrainHeight(ax, az) - 4, az); arch.scale.set(120 + rnd() * 90, 110 + rnd() * 70, 120 + rnd() * 90);
      arch.rotation.y = rnd() * TAU; arch.doubleSided = true; group.add(arch);
    }
    // Drifting dust devils.
    for (i = 0; i < 9; i++) {
      var da = rnd() * TAU, dr = 500 + rnd() * 2000, dx2 = Math.cos(da) * dr, dz2 = Math.sin(da) * dr;
      var dm = glowMat(th.warn, 0.20, true);
      var devil = new THREE.Mesh(coneGeometry(1, 1, 10), dm);
      devil.position.set(dx2, ns.terrainHeight(dx2, dz2) + 110, dz2);
      devil.scale.set(60 + rnd() * 40, 240 + rnd() * 140, 60 + rnd() * 40); devil.doubleSided = true; group.add(devil);
      sc.floaters.push({ mesh: devil, baseY: devil.position.y, phase: rnd() * TAU, spin: 0.02 + rnd() * 0.02, bob: 8 });
    }
  }

  function buildAtmosphere(env, group, sc, rnd) {
    var th = theme, i;
    var orbGeo = new THREE.SphereGeometry(1, 8, 6);
    var orbCols = [th.primary, th.accent, th.warn];
    for (i = 0; i < 32; i++) {
      var a = rnd() * TAU, rad = 240 + rnd() * 2600;
      var x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      var mat = glowMat(orbCols[i % 3], 0.78, true), r = 4.5 + rnd() * 7;
      var mesh = new THREE.Mesh(orbGeo, mat);
      var baseY = ns.terrainHeight(x, z) + 110 + rnd() * 520;
      mesh.position.set(x, baseY, z); mesh.scale.set(r, r, r); mesh.frustumCulled = false;
      group.add(mesh);
      sc.orbs.push({ mesh: mesh, mat: mesh.material, baseY: baseY, baseOp: 0.45 + rnd() * 0.35, phase: rnd() * TAU, drift: 0.3 + rnd() * 0.8 });
    }
  }

  function makeScenery(env) {
    var rnd = seeded(pack.order * 4201 + 77);
    var sc = { towers: [], beacons: [], floaters: [], orbs: [], rings: [], ribbons: [], billboards: [] };
    var group = new THREE.Object3D(); group.name = 'trackpack:scenery';
    env.scene.add(group);
    var back = theme.backdrop;
    // Tower skylines belong to the urban worlds only (cosmos / cyber + legacy names).
    var cityWorld = (back === 'aurora' || back === 'magma' || back === 'neon' || back === 'crystal' || back === 'solar' || back === 'cosmos' || back === 'cyber');
    if (cityWorld) buildTowers(env, group, sc, rnd);
    if (back === 'aurora' || back === 'cosmos') buildAuroraLandmarks(env, group, sc, rnd);
    else if (back === 'magma') buildMagmaLandmarks(env, group, sc, rnd);
    else if (back === 'volcano') buildVolcanoScenery(env, group, sc, rnd);
    else if (back === 'neon' || back === 'cyber') buildNeonLandmarks(env, group, sc, rnd);
    else if (back === 'crystal') buildCryoLandmarks(env, group, sc, rnd);
    else if (back === 'solar') buildSolarLandmarks(env, group, sc, rnd);
    else if (back === 'forest') buildForestScenery(env, group, sc, rnd);
    else if (back === 'desert') buildDesertScenery(env, group, sc, rnd);
    buildAtmosphere(env, group, sc, rnd);
    return sc;
  }

  /* ------------------------------------------------------------------ *
   * v9 signature mechanics — visuals + per-frame gameplay rules
   *   boostPads        : thermal vents (magma)      -> applyOverBoost
   *   hazards          : sand pits (solar)          -> speed drag outside line
   *   pulseGates       : checkpoint pulse (neon)    -> one surge per gate / lap
   *   driftOvercharge  : drift physics override (cryo)
   * ------------------------------------------------------------------ */

  var _boostTexCache = null, _hazardTexCache = null;
  function boostTexture(th) {
    if (_boostTexCache) return _boostTexCache;
    var W = 128, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    // u = across the pad, v = along travel. Two forward chevrons per tile.
    var bg = g.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0, rgba(th.primary, 0.12)); bg.addColorStop(0.5, rgba(th.warn, 0.30)); bg.addColorStop(1, rgba(th.primary, 0.12));
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.fillStyle = rgba(th.warn, 0.9); g.fillRect(0, 0, 5, H); g.fillRect(W - 5, 0, 5, H);
    g.fillStyle = rgba(th.primary, 0.55); g.fillRect(5, 0, 3, H); g.fillRect(W - 8, 0, 3, H);
    for (var k = 0; k < 2; k++) {
      var y = 64 + k * 128;
      g.strokeStyle = rgba(0xfff3d6, 0.95); g.lineWidth = 15; g.lineJoin = 'miter'; g.lineCap = 'butt';
      g.shadowColor = hex(th.warn); g.shadowBlur = 16;
      g.beginPath(); g.moveTo(20, y + 46); g.lineTo(W / 2, y - 22); g.lineTo(W - 20, y + 46); g.stroke();
    }
    g.shadowBlur = 0;
    _boostTexCache = canvasTexture(c, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
    return _boostTexCache;
  }

  function hazardTexture(th) {
    if (_hazardTexCache) return _hazardTexCache;
    var S = 256, c = document.createElement('canvas'); c.width = S; c.height = S;
    var g = c.getContext('2d');
    g.clearRect(0, 0, S, S);
    g.save(); g.translate(S / 2, S / 2);
    var bg = g.createRadialGradient(0, 0, 8, 0, 0, S * 0.48);
    bg.addColorStop(0, 'rgba(16,8,3,0.97)'); bg.addColorStop(0.42, rgba(th.armor, 0.9));
    bg.addColorStop(0.82, rgba(th.warn, 0.74)); bg.addColorStop(1, rgba(th.warn, 0));
    g.fillStyle = bg; g.beginPath(); g.arc(0, 0, S * 0.48, 0, TAU); g.fill();
    // Funnel swirl arms spiralling into the pit.
    for (var a = 0; a < 5; a++) {
      g.strokeStyle = rgba(a % 2 ? th.secondary : th.edge, 0.55); g.lineWidth = 4; g.lineCap = 'round';
      g.beginPath();
      for (var t = 0; t <= 30; t++) {
        var ang = a * TAU / 5 + t * 0.13, rr = 8 + t * (S * 0.0145);
        var px = Math.cos(ang) * rr, py = Math.sin(ang) * rr;
        if (t === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.stroke();
    }
    g.restore();
    var tex = new THREE.Texture(c); tex.needsUpdate = true;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
    // three r50 textures have no `.center`, so the swirl is spun by rotating the
    // quad's UVs in place (see updateWorld) instead of `texture.rotation`.
    _hazardTexCache = tex;
    return _hazardTexCache;
  }

  /** Live UV objects of a quad geometry, so they can be animated in place. */
  function quadUvs(geo) {
    var out = [], f, k, v, face;
    for (f = 0; f < geo.faceVertexUvs.length; f++) {
      for (k = 0; k < geo.faceVertexUvs[f].length; k++) {
        face = geo.faceVertexUvs[f][k];
        for (v = 0; v < face.length; v++) out.push(face[v]);
      }
    }
    return out;
  }

  /** Ground-hugging quad aligned to a pack data frame {x,z,tx,tz,rx,rz}. */
  function quadOnDeck(o, length, width, lift, tex, name, opts) {
    var y = deckAt(opts.heightData, opts.maps, o.x, o.z) + lift;
    var hl = length * 0.5, hw = width * 0.5;
    var geo = new THREE.Geometry();
    geo.faceVertexUvs = [[]];
    var corners = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]];
    for (var i = 0; i < 4; i++) {
      var a = corners[i][0], b = corners[i][1];
      geo.vertices.push(new THREE.Vector3(o.x + o.tx * a + o.rx * b, y, o.z + o.tz * a + o.rz * b));
    }
    geo.faces.push(new THREE.Face3(0, 1, 2)); geo.faces.push(new THREE.Face3(0, 2, 3));
    // u across the width (0..1), v along the length (0 rear .. 1 front).
    geo.faceVertexUvs[0].push([new THREE.UV(0, 0), new THREE.UV(1, 0), new THREE.UV(1, 1)]);
    geo.faceVertexUvs[0].push([new THREE.UV(0, 0), new THREE.UV(1, 1), new THREE.UV(0, 1)]);
    geo.computeFaceNormals();
    var mat = new THREE.MeshBasicMaterial({
      map: tex, color: 0xffffff, transparent: true, opacity: opts.opacity == null ? 0.95 : opts.opacity,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: false, fog: false, side: THREE.DoubleSide
    });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.doubleSided = true; mesh.frustumCulled = false; mesh.name = name; mesh.renderOrder = 2;
    opts.scene.add(mesh);
    return { mesh: mesh, mat: mat, y: y };
  }

  /**
   * Guarantee a local frame {tx,tz,rx,rz} on a mechanic descriptor. Packs built
   * before v8.1 (and hand-written ones) may omit it; without a frame the hit /
   * crossing tests below would evaluate to NaN and the mechanic could never
   * fire, so derive the tangent from the nearest route segment instead.
   */
  function ensureFrame(o) {
    if (!o) return o;
    if (isFinite(o.tx) && isFinite(o.tz) && isFinite(o.rx) && isFinite(o.rz)) return o;
    var route = (pack && pack.route) || [], best = 0, bestD = Infinity, i, d;
    for (i = 0; i < route.length; i++) {
      d = Math.hypot(Number(route[i][0]) - o.x, Number(route[i][1]) - o.z);
      if (d < bestD) { bestD = d; best = i; }
    }
    var a = route[best] || [o.x, o.z - 1], b = route[(best + 1) % route.length] || [o.x, o.z + 1];
    var tx = Number(b[0]) - Number(a[0]), tz = Number(b[1]) - Number(a[1]), len = Math.hypot(tx, tz) || 1;
    o.tx = tx / len; o.tz = tz / len;
    o.rx = -o.tz; o.rz = o.tx;
    return o;
  }

  function buildMechanics(env, heightData, maps, tp) {
    var mech = {
      pads: [], hazards: [], gates: [], rings: [], physics: pack.physics || null,
      stats: { vents: 0, pits: 0, pulses: 0 }, padHits: 0, hazardActive: false,
      boostTex: null, hazardTex: null
    };
    var i, scene = env.scene;
    // --- boost pads (thermal vents)
    var pads = pack.boosts || [];
    if (pads.length) {
      var btex = boostTexture(theme);
      btex.repeat.set(1, 2);
      mech.boostTex = btex;
      for (i = 0; i < pads.length; i++) {
        var pd = ensureFrame(pads[i]);
        var q = quadOnDeck(pd, pd.length, pd.halfWidth * 2, 0.36, btex, 'trackpack:boost:' + pd.id,
          { scene: scene, heightData: heightData, maps: maps, additive: true, opacity: 0.9 });
        var entry = { data: pd, mesh: q.mesh, mat: q.mat, cooldown: 0, flash: 0, phase: i * 0.8 };
        mech.pads.push(entry); tp.boosts.push(entry);
      }
    }
    // --- sand pits (hazards)
    var hzs = pack.hazards || [];
    if (hzs.length) {
      var htex = hazardTexture(theme);
      mech.hazardTex = htex;
      for (i = 0; i < hzs.length; i++) {
        var hd = ensureFrame(hzs[i]);
        var qh = quadOnDeck(hd, hd.length + 8, hd.halfWidth * 2 + 14, 0.32, htex, 'trackpack:hazard:' + hd.id,
          { scene: scene, heightData: heightData, maps: maps, additive: false, opacity: 0.92 });
        var hentry = { data: hd, mesh: qh.mesh, mat: qh.mat, active: 0, phase: i * 1.1, spin: 0, uvs: quadUvs(qh.mesh.geometry) };
        mech.hazards.push(hentry); tp.hazards.push(hentry);
      }
    }
    // --- pulse gates: checkpoint rings that flare when they fire
    var pgs = pack.pulseGates || [];
    for (i = 0; i < pgs.length; i++) {
      var pg = ensureFrame(pgs[i]);
      var py = deckAt(heightData, maps, pg.x, pg.z);
      var ringMat = new THREE.MeshBasicMaterial({ color: pg.color, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
      var ring = new THREE.Mesh(new THREE.TorusGeometry(pack.halfWidth + 4.2, 1.5, 8, 44), ringMat);
      ring.position.set(pg.x, py + 4.4, pg.z); ring.rotation.y = Math.atan2(pg.tx, pg.tz);
      ring.doubleSided = true; ring.frustumCulled = false; ring.name = 'trackpack:pulse:' + pg.id;
      scene.add(ring);
      var haloMat = new THREE.MeshBasicMaterial({ color: pg.color, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
      var halo = new THREE.Mesh(new THREE.TorusGeometry(pack.halfWidth + 9.2, 0.5, 6, 44), haloMat);
      halo.position.copy(ring.position); halo.rotation.copy(ring.rotation); halo.doubleSided = true; halo.frustumCulled = false;
      scene.add(halo);
      var gentry = { data: pg, armed: true, cooldown: 0, flash: 0, prevSide: 0, phase: i * 1.3, ring: ring, halo: halo, mat: ringMat, haloMat: haloMat };
      mech.gates.push(gentry); mech.rings.push(gentry); tp.pulseRings.push(gentry);
    }
    return mech;
  }

  /** Local frame coordinates of a world point in a pack data frame {x,z,tx,tz,rx,rz}. */
  ns.objAlongLat = function (o, x, z) {
    var dx = x - o.x, dz = z - o.z;
    return { along: dx * o.tx + dz * o.tz, lat: dx * o.rx + dz * o.rz, dx: dx, dz: dz };
  };

  /**
   * Per-frame signature-mechanic rules. `dt` is in 60 Hz frames (1 = 16.6 ms),
   * the same unit as ShipControls.applyOverBoost's holdFrames.
   */
  ns.updateMechanics = function (tp, shipControls, dt) {
    if (!tp || !pack || !shipControls) return null;
    var mech = tp.mechanics;
    if (!mech) return null;
    var dtf = dt > 0 ? dt : 1, i;
    // Track-specific drift physics override (cryo: overcharged drift gauge).
    var phys = mech.physics;
    if (phys) {
      if (phys.driftChargeRate != null) shipControls.driftChargeRate = phys.driftChargeRate;
      if (phys.driftMinCharge != null) shipControls.driftMinCharge = phys.driftMinCharge;
    }
    var pos = shipControls.dummy && shipControls.dummy.position;
    if (!pos || !shipControls.active) return null;
    var x = pos.x, z = pos.z, out = { pad: null, hazard: false, gate: null };
    // --- thermal vents: entering a pad fires the surge and starts its 2 s cooldown
    for (i = 0; i < mech.pads.length; i++) {
      var p = mech.pads[i];
      if (p.cooldown > 0) p.cooldown = Math.max(0, p.cooldown - dtf);
      if (p.flash > 0) p.flash = Math.max(0, p.flash - dtf);
      if (p.cooldown > 0) continue;
      var lp = ns.objAlongLat(p.data, x, z);
      if (Math.abs(lp.along) <= p.data.length * 0.5 && Math.abs(lp.lat) <= p.data.halfWidth && shipControls.speed > 0.25) {
        shipControls.applyOverBoost(p.data.strength, p.data.holdFrames, 'vent');
        p.cooldown = 120; p.flash = 14; mech.padHits++; mech.stats.vents++;
        if (root.bkcore && bkcore.Audio && bkcore.Audio.play) bkcore.Audio.play('boost');
        out.pad = p;
      }
    }
    // --- sand pits: drag speed down to the retained floor while inside
    var inHazard = false;
    for (i = 0; i < mech.hazards.length; i++) {
      var hz = mech.hazards[i];
      var lh = ns.objAlongLat(hz.data, x, z);
      var inside = Math.abs(lh.along) <= hz.data.length * 0.5 && Math.abs(lh.lat) <= hz.data.halfWidth;
      hz.active = inside ? 1 : Math.max(0, hz.active - 0.06 * dtf);
      if (inside) {
        inHazard = true;
        shipControls.speed = Math.max(hz.data.minSpeed, shipControls.speed - hz.data.drag * dtf / 60);
      }
    }
    if (inHazard && !mech.hazardActive) mech.stats.pits++;
    mech.hazardActive = inHazard;
    out.hazard = inHazard;
    // --- pulse gates: one forward plane crossing per gate per lap fires a surge
    for (i = 0; i < mech.gates.length; i++) {
      var g = mech.gates[i], gd = g.data;
      if (g.cooldown > 0) g.cooldown = Math.max(0, g.cooldown - dtf);
      if (g.flash > 0) g.flash = Math.max(0, g.flash - dtf);
      var gx = x - gd.x, gz = z - gd.z;
      var s = gx * gd.tx + gz * gd.tz, lat = gx * gd.rx + gz * gd.rz;
      if (s < -2.5) g.armed = true;
      if (g.armed && g.prevSide < 0 && s >= 0 && s < 14 && Math.abs(lat) <= pack.halfWidth + 12 && g.cooldown <= 0 && shipControls.speed > 0.4) {
        shipControls.applyOverBoost(gd.amount, gd.holdFrames, 'pulse-gate');
        g.armed = false; g.cooldown = 300; g.flash = 22; mech.stats.pulses++;
        if (root.bkcore && bkcore.Audio && bkcore.Audio.play) bkcore.Audio.play('boost');
        out.gate = g;
      }
      g.prevSide = s;
    }
    return out;
  };

  /* ------------------------------------------------------------------ *
   * Public build/update entry points
   * ------------------------------------------------------------------ */

  ns.buildWorld = function (env) {
    if (!pack || typeof THREE === 'undefined') return null;
    var state = { arrows: [], barriers: [], road: null, sky: null, ground: null, scenery: null, boosts: [], hazards: [], pulseRings: [], mechanics: null, time: 0 };
    state.sky = buildSky(env);
    state.ground = ns.buildGround(env);
    state.road = ns.buildRoad(env);
    var heightData = env.heightData, maps = env.maps;
    state.arrows = ns.buildArrows(env, heightData, maps);
    state.barriers = ns.buildBarriers(env, heightData, maps);
    state.scenery = makeScenery(env);
    state.mechanics = buildMechanics(env, heightData, maps, state);
    return state;
  };

  ns.updateWorld = function (state, time, dt) {
    if (!state) return;
    state.time = time;
    var i;
    for (i = 0; i < state.arrows.length; i++) {
      var a = state.arrows[i];
      var pulse = 0.82 + 0.18 * Math.sin(time * 0.052 + a.phase);
      a.mat.opacity = a.baseOpacity * pulse;
      if (a.kind === 'jump') {
        var sc = 1 + 0.035 * Math.sin(time * 0.09 + a.phase);
        a.mesh.scale.set(sc, sc, sc);
      }
    }
    for (i = 0; i < state.barriers.length; i++) {
      var b = state.barriers[i];
      b.topMat.opacity = 0.74 + 0.24 * Math.sin(time * 0.08 + b.phase);
      for (var k = 0; k < b.beacons.length; k++) {
        var bs = 1.0 + 0.22 * Math.sin(time * 0.1 + b.phase + k * 1.4);
        b.beacons[k].scale.set(bs, 1.25 * bs, bs);
        b.beacons[k].rotation.y = time * 0.035 + k;
      }
    }
    // v9 signature mechanics visuals.
    var mech = state.mechanics;
    if (mech) {
      if (mech.boostTex) mech.boostTex.offset.y -= dt * 0.055;
      var bi, bh, ui, u0, v0, cs, sn;
      for (bi = 0; bi < state.hazards.length; bi++) {
        bh = state.hazards[bi];
        // Spin the sand-pit swirl by rotating its UVs around the quad centre.
        if (bh.uvs && bh.uvs.length) {
          bh.spin += dt * 0.006;
          cs = Math.cos(bh.spin); sn = Math.sin(bh.spin);
          for (ui = 0; ui < bh.uvs.length; ui++) {
            u0 = bh.uvs[ui].u - 0.5; v0 = bh.uvs[ui].v - 0.5;
            bh.uvs[ui].u = 0.5 + u0 * cs - v0 * sn;
            bh.uvs[ui].v = 0.5 + u0 * sn + v0 * cs;
          }
          bh.mesh.geometry.uvsNeedUpdate = true;
        }
      }
      for (bi = 0; bi < state.boosts.length; bi++) {
        bh = state.boosts[bi];
        if (bh.cooldown > 0) bh.mat.opacity = 0.34 + 0.10 * Math.sin(time * 0.05 + bh.phase);
        else bh.mat.opacity = 0.74 + 0.20 * Math.sin(time * 0.085 + bh.phase) + (bh.flash > 0 ? 0.05 * bh.flash : 0);
      }
      for (bi = 0; bi < state.hazards.length; bi++) {
        bh = state.hazards[bi];
        bh.mat.opacity = 0.82 + 0.10 * Math.sin(time * 0.04 + bh.phase) + bh.active * 0.08;
      }
      for (bi = 0; bi < state.pulseRings.length; bi++) {
        bh = state.pulseRings[bi];
        var fl = bh.flash > 0 ? bh.flash / 22 : 0;
        bh.mat.opacity = Math.min(1, 0.66 + 0.24 * Math.sin(time * 0.055 + bh.phase) + 0.6 * fl);
        bh.haloMat.opacity = Math.min(1, 0.28 + 0.16 * Math.sin(time * 0.04 + bh.phase) + 0.5 * fl);
        var rs = 1 + 0.022 * Math.sin(time * 0.05 + bh.phase) + 0.07 * fl;
        bh.ring.scale.set(rs, rs, 1); bh.halo.scale.set(rs, rs, 1);
      }
    }
    var sc = state.scenery, j, s;
    if (sc) {
      for (j = 0; j < sc.beacons.length; j++) {
        s = sc.beacons[j];
        var pb = 0.84 + 0.16 * Math.sin(time * 0.05 + s.phase);
        s.mesh.scale.x = s.mesh.scale.z = s.scale * pb;
        s.mesh.rotation.y = time * 0.012 + s.phase;
      }
      for (j = 0; j < sc.orbs.length; j++) {
        s = sc.orbs[j];
        s.mesh.position.y = s.baseY + Math.sin(time * 0.018 + s.phase) * 16 * s.drift;
        s.mat.opacity = s.baseOp * (0.62 + 0.38 * Math.sin(time * 0.03 + s.phase));
        s.mesh.rotation.y += dt * 0.005;
      }
      for (j = 0; j < sc.floaters.length; j++) {
        s = sc.floaters[j];
        s.mesh.position.y = s.baseY + Math.sin(time * 0.022 + s.phase) * s.bob;
        s.mesh.rotation.y += dt * s.spin;
      }
      for (j = 0; j < sc.rings.length; j++) {
        s = sc.rings[j];
        s.pivot.position.y = s.baseY + Math.sin(time * 0.012 + s.phase) * s.bob;
        s.pivot.rotation.y += dt * s.spin;
        s.mat.opacity = s.baseOp * (0.74 + 0.26 * Math.sin(time * 0.035 + s.phase));
      }
      for (j = 0; j < sc.ribbons.length; j++) {
        s = sc.ribbons[j];
        s.pivot.rotation.y += dt * s.speed;
        s.mat.opacity = s.baseOp * (0.68 + 0.32 * Math.sin(time * 0.022 + s.phase));
      }
      for (j = 0; j < sc.billboards.length; j++) {
        s = sc.billboards[j];
        s.mat.opacity = s.baseOp * (0.8 + 0.2 * Math.sin(time * 0.055 + s.phase));
      }
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);

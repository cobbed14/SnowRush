/*
 * HexRush · Aurora Vertigo upgrade layer (original project code).
 *
 * Wraps the vendored HexGL Cityscape without rewriting its renderer:
 *   1. reshapes the height map + Cityscape mesh into larger ridges, a trough and
 *      banked elevation changes;
 *   2. v5: narrow-bridge shortcut paving/meshes are retired. The legacy
 *      prepareShortcuts/deck helpers below are kept only as v3 reference and
 *      are never invoked; optional MAGLEAP ramps live in hexrush-jumps.js and
 *      visible wide shoulders in hexrush-runway.js;
 *   3. adds an original Feisar Aero Kit, energy gates, aurora curtains, a ringed
 *      planet, stars, holo signs and drift trails.
 */
(function () {
  'use strict';

  var bkcore = window.bkcore = window.bkcore || {};
  bkcore.hexgl = bkcore.hexgl || {};
  var DATA = window.HEXRUSH_CIRCUIT || null;
  var TAU = Math.PI * 2;
  var initialised = false;
  var arenaState = null;

  // v8: when a prebaked track pack is active (?track=...) it owns the terrain,
  // road, sky, arrows, barriers and lighting palette; the legacy Aurora mesh
  // dressing below is skipped so nothing from the old circuit bleeds through.
  function activePack() {
    var p = window.HEXRUSH_ACTIVE_TRACK;
    // v9 circuit 01 is the original v7 AURORA VERTIGO: it must run the legacy
    // pipeline (its own maps, jumps, dividers, sky and runway), so the pack
    // layer stays inactive even though the pack metadata (name/theme) is loaded.
    if (p && p.legacy && p.legacy.runtime === 'legacy-v7-pipeline') return null;
    return (p && p.theme && p.route) ? p : null;
  }

  function hexToRgb(n) { return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function smooth(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ------------------------------------------------------------------ *
   * Track physics maps: little-endian 24-bit height + RGB collision canvas
   * ------------------------------------------------------------------ */

  function decodeHeight(data, i) {
    return data[i] + data[i + 1] * 255 + data[i + 2] * 65025;
  }

  function encodeHeight(data, i, value) {
    var v = Math.max(0, Math.min(16777215, Math.round(value)));
    data[i] = v % 255;
    data[i + 1] = Math.floor(v / 255) % 255;
    data[i + 2] = Math.floor(v / 65025) % 255;
    data[i + 3] = 255;
  }

  function elevationDelta(x, z) {
    if (!DATA || !DATA.features) return 0;
    var d = 0;
    for (var i = 0; i < DATA.features.length; i++) {
      var f = DATA.features[i];
      var dx = (x - f.x) / f.rx;
      var dz = (z - f.z) / f.rz;
      d += f.amount * Math.exp(-(dx * dx + dz * dz));
    }
    return d;
  }

  function makeMaps(analyser, ctx) {
    var w = analyser.pixels.width;
    var h = analyser.pixels.height;
    var ratio = ctx.collisionPixelRatio || DATA.pixelRatio || 2048 / 6000;
    var originalRed = new Uint8Array(w * h);
    var i;
    for (i = 0; i < w * h; i++) originalRed[i] = analyser.pixels.data[i * 4];
    return { width: w, height: h, ratio: ratio, originalRed: originalRed };
  }

  function worldToPixel(x, z, map) {
    return {
      x: map.width / 2 + x * map.ratio,
      y: map.height / 2 + z * map.ratio
    };
  }

  function pixelIndex(x, z, map) {
    var px = Math.round(worldToPixel(x, z, map).x);
    var py = Math.round(worldToPixel(x, z, map).y);
    if (px < 0 || py < 0 || px >= map.width || py >= map.height) return -1;
    return py * map.width + px;
  }

  function meshHeightAt(heightData, map, x, z) {
    var idx = pixelIndex(x, z, map);
    if (idx < 0) return 400;
    var v = decodeHeight(heightData, idx * 4);
    return v < 16777 ? v / 10 - 1 : 400;
  }

  /* ------------------------------------------------------------------ *
 * Legacy v3 shortcut helpers (reference only — NOT called since v5)
   * ------------------------------------------------------------------ */

  function bezier(sc, t) {
    var a = 1 - t;
    return {
      x: a * a * sc.entry[0] + 2 * a * t * sc.control[0] + t * t * sc.exit[0],
      z: a * a * sc.entry[1] + 2 * a * t * sc.control[1] + t * t * sc.exit[1]
    };
  }

  function bezierTangent(sc, t) {
    var a = 1 - t;
    var x = 2 * a * (sc.control[0] - sc.entry[0]) + 2 * t * (sc.exit[0] - sc.control[0]);
    var z = 2 * a * (sc.control[1] - sc.entry[1]) + 2 * t * (sc.exit[1] - sc.control[1]);
    var l = Math.sqrt(x * x + z * z) || 1;
    return { x: x / l, z: z / l };
  }

  function shortcutWidth(sc, t) {
    // A needle-thin throat for the first few metres, then widening into a
    // usable but still much narrower-than-Cityscape bridge.
    return lerp(sc.throat, sc.width, smooth(0.025, 0.20, t));
  }

  function prepareShortcuts(ctx, maps, heightData) {
    var collision = ctx.track.analyser.pixels.data;
    var width = maps.width;
    var height = maps.height;
    var result = [];
    var scIndex;

    for (scIndex = 0; scIndex < DATA.shortcuts.length; scIndex++) {
      var sc = DATA.shortcuts[scIndex];
      var samples = 360;
      var firstOff = 1;
      var lastOff = 0;
      var i, t;
      for (i = 0; i <= samples; i++) {
        t = i / samples;
        var p = bezier(sc, t);
        var pi = pixelIndex(p.x, p.z, maps);
        var red = pi >= 0 ? maps.originalRed[pi] : 0;
        if (red < 250) {
          if (t < firstOff) firstOff = t;
          if (t > lastOff) lastOff = t;
        }
      }
      var p0 = bezier(sc, firstOff);
      var p1 = bezier(sc, lastOff);
      var h0 = meshHeightAt(heightData, maps, p0.x, p0.z);
      var h1 = meshHeightAt(heightData, maps, p1.x, p1.z);
      var item = {
        def: sc,
        tLeave: firstOff,
        tMerge: lastOff,
        h0: h0,
        h1: h1,
        samples: 112,
        // width interpolation is sampled for render geometry as well
        world: []
      };
      for (i = 0; i <= item.samples; i++) {
        t = i / item.samples;
        var pt = bezier(sc, t);
        var tangent = bezierTangent(sc, t);
        var main = meshHeightAt(heightData, maps, pt.x, pt.z);
        var y;
        if (t <= item.tLeave || t >= item.tMerge) {
          y = main;
        } else {
          var u = (t - item.tLeave) / Math.max(0.0001, item.tMerge - item.tLeave);
          y = lerp(h0, h1, u) + sc.bump * Math.sin(Math.PI * u);
        }
        item.world.push({ x: pt.x, z: pt.z, y: y, tx: tangent.x, tz: tangent.z, w: shortcutWidth(sc, t), t: t });
      }
      result.push(item);
    }

    // Paint after all anchor heights have been sampled from the untouched map.
    for (scIndex = 0; scIndex < result.length; scIndex++) {
      var s = result[scIndex];
      var steps = 1100;
      for (i = 0; i <= steps; i++) {
        t = i / steps;
        var c = bezier(s.def, t);
        var pc = worldToPixel(c.x, c.z, maps);
        var radiusW = shortcutWidth(s.def, t) * 0.5;
        var r = radiusW * maps.ratio;
        var x0 = Math.max(0, Math.floor(pc.x - r));
        var x1 = Math.min(width - 1, Math.ceil(pc.x + r));
        var y0 = Math.max(0, Math.floor(pc.y - r));
        var y1 = Math.min(height - 1, Math.ceil(pc.y + r));
        var inside = t > s.tLeave && t < s.tMerge;
        var u = inside ? (t - s.tLeave) / Math.max(0.0001, s.tMerge - s.tLeave) : 0;
        var hw = inside ? lerp(s.h0, s.h1, u) + s.def.bump * Math.sin(Math.PI * u) : 0;
        for (var py = y0; py <= y1; py++) {
          for (var px = x0; px <= x1; px++) {
            var dx = px - pc.x;
            var dz = py - pc.y;
            if (dx * dx + dz * dz > r * r) continue;
            var idx = py * width + px;
            if (maps.originalRed[idx] >= 250) continue;
            collision[idx * 4] = 255;
            collision[idx * 4 + 1] = 255;
            collision[idx * 4 + 2] = 255;
            collision[idx * 4 + 3] = 255;
            if (inside) encodeHeight(heightData, idx * 4, (hw + 1) * 10);
          }
        }
      }
    }
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Geometry helpers
   * ------------------------------------------------------------------ */

  function ribbonGeometry(items, inset, extraWidth, yOffset, side, repeatV) {
    // side=0 -> solid deck; side=+1/-1 -> strip along that edge.
    var geo = new THREE.Geometry();
    geo.faceVertexUvs = repeatV ? [[]] : geo.faceVertexUvs;
    var n = items.length;
    for (var i = 0; i < n; i++) {
      var p = items[i];
      var rx = p.tz;
      var rz = -p.tx;
      var half = p.w * 0.5;
      var a, b;
      if (side === 0) {
        a = { x: p.x - rx * (half - inset), z: p.z - rz * (half - inset) };
        b = { x: p.x + rx * (half - inset), z: p.z + rz * (half - inset) };
      } else {
        var from = half + inset;
        var to = from + extraWidth;
        a = { x: p.x + rx * side * from, z: p.z + rz * side * from };
        b = { x: p.x + rx * side * to, z: p.z + rz * side * to };
      }
      geo.vertices.push(new THREE.Vector3(a.x, p.y + yOffset, a.z));
      geo.vertices.push(new THREE.Vector3(b.x, p.y + yOffset, b.z));
    }
    for (i = 0; i < n - 1; i++) {
      var a0 = i * 2, b0 = a0 + 1, a1 = a0 + 2, b1 = a0 + 3;
      if (side === 0) {
        geo.faces.push(new THREE.Face3(a0, b0, b1));
        geo.faces.push(new THREE.Face3(a0, b1, a1));
        if (repeatV) {
          var v0 = (i / (n - 1)) * repeatV;
          var v1 = ((i + 1) / (n - 1)) * repeatV;
          geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v0), new THREE.UV(1, v1)]);
          geo.faceVertexUvs[0].push([new THREE.UV(0, v0), new THREE.UV(1, v1), new THREE.UV(0, v1)]);
        }
      } else {
        geo.faces.push(new THREE.Face3(a0, b0, b1));
        geo.faces.push(new THREE.Face3(a0, b1, a1));
      }
    }
    if (side === 0) {
      geo.computeFaceNormals();
      geo.computeVertexNormals();
    }
    return geo;
  }

  function skirtGeometry(items, yOffset, depth) {
    var geo = new THREE.Geometry();
    var n = items.length;
    for (var i = 0; i < n; i++) {
      var p = items[i];
      var rx = p.tz, rz = -p.tx, half = p.w * 0.5;
      geo.vertices.push(new THREE.Vector3(p.x + rx * half, p.y + yOffset, p.z + rz * half));
      geo.vertices.push(new THREE.Vector3(p.x + rx * half, p.y + yOffset - depth, p.z + rz * half));
      geo.vertices.push(new THREE.Vector3(p.x - rx * half, p.y + yOffset, p.z - rz * half));
      geo.vertices.push(new THREE.Vector3(p.x - rx * half, p.y + yOffset - depth, p.z - rz * half));
    }
    for (i = 0; i < n - 1; i++) {
      var a = i * 4, b = a + 4;
      // right wall, left wall (both sides visible)
      geo.faces.push(new THREE.Face3(a, a + 1, b + 1));
      geo.faces.push(new THREE.Face3(a, b + 1, b));
      geo.faces.push(new THREE.Face3(a + 2, b + 2, b + 3));
      geo.faces.push(new THREE.Face3(a + 2, b + 3, a + 3));
    }
    geo.computeFaceNormals();
    geo.computeVertexNormals();
    return geo;
  }

  function prismGeometry(points, y0, y1) {
    var geo = new THREE.Geometry();
    var n = points.length;
    var i;
    for (i = 0; i < n; i++) {
      geo.vertices.push(new THREE.Vector3(points[i][0], y0, points[i][1]));
      geo.vertices.push(new THREE.Vector3(points[i][0], y1, points[i][1]));
    }
    for (i = 1; i < n - 1; i++) {
      geo.faces.push(new THREE.Face3(0, i * 2, (i + 1) * 2));
      geo.faces.push(new THREE.Face3(1, (i + 1) * 2 + 1, i * 2 + 1));
    }
    for (i = 0; i < n; i++) {
      var j = (i + 1) % n;
      geo.faces.push(new THREE.Face3(i * 2, j * 2, j * 2 + 1));
      geo.faces.push(new THREE.Face3(i * 2, j * 2 + 1, i * 2 + 1));
    }
    geo.computeFaceNormals();
    geo.computeVertexNormals();
    return geo;
  }

  function boxGeometry(w, h, d) { return new THREE.CubeGeometry(w, h, d); }

  function glowTexture() {
    var c = document.createElement('canvas');
    c.width = c.height = 128;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.18, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.48, 'rgba(255,255,255,0.32)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  /**
   * Procedural silk texture for the aurora curtains. A hard two-row ribbon
   * looked like tinted glass against the dawn clouds; folding alpha into
   * many soft vertical rays (bright lower drapery fading to nothing above)
   * gives the same four meshes a much more atmospheric, additive glow.
   */
  function auroraSilkTexture() {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 128;
    var g = c.getContext('2d');
    var img = g.createImageData(c.width, c.height);
    var d = img.data;
    for (var y = 0; y < c.height; y++) {
      // Canvas top row corresponds to the upper ribbon edge (v = 1).
      var v = y / (c.height - 1);
      for (var x = 0; x < c.width; x++) {
        var u = x / (c.width - 1);
        var a = u * Math.PI * 2;
        var fold = 0.52 + 0.22 * Math.sin(a * 3 + Math.sin(v * 6.2) * 1.4) + 0.14 * Math.sin(a * 9 - v * 9.5) + 0.09 * Math.sin(a * 17 + v * 15);
        fold = clamp(fold, 0.06, 1);
        var drape = Math.pow(v, 1.55) * smooth(0.02, 0.42, v);
        var hem = Math.exp(-Math.pow((v - 0.88) / 0.105, 2)) * (0.48 + 0.28 * Math.sin(a * 5 + 0.8));
        // Feather both ends of the arc so no curtain ever ends in a hard rectangular cut.
        var edgeFade = smooth(0.0, 0.16, u) * smooth(0.0, 0.16, 1 - u);
        var alpha = clamp((drape * fold * 0.72 + hem * fold) * edgeFade, 0, 1);
        var o = (y * c.width + x) * 4;
        d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; d[o + 3] = Math.round(alpha * 255);
      }
    }
    g.putImageData(img, 0, 0);
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  function holoTexture(title, subtitle, accent) {
    var c = document.createElement('canvas');
    c.width = 640;
    c.height = 180;
    var g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(4,15,29,0.78)';
    g.beginPath();
    g.moveTo(20, 10); g.lineTo(620, 10); g.lineTo(640, 36); g.lineTo(640, 146); g.lineTo(620, 170); g.lineTo(20, 170); g.lineTo(4, 146); g.lineTo(4, 36); g.closePath(); g.fill();
    g.strokeStyle = accent; g.lineWidth = 4; g.stroke();
    g.fillStyle = accent; g.fillRect(24, 28, 7, 124);
    g.fillStyle = '#f2fbff';
    g.font = '800 54px "Arial Black", Arial, sans-serif';
    g.textBaseline = 'middle';
    g.fillText(title, 48, 70);
    g.fillStyle = accent;
    g.font = '700 25px "Microsoft YaHei", Arial, sans-serif';
    g.fillText(subtitle, 50, 127);
    g.fillStyle = 'rgba(255,255,255,0.6)';
    g.font = '600 16px Consolas, monospace';
    g.textAlign = 'right';
    g.fillText('NARROW // DRIFT ENTRY', 620, 148);
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  /** Repeating alloy-deck pattern for the four narrow sky bridges. */
  function deckTexture(accentHex) {
    var c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    var g = c.getContext('2d');
    var grad = g.createLinearGradient(0, 0, 128, 0);
    grad.addColorStop(0, '#12365d');
    grad.addColorStop(0.5, '#286da3');
    grad.addColorStop(1, '#12365d');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 256);
    // Side light channels.
    g.fillStyle = accentHex;
    g.globalAlpha = 0.92;
    g.fillRect(10, 0, 5, 256);
    g.fillRect(113, 0, 5, 256);
    g.globalAlpha = 0.22;
    g.fillRect(18, 0, 92, 256);
    g.globalAlpha = 1;
    // Alloy plates: alternating tinted rounded rectangles with brushed seams.
    for (var y = 0; y < 256; y += 64) {
      var inset = (y / 64) % 2 === 0 ? 23 : 29;
      g.fillStyle = (y / 64) % 2 === 0 ? 'rgba(86,152,205,0.58)' : 'rgba(26,75,123,0.82)';
      g.fillRect(inset, y + 6, 128 - inset * 2, 52);
      g.strokeStyle = accentHex;
      g.globalAlpha = 0.78;
      g.lineWidth = 2.5;
      g.strokeRect(inset + 1, y + 7, 126 - inset * 2, 50);
      g.globalAlpha = 0.52;
      g.beginPath();
      g.moveTo(64, y + 13); g.lineTo(92, y + 32); g.lineTo(64, y + 51); g.lineTo(36, y + 32); g.closePath();
      g.stroke();
      g.globalAlpha = 0.85;
      g.fillStyle = accentHex;
      g.fillRect(58, y + 26, 12, 12);
      g.globalAlpha = 0.17;
      g.fillRect(0, y, 128, 1);
      g.globalAlpha = 1;
      g.fillStyle = '#a9e6ff';
      g.globalAlpha = 0.55;
      g.fillRect(19, y + 60, 8, 2);
      g.fillRect(101, y + 60, 8, 2);
      g.globalAlpha = 1;
    }
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  function hexColor(n) { return '#' + ('000000' + n.toString(16)).slice(-6); }

  function planetTexture() {
    var c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    var g = c.getContext('2d');
    // v7.4: ice-blue / teal / violet gas giant replacing the warm pink-orange dawn planet.
    var base = g.createLinearGradient(0, 0, 0, 256);
    base.addColorStop(0, '#0a1f4a');
    base.addColorStop(0.28, '#14548f');
    base.addColorStop(0.52, '#2aa6c9');
    base.addColorStop(0.74, '#a6ecff');
    base.addColorStop(1, '#3b4fc0');
    g.fillStyle = base;
    g.fillRect(0, 0, 512, 256);
    // Horizontal cloud bands with soft edges.
    var bands = [
      [18, 16, 'rgba(150,224,255,0.20)'], [49, 10, 'rgba(12,24,74,0.28)'], [73, 21, 'rgba(196,244,255,0.22)'],
      [112, 13, 'rgba(64,178,255,0.22)'], [142, 20, 'rgba(30,26,96,0.30)'], [177, 15, 'rgba(168,236,255,0.24)'],
      [205, 12, 'rgba(122,108,255,0.22)'], [233, 13, 'rgba(18,34,96,0.26)']
    ];
    for (var i = 0; i < bands.length; i++) {
      var b = bands[i];
      var gr = g.createLinearGradient(0, b[0] - b[1], 0, b[0] + b[1]);
      gr.addColorStop(0, 'rgba(0,0,0,0)');
      gr.addColorStop(0.5, b[2]);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(0, b[0] - b[1], 512, b[1] * 2);
    }
    g.globalAlpha = 0.35;
    g.strokeStyle = 'rgba(200,240,255,0.30)';
    for (var k = 0; k < 16; k++) {
      g.beginPath();
      g.ellipse(80 + (k * 137) % 420, 30 + (k * 67) % 200, 28 + (k * 19) % 65, 5 + k % 3, k * 0.31, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 1;
    var tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  // Three r53 predates Color.multiplyScalar / Color.lerp, so do the tiny colour
  // math ourselves and return fresh Color instances.
  function scaleColor(c, factor) {
    var out = new THREE.Color();
    out.setRGB(c.r * factor, c.g * factor, c.b * factor);
    return out.getHex();
  }
  function mixColor(a, b, t) {
    var out = new THREE.Color();
    out.setRGB(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
    return out.getHex();
  }

  /* ------------------------------------------------------------------ *
   * Feisar Aero Kit
   * ------------------------------------------------------------------ */

  function buildShipKit(ship, theme) {
    var kit = new THREE.Object3D();
    ship.add(kit);
    var armorHex = theme ? mixColor(theme.armor, 0x0a1d3a, 0.35) : 0x0a1d3a;
    var specHex = theme ? theme.primary : 0x4c9bc9;
    var cyanHex = theme ? theme.primary : 0x1fd4ff;
    var amberHex = theme ? theme.secondary : 0xff7a32;
    var whiteHex = theme ? theme.edge : 0xa6e6ff;
    var armor = new THREE.MeshPhongMaterial({ color: armorHex, specular: specHex, shininess: 72, emissive: mixColor(armorHex, 0x000000, 0.72), side: THREE.DoubleSide });
    var graphite = new THREE.MeshPhongMaterial({ color: mixColor(armorHex, 0x000000, 0.55), specular: specHex, shininess: 62, emissive: mixColor(armorHex, 0x000000, 0.85), side: THREE.DoubleSide });
    var cyan = new THREE.MeshBasicMaterial({ color: cyanHex, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
    var amber = new THREE.MeshBasicMaterial({ color: amberHex, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
    var white = new THREE.MeshBasicMaterial({ color: whiteHex, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide });

    function add(geo, mat, x, y, z, rx, ry, rz) {
      var mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x || 0, y || 0, z || 0);
      if (rx) mesh.rotation.x = rx;
      if (ry) mesh.rotation.y = ry;
      if (rz) mesh.rotation.z = rz;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      // Three r53 stores sidedness on Object3D, not Material.
      mesh.doubleSided = true;
      kit.add(mesh);
      return mesh;
    }

    // Swept, layered side blades (left is mirrored).
    for (var s = -1; s <= 1; s += 2) {
      var blade = prismGeometry([
        [s * 2.14, -0.52], [s * 3.40, -1.20], [s * 3.22, -1.56], [s * 2.21, -1.18]
      ], 0.51, 0.67);
      add(blade, armor);
      var bladeInset = prismGeometry([
        [s * 2.46, -0.74], [s * 3.30, -1.23], [s * 3.24, -1.38], [s * 2.44, -0.96]
      ], 0.674, 0.692);
      add(bladeInset, cyan);
      // Lower stabiliser fin, angled outward like a catamaran foil.
      var fin = prismGeometry([
        [s * 2.15, -1.42], [s * 2.62, -1.52], [s * 2.25, -2.28], [s * 2.02, -2.14]
      ], 0.24, 0.55);
      add(fin, graphite);
      var finLight = prismGeometry([
        [s * 2.55, -1.56], [s * 2.63, -1.55], [s * 2.11, -2.22], [s * 2.03, -2.21]
      ], 0.56, 0.59);
      add(finLight, amber);
      // Tail cooling slits.
      add(boxGeometry(0.055, 0.05, 0.86), amber, s * 2.47, 0.98, -0.16, 0, s * -0.065, s * 0.12);
      add(boxGeometry(0.045, 0.045, 0.62), cyan, s * 2.53, 1.07, 0.46, 0, s * -0.065, s * 0.12);
      // Twin engine accent rings, centred over the original rear nozzles.
      add(new THREE.TorusGeometry(0.37, 0.07, 6, 22), cyan, s * 1.15, 0.49, -3.91);
      add(new THREE.TorusGeometry(0.48, 0.035, 6, 22), amber, s * 1.15, 0.49, -3.88);
      // Spoiler pylons.
      add(boxGeometry(0.12, 0.62, 0.22), graphite, s * 1.22, 1.28, -3.02, -0.26, 0, 0);
    }

    // A rear wing wider than the base hull, with glowing end plates.
    var wing = prismGeometry([
      [-2.08, -3.48], [-1.72, -3.04], [1.72, -3.04], [2.08, -3.48], [1.94, -3.68], [-1.94, -3.68]
    ], 1.33, 1.49);
    add(wing, armor);
    add(boxGeometry(2.75, 0.04, 0.11), cyan, 0, 1.50, -3.33);
    add(boxGeometry(1.75, 0.035, 0.075), white, 0, 1.48, -3.11);
    for (s = -1; s <= 1; s += 2) {
      add(boxGeometry(0.09, 0.50, 0.48), graphite, s * 2.04, 1.35, -3.36);
      add(boxGeometry(0.105, 0.24, 0.31), amber, s * 2.10, 1.38, -3.40);
    }

    // Dorsal energy spine running from the cockpit to the rear wing.
    add(boxGeometry(0.12, 0.065, 1.85), cyan, 0, 1.275, -1.78, -0.075, 0, 0);
    add(boxGeometry(0.34, 0.08, 0.5), graphite, 0, 1.20, -2.61, -0.075, 0, 0);
    add(boxGeometry(0.095, 0.07, 0.36), amber, 0, 1.275, -2.61, -0.075, 0, 0);

    // Canopy halo strips, intentionally slim so the original cockpit stays visible.
    add(boxGeometry(0.055, 0.085, 1.22), white, 0.57, 1.125, 0.36, -0.11, -0.12, 0);
    add(boxGeometry(0.055, 0.085, 1.22), white, -0.57, 1.125, 0.36, -0.11, 0.12, 0);

    return { group: kit, cyan: cyan, amber: amber, white: white, armor: armor };
  }

  /* ------------------------------------------------------------------ *
   * Arena visuals
   * ------------------------------------------------------------------ */

  function buildArena(ctx, scene, ship, trackMesh, jumps, refs) {
    var glowTex = glowTexture();
    var pack = activePack();
    var theme = pack ? pack.theme : null;
    var state = {
      time: 0,
      gates: [],
      shortcuts: [], // v5: narrow sky-bridges are retired; kept empty for legacy inspectors
      jumps: jumps,
      jumpVisuals: null,
      sky: null,
      auroras: [],
      planet: null,
      trails: [],
      bursts: [],
      trailAcc: 0,
      trailAccel: 0,
      shipKit: null,
      ship: ship,
      lastDriftBoosts: 0,
      camera: null,
      scene: scene,
      arch: null,
      roadworks: null,
      sectors: null,
      rivals: null,
      items: null,
      trackPack: null,
      trailColors: theme ? [theme.primary, theme.secondary] : [0x61efff, 0xff9a4c],
      burstColors: theme ? [theme.warn, theme.primary, theme.edge] : [0xffd07a, 0x8df6ff, 0xff8de1]
    };

    // ---- Lights: v7.4 deep-space sci-fi grade defaults (cyan key, violet rim,
    //      cobalt fill); v8 packs re-tint them from the active circuit's palette.
    var coolFill = new THREE.DirectionalLight(0x5fe4ff, 0.34);
    if (theme) coolFill.color.setHex(theme.primary);
    coolFill.position.set(1700, 1300, 2600);
    scene.add(coolFill);
    var pinkRim = new THREE.DirectionalLight(0x7b6bff, 0.30);
    if (theme) pinkRim.color.setHex(theme.secondary);
    pinkRim.position.set(-2200, 1600, -1800);
    scene.add(pinkRim);
    var amberKey = new THREE.DirectionalLight(0x3f8cff, 0.18);
    if (theme) amberKey.color.setHex(theme.warn);
    amberKey.position.set(-900, 800, 2400);
    scene.add(amberKey);

    // ---- Sky ornaments live in a camera-following group so they stay at infinity.
    var sky = new THREE.Object3D();
    scene.add(sky);
    state.sky = sky;
    var auroraSilk = pack ? null : auroraSilkTexture();

    function makeCurtain(color, radius, baseY, topY, phase, opacity, start, span) {
      var geo = new THREE.Geometry();
      var n = 92;
      geo.faceVertexUvs = [[]];
      for (var i = 0; i <= n; i++) {
        var u = i / n;
        var theta = start + u * span;
        var wave = Math.sin(theta * 3.1 + phase) * 280 + Math.sin(theta * 7.3 + phase * 1.7) * 105;
        var x = Math.cos(theta) * radius;
        var z = Math.sin(theta) * radius;
        geo.vertices.push(new THREE.Vector3(x, baseY + wave * 0.45, z));
        geo.vertices.push(new THREE.Vector3(x * 0.985, topY + wave, z * 0.985));
      }
      for (i = 0; i < n; i++) {
        var a = i * 2, b = a + 1, c = a + 2, d = a + 3;
        var u0 = i / n, u1 = (i + 1) / n;
        geo.faces.push(new THREE.Face3(a, b, d));
        geo.faces.push(new THREE.Face3(a, d, c));
        geo.faceVertexUvs[0].push([new THREE.Vector2(u0, 0), new THREE.Vector2(u0, 1), new THREE.Vector2(u1, 1)]);
        geo.faceVertexUvs[0].push([new THREE.Vector2(u0, 0), new THREE.Vector2(u1, 1), new THREE.Vector2(u1, 0)]);
      }
      geo.computeFaceNormals();
      var mat = new THREE.MeshBasicMaterial({
        color: color, map: auroraSilk, transparent: true, opacity: opacity, blending: THREE.AdditiveBlending,
        depthWrite: false, side: THREE.DoubleSide, fog: false
      });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.doubleSided = true;
      sky.add(mesh);
      state.auroras.push({ mesh: mesh, baseOpacity: opacity, phase: phase, speed: 0.08 + (state.auroras.length * 0.025) });
      return mesh;
    }
    if (!pack) {
      makeCurtain(0x18ffd8, 4200, 560, 3000, 0.2, 0.30, 0.15, 2.7);
      makeCurtain(0x2bb7ff, 4750, 900, 3250, 1.7, 0.28, 1.05, 2.2);
      makeCurtain(0x6f5bff, 5200, 690, 2700, 3.1, 0.24, -0.6, 2.1);
      makeCurtain(0x2a6bff, 5700, 1150, 4100, 4.4, 0.22, 2.6, 2.3);
    }

    // Ringed gas giant, drawn with the same unfogged basic material as the sky.
    var planetGroup = new THREE.Object3D();
    planetGroup.position.set(-2650, 1900, 5550);
    if (!pack) {
      var planetMat = new THREE.MeshBasicMaterial({ map: planetTexture(), color: 0xffffff, transparent: true, opacity: 0.94, fog: false, depthWrite: false });
      var planet = new THREE.Mesh(new THREE.SphereGeometry(430, 26, 18), planetMat);
      planet.doubleSided = true;
      planetGroup.add(planet);
      var bandMat = new THREE.MeshBasicMaterial({ color: 0xff8ab8, transparent: true, opacity: 0.36, blending: THREE.AdditiveBlending, fog: false, depthWrite: false });
      var band1 = new THREE.Mesh(new THREE.TorusGeometry(445, 22, 6, 46), bandMat);
      band1.rotation.x = Math.PI / 2 - 0.22;
      band1.scale.set(1, 1, 0.35);
      band1.doubleSided = true;
      planetGroup.add(band1);
      var band2 = new THREE.Mesh(new THREE.TorusGeometry(760, 16, 6, 66), new THREE.MeshBasicMaterial({ color: 0x8fe7ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, fog: false, depthWrite: false }));
      band2.rotation.x = Math.PI / 2 - 0.32;
      band2.rotation.z = 0.28;
      band2.scale.set(1, 1, 0.18);
      band2.doubleSided = true;
      planetGroup.add(band2);
      var band3 = new THREE.Mesh(new THREE.TorusGeometry(900, 8, 6, 66), new THREE.MeshBasicMaterial({ color: 0xffa4d6, transparent: true, opacity: 0.44, blending: THREE.AdditiveBlending, fog: false, depthWrite: false }));
      band3.rotation.x = Math.PI / 2 - 0.32;
      band3.rotation.z = 0.28;
      band3.scale.set(1, 1, 0.18);
      band3.doubleSided = true;
      planetGroup.add(band3);
      sky.add(planetGroup);
      state.planet = planetGroup;
    }

    // Star field: 150 tiny octahedra merged into one geometry (no particle shader
    // dependency, one draw call, works with the r53 WebGLRenderer).
    try {
      if (!pack) {
      var starGeo = new THREE.Geometry();
      var seed = 92741;
      function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
      var oct = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
      var oi = [[0,2,4],[2,1,4],[1,3,4],[3,0,4],[2,0,5],[1,2,5],[3,1,5],[0,3,5]];
      for (var st = 0; st < 280; st++) {
        var az = rnd() * TAU;
        var el = 0.22 + rnd() * 1.08;
        var rad = 7200;
        var c = { x: Math.cos(az) * Math.cos(el) * rad, y: Math.sin(el) * rad, z: Math.sin(az) * Math.cos(el) * rad };
        var sz = 7 + rnd() * 14;
        var base = starGeo.vertices.length;
        for (var vv = 0; vv < 6; vv++) starGeo.vertices.push(new THREE.Vector3(c.x + oct[vv][0] * sz, c.y + oct[vv][1] * sz, c.z + oct[vv][2] * sz));
        for (var ff = 0; ff < oi.length; ff++) {
          var f = oi[ff];
          starGeo.faces.push(new THREE.Face3(base + f[0], base + f[1], base + f[2]));
        }
      }
      starGeo.computeFaceNormals();
      var stars = new THREE.Mesh(starGeo, new THREE.MeshBasicMaterial({ color: 0xd8f3ff, fog: false }));
      stars.frustumCulled = false;
      stars.doubleSided = true;
      sky.add(stars);
      state.stars = stars;
      }
    } catch (e) { /* stars are optional */ }

    // ---- Energy gates hung around the route. Their height is sampled from the
    // live height map, so they follow Frost Crown / Aurora Ridge automatically.
    var heightData = ctx.track.lib.get('analysers', 'track.cityscape.height').pixels.data;
    var maps = makeMaps(ctx.track.analyser, ctx);
    function routeAt(s) {
      var arr = DATA.route;
      var f = clamp(s, 0, 1) * (arr.length - 1);
      var i = Math.floor(f), t = f - i;
      var a = arr[i], b = arr[Math.min(arr.length - 1, i + 1)];
      return { x: lerp(a[0], b[0], t), z: lerp(a[1], b[1], t), w: lerp(a[3], b[3], t) };
    }
    // v4 original architecture: Sculta-modelled Crown / Aegis / Sentinel /
    // Citadel kit. Without it the loop below reproduces the v3 ring gates.
    var arch = null;
    if (!pack && bkcore.hexgl.hexrushArchitecture && bkcore.hexgl.hexrushSculpt && bkcore.hexgl.hexrushSculpt.available()) {
      arch = bkcore.hexgl.hexrushArchitecture.build({
        scene: scene, ctx: ctx, refs: refs || {}, DATA: DATA, shortcuts: [], jumps: jumps,
        routeAt: routeAt, meshHeightAt: meshHeightAt, heightData: heightData, maps: maps
      });
      if (arch) state.arch = arch;
    }
    for (var gi = 0; !arch && !pack && gi < DATA.gates.length; gi++) {
      var gd = DATA.gates[gi];
      var gp = routeAt(gd.s);
      var gp2 = routeAt((gd.s + 0.012) % 1);
      var gtan = { x: gp2.x - gp.x, z: gp2.z - gp.z };
      var gl = Math.sqrt(gtan.x * gtan.x + gtan.z * gtan.z) || 1;
      gtan.x /= gl; gtan.z /= gl;
      var gy = meshHeightAt(heightData, maps, gp.x, gp.z);
      var gate = new THREE.Object3D();
      gate.position.set(gp.x, gy + gd.r * 0.52, gp.z);
      gate.rotation.y = Math.atan2(gtan.x, gtan.z);
      var ringMat = new THREE.MeshBasicMaterial({ color: gd.color, transparent: true, opacity: 0.84, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      var ring = new THREE.Mesh(new THREE.TorusGeometry(gd.r, 2.8, 8, 60), ringMat);
      ring.doubleSided = true;
      gate.add(ring);
      var haloMat = new THREE.MeshBasicMaterial({ color: gd.color, transparent: true, opacity: 0.36, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      var halo = new THREE.Mesh(new THREE.TorusGeometry(gd.r + 11, 0.8, 6, 60), haloMat);
      halo.doubleSided = true;
      gate.add(halo);
      var piv = new THREE.Object3D();
      var satMat = new THREE.MeshBasicMaterial({ color: gd.color, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.95, depthWrite: false });
      for (var si = 0; si < 4; si++) {
        var sat = new THREE.Mesh(new THREE.OctahedronGeometry(5.2, 0), satMat);
        sat.doubleSided = true;
        var ang = si * Math.PI / 2;
        sat.position.set(Math.cos(ang) * (gd.r + 18), Math.sin(ang) * (gd.r + 18), 0);
        piv.add(sat);
      }
      gate.add(piv);
      scene.add(gate);
      state.gates.push({ group: gate, ring: ring, halo: halo, pivot: piv, baseOpacity: 0.84, phase: gi * 0.77, speed: 0.55 + (gi % 3) * 0.12 });
    }
    if (arch) state.gates = arch.gates.slice();

    // ---- v8 track pack world: own sky dome, terrain, deck, arrows, bulwarks.
    if (pack && bkcore.hexgl.hexrushTrackPack && bkcore.hexgl.hexrushTrackPack.available()) {
      state.trackPack = bkcore.hexgl.hexrushTrackPack.buildWorld({
        scene: scene, ctx: ctx, heightData: heightData, maps: maps, DATA: DATA
      });
      // v9 track-specific physics (e.g. cryo's overcharged drift gauge) is applied
      // as soon as the world exists, so it holds even before the first frame runs.
      var trackPhys = state.trackPack && state.trackPack.mechanics && state.trackPack.mechanics.physics;
      var trackShip = ctx.components && ctx.components.shipControls;
      if (trackPhys && trackShip) {
        if (trackPhys.driftChargeRate != null) trackShip.driftChargeRate = trackPhys.driftChargeRate;
        if (trackPhys.driftMinCharge != null) trackShip.driftMinCharge = trackPhys.driftMinCharge;
      }
    }
    // v5 MAGLEAP: raised flight ramps, landing pads and holo billboards.
    // The former v3/v4 narrow bridge decks and needle rings are not built at all.
    if (jumps && bkcore.hexgl.hexrushJumps) {
      state.jumpVisuals = bkcore.hexgl.hexrushJumps.build({ scene: scene, ctx: ctx, world: jumps });
    }
    // v5 widened runway shoulders (v7.1): the original frost centre deck stays,
    // while the shoulder ribbons, painted gutter boundary and low armour skirt
    // meet the asphalt as one continuous frost-alloy road.
    if (!pack && bkcore.hexgl.hexrushRunway) {
      state.runway = bkcore.hexgl.hexrushRunway.build({ scene: scene, DATA: DATA, heightData: heightData, maps: maps });
    }
    // v7: the start-grid obstacle is removed; two low, road-anchored armoured
    // dividers are carved into collision-aurora.png and rendered flush with
    // hazard-painted aprons by hexrush-roadworks.js.
    if (bkcore.hexgl.hexrushRoadworks && bkcore.hexgl.hexrushRoadworks.available()) {
      state.roadworks = bkcore.hexgl.hexrushRoadworks.build({ scene: scene, heightData: heightData, maps: maps });
    }
    // v7: labelled START / CHECKPOINT 01–03 / FINISH timing gantries. The
    // checkpoint lights react to the real local sector tracker.
    if (bkcore.hexgl.hexrushSectors) {
      state.sectors = bkcore.hexgl.hexrushSectors.build({ scene: scene, heightData: heightData, maps: maps });
    }
    // v7 online rivals: recoloured Feisar ghosts fed by server snapshots.
    if (bkcore.hexgl.hexrushRivals) {
      state.rivals = bkcore.hexgl.hexrushRivals.build({ ctx: ctx, scene: scene });
    }
    // v10: collectible item boxes / mines / shield bubbles / projectiles.
    if (bkcore.hexgl.hexrushItems) {
      state.items = bkcore.hexgl.hexrushItems.build({
        ctx: ctx, scene: scene, shipControls: ctx.components.shipControls, route: DATA.route
      });
    }

    // ---- Original Aero Kit on the Feisar ship (recoloured per track theme).
    state.shipKit = buildShipKit(ship, theme);

    // ---- Drift trail sprite pool.
    for (var ti = 0; ti < 78; ti++) {
      var sp = new THREE.Sprite({
        map: glowTex, color: 0x71efff, blending: THREE.AdditiveBlending,
        useScreenCoordinates: false, affectedByDistance: true, scaleByViewport: false
      });
      sp.opacity = 0;
      sp.visible = false;
      sp.scale.set(0.01, 0.01, 0.01);
      scene.add(sp);
      state.trails.push({ sprite: sp, age: 0, life: 0, active: false, size: 10 });
    }

    return state;
  }

  function spawnTrail(state, size, color, life, localX, localY, localZ) {
    var cam = state.camera;
    var p = null;
    for (var i = 0; i < state.trails.length; i++) {
      if (!state.trails[i].active) { p = state.trails[i]; break; }
    }
    if (!p) return;
    var v = new THREE.Vector3(localX, localY, localZ);
    state.ship.matrix.multiplyVector3(v);
    p.sprite.position.copy(v);
    p.sprite.color.setHex(color);
    p.sprite.opacity = 1;
    p.sprite.visible = true;
    p.sprite.scale.set(size, size, size);
    p.age = 0;
    p.life = life;
    p.size = size;
    p.active = true;
  }

  function updateArena(state, dt, shipControls) {
    if (!state.camera) {
      var game = state.ctx.manager.get('game');
      if (game) state.camera = game.camera;
    }
    state.time += dt;
    var time = state.time;
    var ship = state.ship;

    if (state.sky && state.camera) {
      state.sky.position.copy(state.camera.position);
    }
    for (var i = 0; i < state.auroras.length; i++) {
      var a = state.auroras[i];
      a.mesh.rotation.y += dt * 0.00035 * a.speed;
      a.mesh.material.opacity = a.baseOpacity * (0.78 + 0.22 * Math.sin(time * 0.018 * a.speed + a.phase));
    }
    if (state.planet) state.planet.rotation.z = Math.sin(time * 0.002) * 0.07;

    for (i = 0; i < state.gates.length; i++) {
      var g = state.gates[i];
      if (g.crown) {
        // The levitating Crown sways almost imperceptibly around its hover keel.
        var crownScale = 1 + 0.0035 * Math.sin(time * 0.021 + g.phase);
        g.group.scale.set(crownScale, crownScale, crownScale);
        g.group.position.y = g.baseY + Math.sin(time * 0.024 + g.phase) * 0.9;
      } else if (g.sculpt) {
        // Armoured Aegis halos breathe around their calibrated radius.
        var haloScale = g.baseScale * (1 + 0.014 * Math.sin(time * 0.032 * g.speed + g.phase));
        g.group.scale.set(haloScale, haloScale, haloScale);
      } else if (g.ornament) {
        // Short-cut needle crowns hover and breathe in their shortcut colour.
        g.ornament.position.y = g.baseY + Math.sin(time * 0.045 + g.phase) * 1.15;
        var orn = g.baseScale * (1 + 0.04 * Math.sin(time * 0.065 * g.speed + g.phase));
        g.ornament.scale.set(orn, orn, orn);
      } else if (g.group) {
        g.ring.rotation.z += dt * 0.0022 * g.speed;
        g.pivot.rotation.z -= dt * 0.006 * g.speed;
        var pulse = 0.9 + 0.1 * Math.sin(time * 0.04 * g.speed + g.phase);
        g.group.scale.set(pulse, pulse, pulse);
        g.ring.material.opacity = g.baseOpacity * (0.82 + 0.18 * Math.sin(time * 0.03 + g.phase));
        g.halo.rotation.z -= dt * 0.003;
      } else if (g.needle) {
        g.needle.rotation.z += dt * 0.006 * g.speed;
        g.needle.position.y = g.baseY + Math.sin(time * 0.045 + g.phase) * 1.3;
        var sc = 1 + 0.055 * Math.sin(time * 0.065 + g.phase);
        g.needle.scale.set(sc, sc, sc);
      }
    }
    // v9 signature mechanics: vents / sand pits / pulse gates / drift overcharge.
    if (state.trackPack && bkcore.hexgl.hexrushTrackPack) {
      if (bkcore.hexgl.hexrushTrackPack.updateMechanics) {
        bkcore.hexgl.hexrushTrackPack.updateMechanics(state.trackPack, shipControls, dt);
      }
      bkcore.hexgl.hexrushTrackPack.updateWorld(state.trackPack, time, dt);
    }
    if (state.arch && bkcore.hexgl.hexrushArchitecture) {
      bkcore.hexgl.hexrushArchitecture.update(state.arch, time, dt);
    }
    if (state.jumpVisuals && bkcore.hexgl.hexrushJumps) {
      bkcore.hexgl.hexrushJumps.update(state.jumpVisuals, time, dt);
    }
    if (state.roadworks && bkcore.hexgl.hexrushRoadworks) {
      bkcore.hexgl.hexrushRoadworks.update(state.roadworks, time);
    }
    if (state.sectors && bkcore.hexgl.hexrushSectors) {
      bkcore.hexgl.hexrushSectors.updateVisual(state.sectors, state.ctx, time);
    }
    if (state.rivals && bkcore.hexgl.hexrushRivals) {
      bkcore.hexgl.hexrushRivals.update(state.rivals, dt, state.camera, time);
    }
    if (state.items && bkcore.hexgl.hexrushItems) {
      bkcore.hexgl.hexrushItems.update(state.items, dt, shipControls, time);
    }

    // Feisar's accent strips breathe with drift charge.
    var charge = shipControls.getDriftChargeRatio ? shipControls.getDriftChargeRatio() : 0;
    if (state.shipKit) {
      state.shipKit.amber.opacity = 0.78 + 0.14 * Math.sin(time * 0.11) + charge * 0.15;
      state.shipKit.cyan.opacity = 0.78 + 0.12 * Math.sin(time * 0.08 + 1.2) + charge * 0.15;
    }

    // Emit drift ribbons from both engine sides.
    var drifting = shipControls.isDrifting ? shipControls.isDrifting() : false;
    if (drifting) {
      state.trailAcc += dt;
      var side = (Math.floor(state.trailAcc / 2.3) % 2) === 0 ? -1 : 1;
      if (state.trailAcc >= 2.3) {
        state.trailAcc -= 2.3;
        // Legacy THREE.Sprite uses normalised screen-relative units: .02 is the
        // size of the stock booster glow, so trail motes stay in the .006-.012 range.
        var size = 0.0055 + Math.abs(shipControls.drift) * 0.012 + charge * 0.0025;
        spawnTrail(state, size, state.trailColors[side < 0 ? 0 : 1], 30 + (Math.floor(time / 4) % 5) * 2, side * 1.15, 0.5, -3.92);
      }
    } else {
      state.trailAcc = 0;
    }

    // Mini-boost release produces a bright celebratory burst.
    var boosts = shipControls.stats && shipControls.stats.driftBoosts ? shipControls.stats.driftBoosts : 0;
    if (boosts > state.lastDriftBoosts) {
      state.lastDriftBoosts = boosts;
      for (var b = 0; b < 12; b++) {
        var side2 = b % 2 === 0 ? -1 : 1;
        spawnTrail(state, 0.010 + (b % 4) * 0.002, state.burstColors[b % 3], 34 + (b % 5) * 3, side2 * (0.8 + (b % 3) * 0.22), 0.5 + (b % 2) * 0.3, -3.9 - (b % 4) * 0.15);
      }
    } else if (boosts < state.lastDriftBoosts) {
      state.lastDriftBoosts = boosts;
    }

    for (i = 0; i < state.trails.length; i++) {
      var p = state.trails[i];
      if (!p.active) continue;
      p.age += dt;
      var u = p.age / p.life;
      if (u >= 1) {
        p.active = false;
        p.sprite.visible = false;
        p.sprite.opacity = 0;
      } else {
        var fade = (1 - u) * (1 - u);
        p.sprite.opacity = fade;
        var sz = p.size * (1 + u * 1.8);
        p.sprite.scale.set(sz, sz, sz);
        p.sprite.position.x += (p.sprite.position.x - ship.position.x) * 0.00035 * dt;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Entry point called from Cityscape.buildScenes()
   * ------------------------------------------------------------------ */

  bkcore.hexgl.applyHexRushUpgrade = function (ctx, refs) {
    if (initialised || !DATA || !refs) return null;
    initialised = true;
    var ship = refs.ship;
    var trackMesh = refs.track;
    var heightMap = ctx.components.shipControls.heightMap;
    var heightData = heightMap.pixels.data;
    var maps = makeMaps(ctx.track.analyser, ctx);

    var pack = activePack();

    if (!pack) {
      // 1. Move the visible mesh with the same spatial field as the height map.
      var verts = trackMesh.geometry.vertices;
      for (var v = 0; v < verts.length; v++) verts[v].y += elevationDelta(verts[v].x, verts[v].z);
      if (trackMesh.geometry.computeFaceNormals) trackMesh.geometry.computeFaceNormals();
      if (trackMesh.geometry.computeVertexNormals) trackMesh.geometry.computeVertexNormals();

      // 2. Bake Frost Crown / Aurora Ridge / Neon Trough / Titan Crest into the
      //    physical 24-bit height map. Only road pixels (valid values) are touched.
      var len = heightMap.pixels.width * heightMap.pixels.height;
      for (var i = 0; i < len; i++) {
        var o = i * 4;
        if (heightData[o + 3] === 0) continue;
        var val = decodeHeight(heightData, o);
        if (val >= 16777) continue;
        var px = i % heightMap.pixels.width;
        var py = Math.floor(i / heightMap.pixels.width);
        var wx = (px - maps.width / 2) / maps.ratio;
        var wz = (py - maps.height / 2) / maps.ratio;
        encodeHeight(heightData, o, val + elevationDelta(wx, wz) * 10);
      }
    }
    // v8 prebaked packs already carry terrain, kickers and bulwarks in their
    // collision.png / height.png, so no runtime height-map mutation is applied.

    // 3. v5: no narrow bridge is painted. Prepare four optional MAGLEAP
    //    kickers (local ramp footprints + landing targets) on the wide circuit.
    var jumps = null;
    if (bkcore.hexgl.hexrushJumps && bkcore.hexgl.hexrushJumps.available()) {
      jumps = bkcore.hexgl.hexrushJumps.prepare({
        ctx: ctx, maps: maps, heightData: heightData, DATA: DATA,
        shipControls: ctx.components.shipControls
      });
    }
    arenaState = buildArena(ctx, refs.scene, ship, trackMesh, jumps, refs);
    arenaState.ctx = ctx;
    ctx.components.arena = arenaState;
    // v7.2: apply the selected hull (defaults to the untouched Feisar).
    if (bkcore.hexgl.hexrushShips) {
      bkcore.hexgl.hexrushShips.apply(ctx, arenaState, refs, window.HEXRUSH_SHIP_ID || 'feisar');
    }

    return function (dt) {
      if (arenaState) updateArena(arenaState, dt, ctx.components.shipControls);
    };
  };
})();

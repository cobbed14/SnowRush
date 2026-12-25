/**
 * Global circuit map — the same centreline, start/finish and sector gates
 * used by the HexGL runtime. Draws the local ship as a highlighted arrow and
 * every opponent as a colour-coded beacon. All projection maths is pure and
 * unit-tested; the TrackMap class only adds Canvas2D painting.
 */

export function sampleRoute(route, fraction) {
  const n = route.length - 1;
  const f = ((Number(fraction) % 1) + 1) % 1;
  const index = f * n;
  const i = Math.floor(index);
  const t = index - i;
  const a = route[i];
  const b = route[(i + 1) % n];
  return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t };
}

export function buildTrackLayout(track, width, height, padding = 16) {
  const route = track.route;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of route) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  const spanX = Math.max(1, maxX - minX), spanZ = Math.max(1, maxZ - minZ);
  const scale = Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanZ);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanZ * scale) / 2 - minZ * scale;
  const project = (x, z) => [offsetX + Number(x) * scale, offsetY + Number(z) * scale];
  const path = route.map((p) => project(p[0], p[1]));
  return { width, height, minX, maxX, minZ, maxZ, spanX, spanZ, scale, offsetX, offsetY, project, path };
}

/**
 * Road-aligned ground patch (boost pad / sand pit) → canvas polygon.
 * `minLen` / `minWidth` are minimum sizes in *canvas pixels*; they are converted
 * back to world units before projecting, otherwise the patch would be scaled a
 * second time by `layout.scale` and shrink to a couple of pixels.
 */
export function patchQuad(layout, o, minLen = 4, minWidth = 2.4) {
  const scale = layout.scale > 0 ? layout.scale : 1;
  const hl = Math.max(minLen / scale, Number(o.length) || 0) / 2;
  const hw = Math.max(minWidth / scale, (Number(o.halfWidth) || 0) * 2) / 2;
  const tx = Number(o.tx) || 0, tz = Number(o.tz) || 1;
  const rx = Number(o.rx) || -tz, rz = Number(o.rz) || tx;
  const corners = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]];
  return corners.map(([a, b]) => layout.project(Number(o.x) + tx * a + rx * b, Number(o.z) + tz * a + rz * b));
}

export function mapStatusLabel(player) {
  if (!player) return '';
  if (player.status === 'finished') return '完赛';
  if (player.status === 'dnf') return '未完赛';
  if (player.status === 'racing') return '竞速中';
  if (player.connected === false) return '离线';
  return player.ready ? '已就绪' : '候场';
}

function rgba(hex, alpha) {
  const s = String(hex || '').replace('#', '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return `rgba(92,232,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
function css(hex) { return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? hex : '#5ce8ff'; }
function tint(hex, amount) {
  const s = css(hex).slice(1);
  const n = parseInt(s, 16);
  const mix = (v) => Math.round(v + (255 - v) * amount);
  return `rgb(${mix((n >> 16) & 255)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

/**
 * Race HUD emphasis (px at DPR 1). The player's own craft is deliberately a
 * much larger white arrow with a bright ring, while rivals are small, softer
 * coloured dots so they remain visible without competing with "you".
 */
export const RACER_STYLES = Object.freeze({
  local: Object.freeze({ radius: 12, arrowSize: 7.8, glow: 17, alpha: 1 }),
  rival: Object.freeze({ radius: 3.1, glow: 4, alpha: 0.58 }),
});

export class TrackMap {
  constructor(canvas, track, options = {}) {
    this.canvas = canvas;
    this.track = track;
    this.options = { padding: 17, labels: true, hero: false, ...options };
    this.ctx = canvas.getContext('2d');
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.layout = null;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || 240));
    const height = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || 200));
    const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
    if (width !== this.width || height !== this.height || dpr !== this.dpr) {
      this.width = width;
      this.height = height;
      this.dpr = dpr;
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
      const pad = this.options.hero ? Math.min(width, height) * 0.085 : this.options.padding;
      this.layout = buildTrackLayout(this.track, width, height, pad);
    }
    return this.layout;
  }

  _routePath(ctx, layout) {
    ctx.beginPath();
    layout.path.forEach(([x, y], i) => { if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
  }

  _palette() {
    const t = this.track || {};
    const primary = css(t.accent || (Array.isArray(t.accents) ? t.accents[0] : '#5ce8ff'));
    const accents = Array.isArray(t.accents) ? t.accents.map(css) : [];
    const road = Array.isArray(t.road) ? t.road.map(css) : [];
    const sky = Array.isArray(t.sky) ? t.sky.map(css) : [];
    return {
      primary,
      secondary: accents[1] || '#a9a1ff',
      third: accents[2] || '#58c9ff',
      road: road[0] || '#0b3d58',
      roadEdge: road[1] || road[0] || '#0b3d58',
      sky: sky[0] || '#030a18',
    };
  }

  /** Hex string for a numeric 0xRRGGBB colour used by pack data (gates, checkpoints). */
  _hex(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return '#' + (n & 0xffffff).toString(16).padStart(6, '0');
  }

  /** Oriented ground quad {x,z,tx,tz,rx,rz,length,halfWidth} → canvas polygon. */
  _quad(layout, o, minLen = 4, minWidth = 2.4) {
    return patchQuad(layout, o, minLen, minWidth);
  }

  _poly(ctx, pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => { if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
  }

  _drawFeatures(layout, hero) {
    const { ctx, track } = this;
    if (!layout) return;
    const pal = this._palette();
    const px = (world) => Math.max(1, Number(world) * layout.scale);
    // Split islands (legacy aurora): capsule running from the lane to the shoulder.
    const dividers = Array.isArray(track.dividers) ? track.dividers : [];
    for (const d of dividers) {
      if (!Number.isFinite(Number(d.x)) || !Number.isFinite(Number(d.z))) continue;
      const side = Number(d.side) || 1;
      const rx = Number(d.rx) || 1, rz = Number(d.rz) || 0;
      const inner = Number(d.inner) || 0, outer = Number(d.outer) || inner + 20;
      const [x1, y1] = layout.project(Number(d.x) + rx * side * inner, Number(d.z) + rz * side * inner);
      const [x2, y2] = layout.project(Number(d.x) + rx * side * outer, Number(d.z) + rz * side * outer);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(8,20,32,0.95)';
      ctx.lineWidth = px((Number(d.radius) || 8) * 2) + (hero ? 3 : 2);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.strokeStyle = '#ffb84d';
      ctx.lineWidth = px((Number(d.radius) || 8) * 2);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.restore();
    }
    // Thermal vents / boost pads: hot strips aligned with the racing line.
    const boosts = Array.isArray(track.boosts) ? track.boosts : [];
    for (const b of boosts) {
      if (!Number.isFinite(Number(b.x)) || !Number.isFinite(Number(b.z))) continue;
      const pts = this._quad(layout, b, hero ? 8 : 6, hero ? 4.2 : 3.2);
      ctx.save();
      ctx.shadowColor = rgba('#ff5a1f', 0.9); ctx.shadowBlur = hero ? 9 : 5;
      ctx.fillStyle = '#fff3c4';
      this._poly(ctx, pts); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(40,8,0,0.95)'; ctx.lineWidth = hero ? 1.3 : 1.0;
      this._poly(ctx, pts); ctx.stroke();
      ctx.restore();
    }
    // Quicksand pits: dark swallowed patches with a warning rim.
    const hazards = Array.isArray(track.hazards) ? track.hazards : [];
    for (const h of hazards) {
      if (!Number.isFinite(Number(h.x)) || !Number.isFinite(Number(h.z))) continue;
      const pts = this._quad(layout, { ...h, length: (Number(h.length) || 0) + 8, halfWidth: (Number(h.halfWidth) || 0) + 7 }, hero ? 8 : 6, hero ? 4.4 : 3.2);
      ctx.save();
      ctx.fillStyle = 'rgba(46,26,8,0.92)';
      this._poly(ctx, pts); ctx.fill();
      ctx.strokeStyle = '#ff6b3d'; ctx.lineWidth = hero ? 1.5 : 1.1;
      ctx.setLineDash(hero ? [3, 2.5] : [2, 2]);
      this._poly(ctx, pts); ctx.stroke();
      ctx.restore();
    }
    // Pulse gates: a ring line across the full road width at each firing checkpoint.
    const gates = Array.isArray(track.pulseGates) ? track.pulseGates : [];
    if (gates.length) {
      const byId = {};
      for (const cp of track.checkpoints || []) byId[cp.id] = cp;
      for (const g of gates) {
        if (!Number.isFinite(Number(g.x)) || !Number.isFinite(Number(g.z))) continue;
        const cp = byId[g.gateId] || null;
        const tx = Number(g.tx ?? cp?.tx) || 0, tz = Number(g.tz ?? cp?.tz) || 1;
        const rx = Number(g.rx ?? cp?.rx) || -tz, rz = Number(g.rz ?? cp?.rz) || tx;
        const half = Number(cp?.archHalfWidth) || Number(track.halfWidth) || 46;
        const [x1, y1] = layout.project(Number(g.x) - rx * half, Number(g.z) - rz * half);
        const [x2, y2] = layout.project(Number(g.x) + rx * half, Number(g.z) + rz * half);
        const color = this._hex(g.color, pal.primary);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.shadowColor = rgba(color, 0.9); ctx.shadowBlur = hero ? 9 : 5;
        ctx.strokeStyle = color;
        ctx.lineWidth = hero ? 2.6 : 1.9;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.restore();
      }
    }
    // Direction arrows: tiny chevrons along the racing line (v8 packs).
    const arrows = Array.isArray(track.arrows) ? track.arrows : [];
    if (arrows.length) {
      ctx.save();
      ctx.lineWidth = hero ? 1.4 : 1.0;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(226,252,255,0.66)';
      for (const a of arrows) {
        if (!Number.isFinite(Number(a.x)) || !Number.isFinite(Number(a.z))) continue;
        const [x, y] = layout.project(a.x, a.z);
        const fx = Math.sin(Number(a.yaw) || 0), fz = Math.cos(Number(a.yaw) || 0);
        const len = hero ? 5.2 : 3.4;
        const tipX = x + fx * len, tipY = y + fz * len;
        ctx.globalAlpha = a.kind === 'jump' ? 0.95 : 0.62;
        if (a.kind === 'jump') ctx.strokeStyle = '#ffd36b'; else ctx.strokeStyle = 'rgba(226,252,255,0.66)';
        ctx.beginPath();
        ctx.moveTo(x - fx * len - fz * len * 0.62, y - fz * len + fx * len * 0.62);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(x - fx * len + fz * len * 0.62, y - fz * len - fx * len * 0.62);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Flyable jump kickers: gold wedge foot→lip plus the dashed flight path to the landing point.
    const ramps = Array.isArray(track.jumpRamps) ? track.jumpRamps : [];
    const jumps = Array.isArray(track.jumps) ? track.jumps : [];
    if (ramps.length) {
      for (const r of ramps) {
        const foot = r.foot, lip = r.lip, target = r.target;
        if (!foot || !lip || !Number.isFinite(Number(foot.x)) || !Number.isFinite(Number(lip.x))) continue;
        const dx = Number(lip.x) - Number(foot.x), dz = Number(lip.z) - Number(foot.z);
        const len = Math.hypot(dx, dz) || 1;
        const ux = dx / len, uz = dz / len;
        const hw = Math.max(hero ? 3.2 : 2.2, (Number(r.halfWidth) || 16) * layout.scale);
        const [fx, fy] = layout.project(foot.x, foot.z);
        const [lx, ly] = layout.project(lip.x, lip.z);
        ctx.save();
        ctx.fillStyle = '#ffd36b';
        ctx.strokeStyle = 'rgba(60,36,0,0.9)';
        ctx.lineWidth = hero ? 1.2 : 0.8;
        ctx.beginPath();
        ctx.moveTo(fx - uz * hw, fy + ux * hw);
        ctx.lineTo(lx, ly);
        ctx.lineTo(fx + uz * hw, fy - ux * hw);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        if (target && Number.isFinite(Number(target.x)) && Number.isFinite(Number(target.z))) {
          const [tx, ty] = layout.project(target.x, target.z);
          ctx.strokeStyle = 'rgba(255,211,107,0.72)';
          ctx.lineWidth = hero ? 1.3 : 0.9;
          ctx.setLineDash(hero ? [3, 3] : [2, 2.4]);
          ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(tx, ty); ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath(); ctx.arc(tx, ty, hero ? 2.1 : 1.4, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();
      }
    } else {
      for (const j of jumps) {
        if (!Number.isFinite(Number(j.x)) || !Number.isFinite(Number(j.z))) continue;
        const [x, y] = layout.project(j.x, j.z);
        const r = hero ? 5.4 : 3.1;
        ctx.save();
        ctx.fillStyle = '#ffd36b';
        ctx.strokeStyle = 'rgba(60,36,0,0.9)';
        ctx.lineWidth = hero ? 1.2 : 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.92, y + r * 0.72); ctx.lineTo(x - r * 0.92, y + r * 0.72);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    // Energy bulwarks that must be cleared by air: hazard-red bars.
    const barriers = Array.isArray(track.barriers) ? track.barriers : [];
    for (const b of barriers) {
      if (!Number.isFinite(Number(b.x)) || !Number.isFinite(Number(b.z)) || !Number.isFinite(Number(b.halfSpan))) continue;
      const rx = Number(b.rx) || 1, rz = Number(b.rz) || 0, hs = Number(b.halfSpan);
      const [x1, y1] = layout.project(b.x - rx * hs, b.z - rz * hs);
      const [x2, y2] = layout.project(b.x + rx * hs, b.z + rz * hs);
      ctx.save();
      ctx.strokeStyle = '#ff5b5b';
      ctx.shadowColor = 'rgba(255,91,91,0.7)';
      ctx.shadowBlur = hero ? 7 : 4;
      ctx.lineWidth = hero ? 3.2 : 2.2;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.restore();
    }
  }

  _drawRoute(focus, time = 0) {
    const { ctx, layout, track } = this;
    if (!layout) return;
    const hero = this.options.hero;
    const pal = this._palette();
    if (hero) {
      // The circuit's own sky colour washes the hero panel so each map reads as itself.
      const wash = ctx.createLinearGradient(0, 0, 0, layout.height);
      wash.addColorStop(0, rgba(pal.sky, 0.55));
      wash.addColorStop(1, rgba(pal.road, 0.28));
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, layout.width, layout.height);
      const glow = ctx.createRadialGradient(layout.width * 0.55, layout.height * 0.42, 4, layout.width * 0.55, layout.height * 0.42, layout.width * 0.65);
      glow.addColorStop(0, rgba(pal.primary, 0.20));
      glow.addColorStop(0.58, rgba(pal.primary, 0.08));
      glow.addColorStop(1, 'rgba(2,9,20,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, layout.width, layout.height);
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // Wide soft shoulder in the pack's own asphalt colour.
    this._routePath(ctx, layout);
    ctx.strokeStyle = rgba(pal.road, 0.66);
    ctx.lineWidth = hero ? 19 : 12;
    ctx.shadowColor = rgba(pal.primary, 0.38);
    ctx.shadowBlur = hero ? 18 : 9;
    ctx.stroke();
    // Glowing rail in the circuit's own accent palette.
    this._routePath(ctx, layout);
    ctx.shadowBlur = hero ? 12 : 6;
    ctx.shadowColor = rgba(pal.primary, 0.65);
    const grad = ctx.createLinearGradient(0, 0, layout.width, layout.height);
    grad.addColorStop(0, pal.primary);
    grad.addColorStop(0.48, tint(pal.primary, 0.45));
    grad.addColorStop(0.76, pal.secondary);
    grad.addColorStop(1, pal.third);
    ctx.strokeStyle = grad;
    ctx.lineWidth = hero ? 8.5 : 5.2;
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Thin bright centre trace.
    this._routePath(ctx, layout);
    ctx.strokeStyle = 'rgba(226,252,255,0.76)';
    ctx.lineWidth = hero ? 1.7 : 1.1;
    ctx.setLineDash(hero ? [8, 10] : [4, 8]);
    ctx.lineDashOffset = hero ? -time * 14 : 0;
    ctx.stroke();
    ctx.setLineDash([]);

    if (hero) {
      // Subtle engineering grid behind the glowing circuit.
      ctx.save();
      ctx.globalAlpha = 0.15;
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 0.65;
      for (let x = 18; x < layout.width; x += 34) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, layout.height); ctx.stroke();
      }
      for (let y = 16; y < layout.height; y += 34) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(layout.width, y); ctx.stroke();
      }
      ctx.restore();
    }

    this._drawFeatures(layout, hero);

    // Checkpoints 01–03 at the centreline.
    track.checkpoints.forEach((cp, idx) => {
      const [x, y] = layout.project(cp.x, cp.z);
      const r = hero ? 11 : 5.4;
      ctx.save();
      ctx.shadowColor = rgba('#' + Number(cp.color).toString(16).padStart(6, '0'), 0.8);
      ctx.shadowBlur = hero ? 14 : 7;
      ctx.fillStyle = '#041422';
      ctx.beginPath(); ctx.arc(x, y, r + (hero ? 2.5 : 1.5), 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#' + Number(cp.color).toString(16).padStart(6, '0');
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = hero ? 2.4 : 1.8;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#effdff';
      ctx.font = `800 ${hero ? 13 : 8}px "Bahnschrift", "Segoe UI", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), x, y + 0.5);
      ctx.restore();
    });

    // START marker (cyan ring, S) and FINISH marker (gold diamond, F).
    const start = [layout.project(track.start.x, track.start.z), 'S', '#65efff', track.start.label];
    const finish = [layout.project(track.finish.x, track.finish.z), 'F', '#ffd36b', track.finish.label];
    for (const [[x, y], letter, color, label] of [finish, start]) {
      const r = hero ? 12 : 6.3;
      ctx.save();
      ctx.shadowColor = rgba(color, 0.9); ctx.shadowBlur = hero ? 14 : 8;
      ctx.fillStyle = '#051726'; ctx.strokeStyle = color; ctx.lineWidth = hero ? 2.6 : 1.8;
      ctx.beginPath();
      if (letter === 'F') {
        ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
      } else {
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill(); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = color; ctx.font = `800 ${hero ? 13 : 8.5}px "Bahnschrift", "Segoe UI", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(letter, x, y + 0.5);
      if (this.options.labels) {
        ctx.font = `700 ${hero ? 12 : 8.5}px "Microsoft YaHei", "Bahnschrift", sans-serif`;
        ctx.fillStyle = '#dff8ff';
        ctx.shadowColor = '#020a14'; ctx.shadowBlur = 4;
        const text = label === 'START' ? '起点' : '终点';
        ctx.textAlign = letter === 'S' ? 'left' : 'right';
        ctx.fillText(text, x + (letter === 'S' ? r + 6 : -(r + 6)), y + 1);
      }
      ctx.restore();
    }
    return layout;
  }

  _drawRacers(players) {
    const { ctx, layout } = this;
    if (!layout) return;
    const ordered = [...players].sort((a, b) => Number(!!a.local) - Number(!!b.local));
    for (const p of ordered) {
      if (!Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.z))) continue;
      const [rawX, rawY] = layout.project(p.x, p.z);
      const x = Math.max(8, Math.min(layout.width - 8, rawX));
      const y = Math.max(8, Math.min(layout.height - 8, rawY));
      const color = css(p.color);
      const dim = p.status === 'dnf' || p.connected === false;
      const hero = this.options.hero;
      ctx.save();
      ctx.globalAlpha = dim ? 0.3 : (hero ? 1 : (p.local ? RACER_STYLES.local.alpha : RACER_STYLES.rival.alpha));
      if (p.local) {
        const radius = hero ? 18 : RACER_STYLES.local.radius;
        ctx.shadowColor = rgba(color, 0.9); ctx.shadowBlur = hero ? 22 : RACER_STYLES.local.glow;
        ctx.fillStyle = rgba(color, 0.22);
        ctx.strokeStyle = rgba('#ffffff', 0.94); ctx.lineWidth = hero ? 2.2 : 1.7;
        ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(Math.cos(Number(p.yaw) || 0), Math.sin(Number(p.yaw) || 0)));
        const size = hero ? 10.5 : RACER_STYLES.local.arrowSize;
        ctx.beginPath();
        ctx.moveTo(size * 1.65, 0); ctx.lineTo(-size, size * 0.85); ctx.lineTo(-size * 0.48, 0); ctx.lineTo(-size, -size * 0.85); ctx.closePath();
        ctx.fillStyle = '#f6feff'; ctx.fill();
        ctx.strokeStyle = color; ctx.lineWidth = hero ? 2.8 : 2; ctx.stroke();
      } else {
        const radius = hero ? 6.2 : RACER_STYLES.rival.radius;
        ctx.shadowColor = rgba(color, 0.72); ctx.shadowBlur = hero ? 12 : RACER_STYLES.rival.glow;
        ctx.fillStyle = color;
        ctx.strokeStyle = 'rgba(3,14,25,0.9)'; ctx.lineWidth = hero ? 2.4 : 1.3;
        ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
  }

  draw(players = [], time = 0) {
    this.resize();
    const { ctx, layout, dpr } = this;
    if (!layout) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layout.width, layout.height);
    const focus = players.find((p) => p.local);
    this._drawRoute(focus, time);
    this._drawRacers(players);
  }

  /** Decorative home-page circuit with coloured ships cruising the real route. */
  drawPreview(time) {
    const palette = ['#39f3d2', '#59b9ff', '#ffb454', '#ff6b9e'];
    const players = palette.map((color, i) => {
      const frac = (0.09 + i * 0.205 + time * (0.009 + i * 0.0014)) % 1;
      const p = sampleRoute(this.track.route, frac);
      const ahead = sampleRoute(this.track.route, frac + 0.005);
      return { x: p.x, z: p.z, yaw: Math.atan2(ahead.x - p.x, ahead.z - p.z), color, local: i === 0, status: 'racing' };
    });
    this.draw(players, time);
  }
}

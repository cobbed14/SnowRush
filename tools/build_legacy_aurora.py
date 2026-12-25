#!/usr/bin/env python3
"""Import the ORIGINAL v7 AURORA VERTIGO circuit as v9 circuit 01 (aurora).

Provenance
----------
The snapshot under ``design/legacy-v7/`` is extracted verbatim from the backup
branch ``backup/v7.6-pre-rebase``, the last state of the game *before* v8
replaced the single global Aurora circuit with five homogenised circuits:

  arena-track.json     v7 AURORA SECTOR CIRCUIT centreline (268 samples),
                       start / finish / 3 checkpoints / 2 lane-divider barriers / grid
  aurora-v7.js         v7 gate descriptors (arch extents / colours / labels)
  aurora-vertigo.js    route + gates + the four v3 shortcut beziers reused by MAGLEAP
  aurora-jumps.js      v7 MAGLEAP definitions (tLeave / tMerge / arc per jump)
  collision-aurora.png v7 physics map  (R=255 road, R=160 wall, R=0 void)
  height-wide.png      v7 24-bit height map actually used by v7.6 high quality

v9 rule for circuit 01: **nothing is added, removed or repainted**.  The original
collision / height maps are used as-is (track=aurora runs the legacy v7 engine
pipeline: original maps, original runtime-painted MAGLEAP ramps, original lane
dividers, original deep-space world dressing, zero v8 props).  This module only
mirrors the original numbers into the pack payload so the lobby, HUD minimap,
manifests and tests can describe circuit 01 truthfully:

  * route / deck elevation / start / finish / 3 checkpoints / spawn  ← arena-track.json + height-wide.png
  * 2 lane-divider obstacles (divider-1 left, divider-2 right)       ← arena-track.json barriers
  * 4 MAGLEAP jumps + landing pads                                   ← aurora-jumps.js + aurora-vertigo.js
    (the exact runtime math of hexrush-jumps.js prepare() is replayed here)

The four original jump stations / target offsets / arcs and the two divider
stations / sides form ``LEGACY_PATTERN`` (attached to the build_tracks module
as ``bt.LEGACY_PATTERN``); tools/build-tracks.py reuses it for the two randomly
chosen circuits whose jumps and obstacles must follow the original pattern.
"""
from pathlib import Path
import hashlib
import json
import math
import re

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parent.parent
LEGACY_DIR = ROOT / "design" / "legacy-v7"
HEXGL_PUBLIC = ROOT / "client" / "public" / "hexgl"
LEGACY_TEX_REL = "textures/tracks/cityscape"

LEGACY_REF = "backup/v7.6-pre-rebase"
LEGACY_COMMIT = "8e8ecc9472056b21f26d398170f9101494663ea5"
LEGACY_FILES = ["arena-track.json", "aurora-v7.js", "aurora-vertigo.js", "aurora-jumps.js",
                "collision-aurora.png", "height-wide.png"]

# Deep-space palette of the original HUD / deck lighting (cyan key, amber warn).
THEME = {
    "pattern": "hex", "backdrop": "cosmos",
    "primary": 0x37E6FF, "secondary": 0x7B6CFF, "accent": 0x53FFC8, "edge": 0xBEF6FF,
    "roadA": 0x07182B, "roadB": 0x0D2F4A, "roadLine": 0x7FE9FF,
    "skyTop": 0x030A18, "skyMid": 0x0D2C4A, "skyBottom": 0x1D5A7A, "fog": 0x061423,
    "armor": 0x0B2236, "warn": 0xFFB454,
}

# Original v7 MAGLEAP ramp block (aurora-jumps.js). Re-read from the file below;
# these constants are only the sanity anchors that guard the parser.
EXPECTED_RAMP = {"length": 64, "halfWidth": 15, "rise": 12, "landingInset": 28, "lipScan": 55,
                 "minLaunchSpeed": 1.15, "cruiseSpeed": 5.4, "minFlightFrames": 110, "maxFlightFrames": 230}


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _js_round(v):
    """JavaScript Math.round (half toward +inf)."""
    return int(math.floor(float(v) + 0.5))


def _parse_legacy_jumps(path):
    """Minimal reader for the hand-written aurora-jumps.js object literal."""
    src = Path(path).read_text(encoding="utf-8")
    ramp_block = re.search(r"ramp:\s*\{(.*?)\}", src, re.S)
    assert ramp_block, "aurora-jumps.js: ramp block missing"
    ramp = {}
    for key in EXPECTED_RAMP:
        m = re.search(rf"\b{key}\s*:\s*(-?\d+(?:\.\d+)?)", ramp_block.group(1))
        assert m, f"aurora-jumps.js: ramp.{key} missing"
        ramp[key] = float(m.group(1)) if "." in m.group(1) else int(m.group(1))
    body = re.search(r"jumps:\s*\[(.*)\]\s*\}\s*;", src, re.S)
    assert body, "aurora-jumps.js: jumps array missing"
    jumps = []
    for blk in re.findall(r"\{[^{}]*\}", body.group(1), re.S):
        item = {}
        for key in ("id", "name", "nameZh", "tip", "short"):
            m = re.search(rf"\b{key}\s*:\s*'([^']*)'", blk)
            if m:
                item[key] = m.group(1)
        for key in ("arc", "tLeave", "tMerge"):
            m = re.search(rf"\b{key}\s*:\s*(-?\d+(?:\.\d+)?)", blk)
            assert m, f"aurora-jumps.js: jump.{key} missing"
            item[key] = float(m.group(1)) if "." in m.group(1) else int(m.group(1))
        jumps.append(item)
    assert len(jumps) == 4, f"aurora-jumps.js: expected 4 jumps, got {len(jumps)}"
    return ramp, jumps


def _load_vertigo(path):
    src = Path(path).read_text(encoding="utf-8")
    m = re.search(r"window\.HEXRUSH_CIRCUIT\s*=\s*(\{.*?\});\s*\n", src, re.S)
    assert m, "aurora-vertigo.js: HEXRUSH_CIRCUIT payload missing"
    return json.loads(m.group(1))


def _decode_hs(rgb):
    a = rgb.astype(np.int64)
    return a[..., 0] + a[..., 1] * 255 + a[..., 2] * 65025


def compute_legacy_magleap(legacy, vertigo, ramp, jump_defs):
    """Replay hexrush-jumps.js prepare() (v7 non-prebaked branch) on the legacy maps."""
    coll = np.asarray(Image.open(LEGACY_DIR / "collision-aurora.png").convert("RGB"))
    height = np.asarray(Image.open(LEGACY_DIR / "height-wide.png").convert("RGB"))
    W = int(coll.shape[0])
    assert coll.shape[0] == coll.shape[1] == 2048 and height.shape == coll.shape, "legacy maps must be 2048²"
    ratio = W / 6000.0
    coll_flat = coll.reshape(-1, 3)
    hval = _decode_hs(height).reshape(-1)

    def pixel_index(x, z):
        px = _js_round(W / 2 + x * ratio)
        py = _js_round(W / 2 + z * ratio)
        if px < 0 or py < 0 or px >= W or py >= W:
            return -1
        return py * W + px

    def deck_at(x, z):
        i = pixel_index(x, z)
        if i < 0:
            return 400.0
        v = int(hval[i])
        return v / 10.0 - 1.0 if v < 16777 else 400.0

    def bezier(sc, t):
        a = 1.0 - t
        return (a * a * sc["entry"][0] + 2 * a * t * sc["control"][0] + t * t * sc["exit"][0],
                a * a * sc["entry"][1] + 2 * a * t * sc["control"][1] + t * t * sc["exit"][1])

    route = np.asarray(legacy["route"], dtype=float)[:, :2]
    n = len(route) - 1
    seg = np.linalg.norm(np.diff(route, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    total = float(cum[-1])

    def nearest_route_tangent(x, z):
        d = (route[:n, 0] - x) ** 2 + (route[:n, 1] - z) ** 2
        best = int(np.argmin(d))
        prev = route[(best - 1) % n]
        nxt = route[(best + 1) % n]
        tx, tz = float(nxt[0] - prev[0]), float(nxt[1] - prev[1])
        length = math.hypot(tx, tz) or 1.0
        return tx / length, tz / length, best

    def station_of(x, z):
        best_d, best_s = 1e30, 0.0
        for i in range(n):
            a = route[i]
            ab = route[i + 1] - a
            denom = float(ab @ ab)
            t = 0.0 if denom <= 1e-12 else max(0.0, min(1.0, float(((x - a[0]) * ab[0] + (z - a[1]) * ab[1]) / denom)))
            px, pz = a[0] + ab[0] * t, a[1] + ab[1] * t
            dd = (px - x) ** 2 + (pz - z) ** 2
            if dd < best_d:
                best_d, best_s = dd, float((cum[i] + t * seg[i]) / total)
        return best_s

    shortcuts = {s["id"]: s for s in vertigo["shortcuts"]}
    out = []
    for jd in jump_defs:
        sc = shortcuts[jd["id"]]
        leave = bezier(sc, float(jd["tLeave"]))
        merge = bezier(sc, float(jd["tMerge"]))
        dx, dz = merge[0] - leave[0], merge[1] - leave[1]
        chord_old_leave = math.hypot(dx, dz)
        direction = (dx / chord_old_leave, dz / chord_old_leave)
        right = (direction[1], -direction[0])
        lip_dist = 0.0
        t = 0.0
        while t <= float(ramp["lipScan"]) + 1e-9:
            pi = pixel_index(leave[0] + direction[0] * t, leave[1] + direction[1] * t)
            if pi >= 0 and coll_flat[pi, 0] == 255:
                lip_dist = t
            elif t > 2:
                break
            t += 0.25
        lip = (leave[0] + direction[0] * lip_dist, leave[1] + direction[1] * lip_dist)
        foot = (lip[0] - direction[0] * float(ramp["length"]), lip[1] - direction[1] * float(ramp["length"]))
        foot_deck = deck_at(*foot)
        lip_deck = deck_at(*lip)
        target = (merge[0] + direction[0] * float(ramp["landingInset"]),
                  merge[1] + direction[1] * float(ramp["landingInset"]))
        target_deck = deck_at(*target)
        # NOTE: v7's original deck profile climbs above 400 world units, so the
        # JS sentinel check (`targetDeck >= 400`) also fires on legitimate high
        # decks; replay it verbatim, then validate the pixel directly.
        if target_deck >= 400:
            target = (merge[0] + direction[0] * 18, merge[1] + direction[1] * 18)
            target_deck = deck_at(*target)
        ti = pixel_index(*target)
        assert ti >= 0 and int(hval[ti]) < 16777, f"legacy jump {jd['id']}: landing pad is off the height map"
        land = nearest_route_tangent(*target)
        cp1 = (lip[0] + direction[0] * chord_old_leave * 0.34, lip[1] + direction[1] * chord_old_leave * 0.34)
        cp2 = (target[0] - land[0] * chord_old_leave * 0.40, target[1] - land[1] * chord_old_leave * 0.40)
        chord = math.hypot(target[0] - lip[0], target[1] - lip[1])
        path_len = 0.0
        ppx, ppz = lip
        for si in range(1, 25):
            u = si / 24.0
            v = 1.0 - u
            bx = v ** 3 * lip[0] + 3 * v * v * u * cp1[0] + 3 * v * u * u * cp2[0] + u ** 3 * target[0]
            bz = v ** 3 * lip[1] + 3 * v * v * u * cp1[1] + 3 * v * u * u * cp2[1] + u ** 3 * target[1]
            path_len += math.hypot(bx - ppx, bz - ppz)
            ppx, ppz = bx, bz
        frames = _js_round(max(float(ramp["minFlightFrames"]),
                               min(float(ramp["maxFlightFrames"]), path_len / float(ramp["cruiseSpeed"]))))
        out.append({
            "legacyId": jd["id"], "name": jd["name"], "nameZh": jd.get("nameZh", jd["name"]),
            "tip": jd.get("tip", ""), "short": jd.get("short", ""), "color": int(sc.get("color", 0x37E6FF)),
            "arc": int(jd["arc"]),
            "tLeave": jd["tLeave"], "tMerge": jd["tMerge"],
            "leave": {"x": round(leave[0], 2), "z": round(leave[1], 2)},
            "merge": {"x": round(merge[0], 2), "z": round(merge[1], 2)},
            "lipDist": lip_dist, "chordOld": round(chord_old_leave, 2),
            "foot": {"x": round(foot[0], 2), "z": round(foot[1], 2), "y": round(foot_deck, 2)},
            "lip": {"x": round(lip[0], 2), "z": round(lip[1], 2), "y": round(lip_deck, 2)},
            "target": {"x": round(target[0], 2), "z": round(target[1], 2), "y": round(target_deck, 2)},
            "x": round(lip[0], 2), "z": round(lip[1], 2),
            "dir": {"x": round(direction[0], 6), "z": round(direction[1], 6)},
            "right": {"x": round(right[0], 6), "z": round(right[1], 6)},
            "cp1": {"x": round(cp1[0], 2), "z": round(cp1[1], 2)},
            "cp2": {"x": round(cp2[0], 2), "z": round(cp2[1], 2)},
            "landingDir": {"x": round(land[0], 6), "z": round(land[1], 6), "index": land[2]},
            "halfWidth": int(ramp["halfWidth"]), "length": int(ramp["length"]), "rise": int(ramp["rise"]),
            "chord": round(chord, 2), "pathLength": round(path_len, 2),
            "flightFrames": frames, "flightSpeed": round(path_len / frames, 4),
            "footDeck": round(foot_deck, 2), "lipDeck": round(lip_deck, 2), "targetDeck": round(target_deck, 2),
            "launchDeckY": round(lip_deck + float(ramp["rise"]) + 0.18, 2),
            "station": round(station_of(*lip), 6),
            "footStation": round(station_of(*foot), 6),
            "targetStation": round(station_of(*target), 6),
            "barrierId": None,
        })
    out.sort(key=lambda r: r["station"])
    for i, r in enumerate(out):
        r["index"] = i
        r["jumpId"] = f"jump-{i + 1}"
        r["id"] = f"aurora-jump-{i + 1}"
    return out


def _gate_from_legacy(g, kind):
    keep = ["id", "station", "index", "x", "z", "tx", "tz", "rx", "rz", "halfWidth",
            "archHalfWidth", "archExtent", "deckExtent", "color", "label", "labelZh", "nameEn", "nameZh"]
    out = {"kind": kind}
    for k in keep:
        if k in g:
            out[k] = g[k]
    return out


def build_legacy_aurora(bt):
    """Build (pack, manifest) for v9 circuit 01 = untouched original v7 Aurora Vertigo."""
    legacy = json.loads((LEGACY_DIR / "arena-track.json").read_text(encoding="utf-8"))
    assert legacy.get("version") == 7, "legacy snapshot must be the v7 global map"
    vertigo = _load_vertigo(LEGACY_DIR / "aurora-vertigo.js")
    ramp, jump_defs = _parse_legacy_jumps(LEGACY_DIR / "aurora-jumps.js")
    assert ramp == EXPECTED_RAMP, f"aurora-jumps.js ramp changed: {ramp}"

    # The two physics maps are consumed verbatim from the legacy cityscape folder.
    tex_dir = HEXGL_PUBLIC / LEGACY_TEX_REL
    coll_path, height_path = tex_dir / "collision-aurora.png", tex_dir / "height-wide.png"
    for name, path in (("collision-aurora.png", coll_path), ("height-wide.png", height_path)):
        assert path.exists(), f"missing original map {path}"
        assert _sha256(path) == _sha256(LEGACY_DIR / name), \
            f"{path} diverged from the design/legacy-v7 snapshot ({name})"
    coll_src = np.asarray(Image.open(coll_path).convert("RGB"))
    height_src = np.asarray(Image.open(height_path).convert("RGB"))
    MAP = int(coll_src.shape[0])
    assert coll_src.shape == (MAP, MAP, 3) and height_src.shape == (MAP, MAP, 3)
    ratio = bt.RATIO
    height_val_src = _decode_hs(height_src)
    drivable = coll_src[..., 0] == 255
    assert np.all(height_val_src[drivable] < 16777), "legacy height must be valid on every drivable pixel"

    route = np.asarray(legacy["route"], dtype=float)
    assert np.allclose(route[0], route[-1]), "legacy route must be closed"
    n = len(route) - 1
    seg = np.linalg.norm(np.diff(route, axis=0), axis=1)
    arc_len = float(seg.sum())
    rad, _kappa = bt.radius_array(route[:-1])
    min_sep = 1e9
    for sep in range(int(0.07 * n), n // 2 + 1):
        dd = np.linalg.norm(route[:-1] - np.roll(route[:-1], -sep, axis=0), axis=1)
        min_sep = min(min_sep, float(dd.min()))

    def px_of(x, z):
        return int(round(MAP / 2 + x * ratio)), int(round(MAP / 2 + z * ratio))

    # Road half-width measured from the original collision map along the centreline.
    dist = ndi.distance_transform_edt(drivable)
    widths = np.array([dist[px_of(p[0], p[1])[1], px_of(p[0], p[1])[0]] * 2.0 / ratio for p in route[:-1]])
    half_width = round(float(np.median(widths)) / 2.0, 2)
    assert float(np.percentile(widths, 5)) > half_width * 1.7, "legacy road must keep full width along the centreline"

    def deck(x, z):
        px, py = px_of(x, z)
        v = int(height_val_src[py, px])
        assert v < 16777, f"deck probe off road ({x:.1f},{z:.1f})"
        return round(v / 10.0 - 1.0, 4)

    # ---- original gameplay descriptors (read-only mirror; maps stay untouched) ----
    jumps = compute_legacy_magleap(legacy, vertigo, ramp, jump_defs)
    assert [j["legacyId"] for j in jumps] == ["polar", "aurora", "titan", "zenith"], "unexpected legacy jump order"
    assert [j["arc"] for j in jumps] == [160, 140, 125, 100]
    for j in jumps:
        assert 0.0 < j["footStation"] < 0.99 and 0.0 < j["station"] < j["targetStation"] < 0.99
        for key in ("foot", "lip", "target"):
            px, py = px_of(j[key]["x"], j[key]["z"])
            assert coll_src[py, px, 0] == 255, f"legacy jump {j['legacyId']} {key} not on drivable road"
            assert int(height_val_src[py, px]) < 16777, f"legacy jump {j['legacyId']} {key} height invalid"
        assert j["flightFrames"] > 0 and j["chord"] > 500

    start = _gate_from_legacy(legacy["start"], "start")
    finish = _gate_from_legacy(legacy["finish"], "finish")
    checkpoints = [_gate_from_legacy(c, "checkpoint") for c in legacy["checkpoints"]]
    for g, (en, zh) in zip([start, finish], [("START LINE", "起点"), ("FINISH LINE", "终点")]):
        g.setdefault("nameEn", en)
        g.setdefault("nameZh", zh)

    grid = {"x": round(float(legacy["grid"]["x"]), 4), "z": round(float(legacy["grid"]["z"]), 4)}
    t0 = bt.route_tan(route, 0.0)
    grid_p = bt.route_at(route, 0.0)
    spawn = {"x": round(float(grid_p[0]), 4), "y": round(deck(grid_p[0], grid_p[1]) + 5.0, 4),
             "z": round(float(grid_p[1]), 4), "yaw": round(math.atan2(float(t0[0]), float(t0[1])), 6)}

    route_out = [[bt.r4(p[0]), bt.r4(p[1])] for p in route]
    route_y = [bt.r4(deck(p[0], p[1])) for p in route[:-1]]
    route_y.append(route_y[0])
    ys = np.asarray(route_y)
    max_step_grade = float(np.abs(np.diff(ys)).max() / (arc_len / n))
    seg_grade = float(np.max(np.abs(np.diff(ys)) / seg))
    lap_sec = round(bt.lap_estimate(route), 1)

    dividers = []
    for b in legacy.get("barriers", []):
        dv = {k: b[k] for k in ["id", "index", "side", "station", "routeIndex", "x", "z", "tx", "tz",
                                 "rx", "rz", "inner", "outer", "radius", "topHeight", "apron", "anchorOuter"] if k in b}
        dv["gridDistance"] = round(math.hypot(b["x"] - float(legacy["grid"]["x"]), b["z"] - float(legacy["grid"]["z"])), 2)
        dv["pattern"] = "legacy_dividers"
        dividers.append(dv)
    assert len(dividers) == 2 and [d["side"] for d in dividers] == [-1, 1]

    # Pattern reused by the two randomly chosen random circuits in build-tracks.py.
    pattern = {
        "source": "design/legacy-v7 (arena-track.json + aurora-vertigo.js + aurora-jumps.js)",
        "halfWidth": half_width, "lapLength": round(arc_len, 1),
        "ramp": dict(ramp),
        "jumps": [{
            "legacyId": j["legacyId"], "station": j["station"],
            "targetDelta": round((j["targetStation"] - j["station"]) % 1.0, 6), "arc": j["arc"],
            "chord": j["chord"], "flightFrames": j["flightFrames"],
        } for j in jumps],
        "obstacles": [{"id": d["id"], "station": d["station"], "side": d["side"],
                       "gridDistance": round(math.hypot(d["x"] - grid["x"], d["z"] - grid["z"]), 2)} for d in dividers],
        "obstacleProfile": {k: dividers[0][k] for k in ("inner", "outer", "radius", "topHeight", "apron", "anchorOuter")},
    }
    bt.LEGACY_PATTERN = pattern

    mechanics = {
        "type": "legacy", "id": "classic_sector", "nameEn": "AURORA VERTIGO", "nameZh": "初代回旋",
        "desc": "原始极光回旋原样运行：32.1 km 旧地形、原始出生点、三处检查点、两座分流岛障碍与四段 MAGLEAP 磁跃飞坡（极地/极光/泰坦/天顶），不叠加任何新版道具。",
    }
    title_en, title_zh = "AURORA VERTIGO", "极光回旋"
    subtitle = "初代经典 · 极光回旋深空天轨（原版）"
    tagline = ("v7 原始赛道原样还原：32.1 km 旧地形与高程、原始出生点、三处初代检查点、起步区两座琥珀分流岛，"
               "以及四段原版 MAGLEAP 磁跃飞坡（极地 / 极光 / 泰坦 / 天顶）与落点靶环；碰撞图、高度图与旧版深空场景未做任何改动。")

    pack = {
        "id": "aurora", "version": 8, "order": 1, "trackId": "aurora",
        "name": title_en, "nameZh": title_zh, "subtitle": subtitle, "tagline": tagline,
        "lapLength": round(arc_len, 1), "lapEstimateSec": lap_sec, "sampleStep": round(arc_len / n, 2),
        "halfWidth": half_width, "mapSize": MAP, "worldSize": bt.WORLD,
        "collisionUrl": f"{LEGACY_TEX_REL}/collision-aurora.png",
        "heightUrl": f"{LEGACY_TEX_REL}/height-wide.png",
        "spawn": spawn, "grid": grid,
        "route": route_out, "routeY": route_y,
        "elevation": {"min": round(float(ys.min()), 2), "max": round(float(ys.max()), 2),
                      "range": round(float(ys.max() - ys.min()), 2),
                      "maxGrade": round(max(seg_grade, max_step_grade), 5), "terms": [],
                      "source": "legacy height-wide.png"},
        "start": start, "finish": finish, "checkpoints": checkpoints,
        "barriers": [], "arrows": [],
        "jumps": {
            "pattern": "legacy", "runtime": "v7-magleap",
            "config": {k: ramp[k] for k in ("minLaunchSpeed", "cruiseSpeed", "minFlightFrames", "maxFlightFrames")},
            "ramps": jumps,
        },
        "terrain": {"base": 70.0, "features": [
            {"x": 1000.0, "z": 500.0, "amount": 640.0, "rx": 620.0, "rz": 640.0},
            {"x": -500.0, "z": -500.0, "amount": 260.0, "rx": 700.0, "rz": 600.0},
            {"x": 300.0, "z": 1200.0, "amount": 210.0, "rx": 680.0, "rz": 560.0},
            {"x": 300.0, "z": -1400.0, "amount": -80.0, "rx": 900.0, "rz": 600.0},
        ]},
        "theme": THEME,
        "startClearRadius": 300.0,
        "mechanics": mechanics, "boosts": [], "hazards": [], "pulseGates": [], "physics": None,
        "dividers": dividers,
        "jumpPattern": "legacy", "obstaclePattern": "legacy_dividers", "shape": "legacy-aurora-v7",
        "legacy": {
            "ref": LEGACY_REF, "commit": LEGACY_COMMIT, "version": legacy["version"],
            "trackId": legacy.get("trackId"), "name": legacy.get("name"),
            "routePoints": n, "runtime": "legacy-v7-pipeline",
            "snapshot": {f: _sha256(LEGACY_DIR / f) for f in LEGACY_FILES},
        },
    }

    manifest = {
        "version": bt.VERSION, "generator": "tools/build-tracks.py + legacy-v7 import (verbatim)", "id": "aurora",
        "name": pack["name"], "nameZh": pack["nameZh"], "shape": "legacy-aurora-v7",
        "shapeParams": {"source": "design/legacy-v7/arena-track.json", "ref": LEGACY_REF},
        "lapLength": pack["lapLength"], "lapEstimateSec": lap_sec,
        "samples": n, "sampleStep": pack["sampleStep"],
        "minRadius": round(float(rad.min()), 1), "minSelfClearance": round(min_sep, 1),
        "halfWidth": half_width, "widthPx": int(round(2.0 * half_width * ratio)),
        "bounds": {"x": [round(float(route[:, 0].min()), 1), round(float(route[:, 0].max()), 1)],
                   "z": [round(float(route[:, 1].min()), 1), round(float(route[:, 1].max()), 1)]},
        "elevation": {"min": pack["elevation"]["min"], "max": pack["elevation"]["max"],
                      "range": pack["elevation"]["range"], "maxGrade": pack["elevation"]["maxGrade"],
                      "terms": [], "source": "legacy height-wide.png"},
        "generation": {"kind": "legacy-v7-import", "seed": None, "symmetric": None},
        "jumpCount": len(jumps), "barrierCount": 0, "dividerCount": len(dividers), "arrowCount": 0,
        "obstacleCount": len(dividers),
        "jumpStations": [round(j["station"], 6) for j in jumps],
        "jumpPattern": "legacy", "obstaclePattern": "legacy_dividers",
        "arrowKinds": {},
        "mechanic": {"id": mechanics["id"], "type": mechanics["type"], "nameZh": mechanics["nameZh"],
                     "nameEn": mechanics["nameEn"], "boostCount": 0, "hazardCount": 0, "pulseGateCount": 0},
        "legacy": {**pack["legacy"], "untouchedPixels": 0, "totalPixels": MAP * MAP,
                   "dividerCount": len(dividers), "mapsVerbatim": True,
                   "jumps": [{"legacyId": j["legacyId"], "name": j["name"], "station": j["station"],
                              "footStation": j["footStation"], "targetStation": j["targetStation"],
                              "arc": j["arc"], "chord": j["chord"], "flightFrames": j["flightFrames"]}
                             for j in jumps]},
        "legacyPattern": pattern,
        "outputs": {
            "collision": {"path": f"client/public/hexgl/{LEGACY_TEX_REL}/collision-aurora.png",
                          "sha256": _sha256(coll_path), "bytes": coll_path.stat().st_size,
                          "verbatim": True, "roadPixels": int(drivable.sum()),
                          "ringPixels": int((coll_src[..., 0] == 160).sum())},
            "height": {"path": f"client/public/hexgl/{LEGACY_TEX_REL}/height-wide.png",
                       "sha256": _sha256(height_path), "bytes": height_path.stat().st_size, "verbatim": True},
        },
    }
    print(f"\n=== aurora · ORIGINAL v7 AURORA VERTIGO (verbatim from {LEGACY_REF}) ===")
    print(f"  route: N={n} lap={arc_len:.1f} halfWidth={half_width} minR={rad.min():.1f} minSep={min_sep:.1f} est={lap_sec}s")
    print(f"  elevation: {pack['elevation']['min']}–{pack['elevation']['max']} (range {pack['elevation']['range']}), "
          f"grade max {pack['elevation']['maxGrade']:.3f}, station-grade {max_step_grade:.3f}")
    print(f"  maps: verbatim collision-aurora.png + height-wide.png (0 pixels repainted)")
    print(f"  jumps={len(jumps)} (MAGLEAP v7) dividers={len(dividers)} barriers=0 arrows=0")
    for j in jumps:
        print(f"    {j['legacyId']:6s} lip s={j['station']:.4f} target s={j['targetStation']:.4f} arc={j['arc']} "
              f"chord={j['chord']:.0f} frames={j['flightFrames']}")
    for d in dividers:
        print(f"    {d['id']} side={d['side']:+d} station={d['station']} inner={d['inner']} outer={d['outer']} radius={d['radius']}")
    return pack, manifest

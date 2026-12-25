#!/usr/bin/env python3
"""HexRush v9 — FIVE THEMED CIRCUIT PACK generator (1 legacy import + 4 redesigned).

Builds five complete, independent race tracks from scratch (offline, deterministic):

  * closed centreline: smooth spline -> uniform arc-length resample -> curvature
    relief pass, so every corner is drivable at speed (min radius >= 95 world);
  * terrain elevation field (base + gaussian ridges) baked into a 2048² 24-bit
    height map; collision map uses R=255 drivable, R=160 solid wall/obstacle,
    R=0 fatal void, and the height map is invalid (>= 16777) over the void;
  * three JUMP OBSTACLES per track (kicker ramp -> bulwark barrier across the
    road with narrow side bypasses -> landing pad), all resolved by the existing
    MAGLEAP jumpSystem in ShipControls;
  * data-driven DIRECTION ARROWS around the lap (straight / left / right before
    bends + jump arrows before each kicker);
  * START / 3 CHECKPOINT / FINISH timing gates;
  * a fully authored THEME per track (volcano / cyber city / forest / desert / deep-space cosmos)
    with its own road & ground pattern, sky backdrop, scenery set and signature gameplay mechanic
    (boost pads, pulse gates, drift overcharge or sand hazards);
  * legacy import: circuit 01 (aurora) is rebuilt from the v7 backup snapshot via build_legacy_aurora.py.

Outputs
  client/public/hexgl/textures/tracks/<id>/{collision,height}.png
  client/public/hexgl/data/track-packs.js       (window.HEXRUSH_TRACK_PACKS)
  client/public/hexgl/data/tracks-index.json    (arena / solo pickers)
  client/public/hexgl/data/arena-tracks.json    (minimap payloads for arena client)
  design/exports/track-<id>.json                (per-track manifest, hashes)
  design/exports/tracks-v8.json                 (summary manifest)
  design/previews/tracks-v8-overview.png        (visual route overview)
"""
from pathlib import Path
import hashlib
import json
import math
import random

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "client" / "public" / "hexgl"
DATA_DIR = PUBLIC / "data"
TEX_ROOT = PUBLIC / "textures" / "tracks"
EXPORTS = ROOT / "design" / "exports"
PREVIEWS = ROOT / "design" / "previews"

MAP = 2048
WORLD = 6000.0
RATIO = MAP / WORLD
SPACING = 30.0
RING_WORLD = 9.0
GATE_EXTRA = 5.0
BYPASS_MIN = 24.0  # each side lane is at least this wide so a kicker is always optional
BULWARK_HALF = 19.6  # kicker halfWidth 17 + 2.6: bulwark covers only the kicker corridor
BARRIER_THICK = 4.5
BARRIER_HEIGHT = 11.0
RAMP = {"length": 74.0, "halfWidth": 17.0, "rise": 12.0, "edgePad": 1.4}
JUMP = {"minLaunchSpeed": 1.15, "cruiseSpeed": 5.4, "minFlightFrames": 110, "maxFlightFrames": 230, "barrierOffset": 36.0}
START_STATION = 0.004
FINISH_STATION = 0.012
CP_STATIONS = [0.25, 0.50, 0.75]
START_CLEAR = 380.0
INVALID_HEIGHT = 20000
VERSION = 8
RELIEF_RMIN = 124.0
LAP_MIN_SEC = 78.0
LAP_MAX_SEC = 114.0
# v8.2 elevated viaduct circuits: deck height follows a periodic profile along the
# lap (climb / tier / descent, like the stock Cityscape skyline track), scaled so
# the steepest ramp never exceeds GRADE_MAX.
GRADE_MAX = 0.16
ELEV_FLOOR = 90.0
ELEV_SPAN_MAX = 920.0
ELEV_MIN_RANGE = 280.0
ELEV_STEP = 2.0  # dense centreline sampling (world units) for the height field
# v9: circuits 02-05 are seeded random loops. A seeded random draw also picks the
# two circuits whose jumps + obstacles copy the original v7 aurora pattern.
LEGACY_PATTERN_SEED = 20261226
LEGACY_PATTERN = None  # attached by build_legacy_aurora.build_legacy_aurora()

# --------------------------------------------------------------------------- #
# Track specifications (routes are all topologically different)
# --------------------------------------------------------------------------- #
TRACKS = [
    {
        "id": "magma", "order": 2, "name": "CINDER CALDERA", "nameZh": "赤焰火山",
        "subtitle": "火山熔岩 · 随机生成玄武岩环道",
        "tagline": "由随机种子生成的火山口环道：非对称弯序穿过 90–612 的熔岩阶地（最大坡度 16%），没有任何规则的放射或镜像图形。本条沿用原始极光回旋的飞跃与障碍模式——四段 MAGLEAP 飞坡按原版的站位比例、弧高（160 / 140 / 125 / 100）与落点跨度排布，起步区左、右各设一座琥珀分流岛（原版胶囊剖面），不再立能量闸；六条熔岩喷流加速带保持不变（四段飞坡前各一条 + 两条长直道）。",
        "shape": "random", "align": "straightest",
        "shapeParams": {"seed": 13, "R0": 1750.0, "K": 14, "ncomp": 8, "amp": 0.80, "decay": 0.35, "calm": 0.62, "lo": 700.0, "hi": 2450.0},
        "elevation": {"base": 0.0, "terms": [
            {"k": 1, "amp": 0.72, "phase": -1.4, "sharp": 1.5},
            {"k": 2, "amp": 0.40, "phase": 0.5, "sharp": 1.7},
            {"k": 4, "amp": 0.10, "phase": 0.3, "sharp": 1.5},
        ]},
        "pattern": "basalt", "backdrop": "volcano",
        "halfWidth": 48.0, "arrowCount": 26,
        "terrain": {"base": 64.0, "features": [
            {"x": 0, "z": 0, "amount": 380, "rx": 980, "rz": 980},
            {"x": -2050, "z": 900, "amount": 210, "rx": 520, "rz": 620},
            {"x": 1750, "z": 1850, "amount": 190, "rx": 560, "rz": 520},
            {"x": 1950, "z": -1650, "amount": -60, "rx": 700, "rz": 700},
        ]},
        "jumps": [
            {"name": "EMBER LEAP", "nameZh": "余烬飞跃", "tip": "原版飞跃模式 · 第 1 段（弧高 160）", "focus": 0.115, "arc": 114, "chord": 610, "color": 0xFF6A2A},
            {"name": "CINDER VAULT", "nameZh": "烬核跃迁", "tip": "原版飞跃模式 · 第 2 段（弧高 140）", "focus": 0.360, "arc": 108, "chord": 590, "color": 0xFFC24D},
            {"name": "INFERNO SOAR", "nameZh": "炼狱腾空", "tip": "原版飞跃模式 · 第 3 段（弧高 125）", "focus": 0.605, "arc": 120, "chord": 620, "color": 0xFF3B3B},
            {"name": "RIFT BREAK", "nameZh": "裂谷突破", "tip": "原版飞跃模式 · 第 4 段（弧高 100）", "focus": 0.845, "arc": 112, "chord": 600, "color": 0xFF8A3D},
        ],
        "mechanic": {
            "type": "boostPads", "id": "thermal_vents", "nameEn": "THERMAL VENTS", "nameZh": "熔岩喷流",
            "desc": "六条熔岩喷流加速带：踩中即获得短暂超频推进（+0.9 档、1.2 秒），每条喷流冷却 2 秒；四段飞跃前各有一条，另两条藏在长直道内侧线。",
            "params": {"length": 84.0, "halfWidth": 15.0, "strength": 0.9, "holdFrames": 70, "freePads": 2},
        },
        "checkpoints": [
            {"nameEn": "EMBER GATE", "nameZh": "余烬门", "color": 0xFF6A2A},
            {"nameEn": "CINDER GATE", "nameZh": "烬核门", "color": 0xFFC24D},
            {"nameEn": "MAGMA GATE", "nameZh": "熔岩门", "color": 0xFF3B3B},
        ],
        "theme": {
            "pattern": "basalt", "backdrop": "volcano",
            "primary": 0xFF5A1F, "secondary": 0xFFB03A, "accent": 0xFF2E1A, "edge": 0xFFE2B8,
            "roadA": 0x140D0B, "roadB": 0x2B1813, "roadLine": 0xFF7A2E,
            "skyTop": 0x150607, "skyMid": 0x45130A, "skyBottom": 0xD9541A, "fog": 0x23100B,
            "armor": 0x2A1612, "warn": 0xFFE066,
        },
    },
    {
        "id": "neon", "order": 3, "name": "NEON METROPOLIS", "nameZh": "霓虹都会",
        "subtitle": "赛博雨夜 · 棋盘街区霓虹高架",
        "tagline": "雨夜赛博都会的八条双向大道被四处街块凸角切成交替直角减速弯，高架在 90–488 的楼宇间六次起落（落差 398、最大坡度 16%）。三座霓虹检查点门即脉冲门：每次干净穿过检查点都会触发 1.3 秒脉冲超频，把直线速度带进下一个街口；四道激光闸可飞跃亦可绕行。",
        "shape": "grid", "align": "straightest",
        "shapeParams": {"half": 1480.0, "dz": 300.0, "passes": 8,
                        "bumps": [[1, 340.0, 220.0, 130.0], [3, -200.0, 220.0, 130.0], [4, -520.0, 220.0, 130.0], [6, 300.0, 220.0, 130.0]]},
        "elevation": {"base": 0.0, "terms": [
            {"k": 6, "amp": 0.30, "phase": 1.1, "sharp": 1.3},
            {"k": 2, "amp": 0.45, "phase": -0.7, "sharp": 1.4},
            {"k": 1, "amp": 0.35, "phase": 1.9, "sharp": 1.3},
        ]},
        "pattern": "cyber", "backdrop": "cyber",
        "halfWidth": 46.0, "arrowCount": 28,
        "terrain": {"base": 70.0, "features": [
            {"x": -760, "z": 320, "amount": 90, "rx": 760, "rz": 820},
            {"x": 620, "z": -380, "amount": 130, "rx": 700, "rz": 700},
            {"x": 1250, "z": 760, "amount": -40, "rx": 800, "rz": 600},
        ]},
        "jumps": [
            {"name": "LASER LEAP", "nameZh": "激光飞跃", "tip": "霓虹大道 · 冲坡越过光闸", "focus": 0.115, "arc": 110, "chord": 600, "color": 0xFF3BD4},
            {"name": "PULSE VAULT", "nameZh": "脉冲跃迁", "tip": "直线中段 · 贴线起跳", "focus": 0.360, "arc": 118, "chord": 620, "color": 0x27E0FF},
            {"name": "SYNTH SOAR", "nameZh": "合成腾空", "tip": "街块绕行后 · 飞越光障", "focus": 0.605, "arc": 112, "chord": 600, "color": 0x7C4DFF},
            {"name": "GRID BREAK", "nameZh": "街区突破", "tip": "末段直道 · 全速腾空", "focus": 0.845, "arc": 110, "chord": 590, "color": 0xFF6BE1},
        ],
        "mechanic": {
            "type": "pulseGates", "id": "checkpoint_pulse", "nameEn": "PULSE GATES", "nameZh": "检查点脉冲",
            "desc": "三座检查点门同时是脉冲门：向前穿过任一检查点即获得 +0.85 档、1.3 秒脉冲超频；同一扇门每圈只触发一次。",
            "params": {"amount": 0.85, "holdFrames": 80},
        },
        "checkpoints": [
            {"nameEn": "LASER GATE", "nameZh": "激光门", "color": 0xFF3BD4},
            {"nameEn": "PULSE GATE", "nameZh": "脉冲门", "color": 0x27E0FF},
            {"nameEn": "SYNTH GATE", "nameZh": "合成门", "color": 0x7C4DFF},
        ],
        "theme": {
            "pattern": "cyber", "backdrop": "cyber",
            "primary": 0xFF2E88, "secondary": 0x18E0FF, "accent": 0xFFE14D, "edge": 0xE8F4FF,
            "roadA": 0x090B11, "roadB": 0x161B26, "roadLine": 0x35E6FF,
            "skyTop": 0x05060E, "skyMid": 0x131A33, "skyBottom": 0x4E2B63, "fog": 0x0B0E1A,
            "armor": 0x1B2030, "warn": 0xFFD23F,
        },
    },
    {
        "id": "cryo", "order": 4, "name": "VERDANT MAW", "nameZh": "幽林秘境",
        "subtitle": "萤光森林 · 随机生成林间环道",
        "tagline": "由随机种子生成的林间环道：非对称弯序在古树巨根之间盘绕（90–385、落差约 295、最大坡度 16%），没有固定花环或对称瓣形。这里是漂移者的主场：漂移充能速度提升 70%、起漂门槛降低，松手 mini-boost 来得更快；四段 MAGLEAP 飞坡与四道藤蔓能量闸仍可飞越亦可走两侧宽车道。",
        "shape": "random", "align": "straightest",
        "shapeParams": {"seed": 78, "R0": 1750.0, "K": 14, "ncomp": 8, "amp": 0.80, "decay": 0.35, "calm": 0.62, "lo": 700.0, "hi": 2450.0},
        "elevation": {"base": 0.0, "terms": [
            {"k": 5, "amp": 0.28, "phase": 0.85, "sharp": 1.4},
            {"k": 2, "amp": 0.45, "phase": -1.15, "sharp": 1.5},
            {"k": 1, "amp": 0.28, "phase": 0.35, "sharp": 1.4},
        ]},
        "pattern": "moss", "backdrop": "forest",
        "halfWidth": 46.0, "arrowCount": 24,
        "terrain": {"base": 66.0, "features": [
            {"x": 0, "z": 0, "amount": -70, "rx": 900, "rz": 900},
            {"x": -1020, "z": 620, "amount": 230, "rx": 720, "rz": 780},
            {"x": 1120, "z": -520, "amount": 200, "rx": 700, "rz": 660},
            {"x": 420, "z": 1420, "amount": 160, "rx": 640, "rz": 600},
        ]},
        "jumps": [
            {"name": "JADE LEAP", "nameZh": "翡翠飞跃", "tip": "林间环道 · 冲坡越过藤闸", "focus": 0.116, "arc": 112, "chord": 590, "color": 0x58E07A},
            {"name": "PRISM VAULT", "nameZh": "棱镜跃迁", "tip": "随机弯序 · 贴线起跳", "focus": 0.360, "arc": 118, "chord": 610, "color": 0xF2C14E},
            {"name": "FROST SOAR", "nameZh": "林冠腾空", "tip": "林冠起伏 · 飞越藤障", "focus": 0.606, "arc": 110, "chord": 590, "color": 0x9BFF6A},
            {"name": "SHARD DIVE", "nameZh": "落叶俯冲", "tip": "外段直道 · 全速起跳", "focus": 0.846, "arc": 114, "chord": 600, "color": 0x6DFFB0},
        ],
        "physics": {"driftChargeRate": 0.034, "driftMinCharge": 0.24},
        "mechanic": {
            "type": "driftOvercharge", "id": "drift_overcharge", "nameEn": "DRIFT OVERCHARGE", "nameZh": "藤脉回流",
            "desc": "森林赛道的漂移充能速率由 0.020 提升到 0.034（×1.7），起漂门槛由 0.30 降到 0.24：更短的漂移即可换来 mini-boost，但基础极速与其他赛道一致。",
            "params": {"driftChargeRate": 0.034, "driftMinCharge": 0.24},
        },
        "checkpoints": [
            {"nameEn": "JADE GATE", "nameZh": "翡翠门", "color": 0x58E07A},
            {"nameEn": "PRISM GATE", "nameZh": "棱镜门", "color": 0xF2C14E},
            {"nameEn": "FROST GATE", "nameZh": "林冠门", "color": 0x9BFF6A},
        ],
        "theme": {
            "pattern": "moss", "backdrop": "forest",
            "primary": 0x58E07A, "secondary": 0xF2C14E, "accent": 0x9BFF6A, "edge": 0xE6FFD8,
            "roadA": 0x0E1A12, "roadB": 0x1D3222, "roadLine": 0x9BE37A,
            "skyTop": 0x0A2320, "skyMid": 0x1F5042, "skyBottom": 0xE8B25E, "fog": 0x16302A,
            "armor": 0x27361F, "warn": 0xFFD86B,
        },
    },
    {
        "id": "solar", "order": 5, "name": "DUNE EMPIRE", "nameZh": "流金沙海",
        "subtitle": "烈日沙海 · 六瓣回旋沙丘花环",
        "tagline": "六瓣回旋沙丘花环在烈日下舒展：每瓣外缘扫上沙丘脊线，瓣间深谷回落到 90 沙谷，风蚀旋剪把六条花瓣扭成螺旋沙纹（落差约 365、最大坡度 16%），是全场平均速度最高的赛道。六个流沙陷坑埋在每瓣急弯外侧的宽线上——贴内线走可完全避开，贪宽线则会被每秒 1.6 档地拖慢；四道岩闸可飞跃亦可绕行。",
        "shape": "rose", "align": "straightest",
        "shapeParams": {"R0": 1500.0, "d": 0.52, "k": 6, "phase": 0.2, "swirl": 0.35},
        "elevation": {"base": 0.0, "terms": [
            {"k": 3, "amp": 0.55, "phase": 0.5, "sharp": 1.3},
            {"k": 2, "amp": 0.42, "phase": 1.0, "sharp": 1.4},
            {"k": 1, "amp": 0.30, "phase": 0.2, "sharp": 1.4},
        ]},
        "pattern": "sand", "backdrop": "desert",
        "halfWidth": 50.0, "arrowCount": 24,
        "terrain": {"base": 64.0, "features": [
            {"x": -820, "z": -820, "amount": 150, "rx": 900, "rz": 720},
            {"x": 920, "z": 700, "amount": -62, "rx": 900, "rz": 800},
            {"x": 620, "z": -1240, "amount": 220, "rx": 660, "rz": 620},
            {"x": -1180, "z": 880, "amount": 170, "rx": 640, "rz": 620},
        ]},
        "jumps": [
            {"name": "HELIOS LEAP", "nameZh": "日冕飞跃", "tip": "沙海外弧 · 冲坡越过岩闸", "focus": 0.116, "arc": 116, "chord": 610, "color": 0xFFB347},
            {"name": "ORBIT VAULT", "nameZh": "轨道跃迁", "tip": "沙脊直道 · 贴线起跳", "focus": 0.360, "arc": 112, "chord": 600, "color": 0x2EC4B6},
            {"name": "NOVA SOAR", "nameZh": "新星腾空", "tip": "内圈回旋 · 飞越岩障", "focus": 0.605, "arc": 122, "chord": 630, "color": 0xFFE08A},
            {"name": "DUNE BREAK", "nameZh": "沙丘突破", "tip": "回程沙谷 · 全速腾空", "focus": 0.846, "arc": 114, "chord": 600, "color": 0xFFD36B},
        ],
        "mechanic": {
            "type": "hazards", "id": "sand_pits", "nameEn": "SAND PITS", "nameZh": "流沙陷坑",
            "desc": "六个流沙陷坑（80×20 世界单位）位于急弯外侧的宽线上：驶入后每帧被拖慢 1.6 档/秒（最低保留 0.35 档），贴内线过弯可完全避开。",
            "params": {"count": 6, "length": 80.0, "halfWidth": 10.0, "drag": 1.6, "minSpeed": 0.35},
        },
        "checkpoints": [
            {"nameEn": "HELIOS GATE", "nameZh": "日冕门", "color": 0xFFB347},
            {"nameEn": "ORBIT GATE", "nameZh": "绿洲门", "color": 0x2EC4B6},
            {"nameEn": "NOVA GATE", "nameZh": "新星门", "color": 0xFFE08A},
        ],
        "theme": {
            "pattern": "sand", "backdrop": "desert",
            "primary": 0xFFB347, "secondary": 0x2EC4B6, "accent": 0xFFE08A, "edge": 0xFFF3D0,
            "roadA": 0x3A2A17, "roadB": 0x6B4B26, "roadLine": 0xFFE0A0,
            "skyTop": 0x1E6FB8, "skyMid": 0x63B7E8, "skyBottom": 0xF7D9A0, "fog": 0xE0B77A,
            "armor": 0x6B4A28, "warn": 0xFF6B35,
        },
    },
]



def legacy_pattern_ids():
    """Seeded original-pattern pick retained from v9.0: the draw over the four
    formerly-random circuits (magma, neon, cryo, solar) picks magma + neon; neon was
    restored to its original symmetric grid layout in v9.1, so magma is the circuit
    that keeps the original v7 aurora jump + obstacle pattern."""
    draw_pool = sorted(["magma", "neon", "cryo", "solar"])
    rng = random.Random(LEGACY_PATTERN_SEED)
    picked = sorted(rng.sample(draw_pool, 2))
    random_ids = {s["id"] for s in TRACKS if s["shape"] == "random"}
    active = [i for i in picked if i in random_ids]
    assert active and all(i in random_ids for i in active)
    return active



# --------------------------------------------------------------------------- #
# Geometry helpers
# --------------------------------------------------------------------------- #
def unit(v):
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else np.array([0.0, 0.0])


def centripetal_closed(pts, subdiv=48, alpha=0.5):
    P = np.asarray(pts, dtype=float)
    n = len(P)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = P[(i - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n]
        t0 = 0.0
        t1 = t0 + max(1e-6, np.linalg.norm(p1 - p0)) ** alpha
        t2 = t1 + max(1e-6, np.linalg.norm(p2 - p1)) ** alpha
        t3 = t2 + max(1e-6, np.linalg.norm(p3 - p2)) ** alpha
        for k in range(subdiv):
            t = t1 + (t2 - t1) * k / subdiv
            a1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
            a2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
            a3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
            b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2
            b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3
            c = (t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2
            out.append(c)
    return np.asarray(out)


def resample_closed(dense, spacing=SPACING):
    d = np.asarray(dense, dtype=float)
    if np.allclose(d[0], d[-1]):
        d = d[:-1]
    nxt = np.roll(d, -1, axis=0)
    seg = np.linalg.norm(nxt - d, axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    length = float(cum[-1])
    n = max(80, int(round(length / spacing)))
    step = length / n
    out = []
    j = 0
    n0 = len(d)
    for i in range(n):
        s = i * step
        while j < n0 - 1 and cum[j + 1] <= s:
            j += 1
        t = (s - cum[j]) / max(seg[j], 1e-9)
        out.append(d[j] + (d[(j + 1) % n0] - d[j]) * t)
    out.append(out[0].copy())
    return np.asarray(out)


def radius_array(open_pts):
    a = np.roll(open_pts, 1, axis=0)
    b = np.roll(open_pts, -1, axis=0)
    t1 = open_pts - a
    t2 = b - open_pts
    l1 = np.linalg.norm(t1, axis=1)
    l2 = np.linalg.norm(t2, axis=1)
    cosang = np.sum(t1 * t2, axis=1) / (l1 * l2 + 1e-12)
    ang = np.arccos(np.clip(cosang, -1.0, 1.0))
    kappa = ang / ((l1 + l2) * 0.5 + 1e-9)
    return 1.0 / np.maximum(kappa, 1e-9), kappa


def curvature_relief(route, rmin=108.0, max_iters=400):
    """Round off curvature spikes (round corners -> drivable radius)."""
    r = route[:-1].copy()
    n = len(r)
    for _ in range(max_iters):
        rad, _k = radius_array(r)
        if float(rad.min()) >= rmin:
            break
        bad = rad < rmin
        w = np.zeros(n)
        for sh in range(-4, 5):
            w = np.maximum(w, np.roll(bad.astype(float), sh) * max(0.0, 1.0 - abs(sh) / 5.0))
        lam = np.clip((rmin - rad) / rmin, 0.0, 1.0)
        w = np.maximum(w * 0.35, lam * 0.5)
        avg = 0.5 * (np.roll(r, 1, axis=0) + np.roll(r, -1, axis=0))
        r = r + (avg - r) * w[:, None]
    out = resample_closed(np.vstack([r, r[:1]]))
    return out


def _rot_pts(P, ang_deg):
    a = math.radians(ang_deg)
    c, s = math.cos(a), math.sin(a)
    return np.stack([P[:, 0] * c - P[:, 1] * s, P[:, 0] * s + P[:, 1] * c], axis=1)


def serpentine_dense(m=6, half=1780.0, dz=360.0, wave=80.0, cycles=2.6, jog=0.0, jogc=1.0,
                     phase=0.0, npass=260, narc=72, ang=0.0):
    """Closed snake back-and-forth across X: m even passes with sinuous S-curves,
    round U-turns between passes and an outer return lane on the left edge."""
    assert m % 2 == 0 and m >= 4
    zc = (m - 1) * dz / 2.0
    pts = []
    r = dz / 2.0
    for i in range(m):
        zi = i * dz - zc
        u = np.linspace(0, 1, npass, endpoint=False)
        env = np.sin(np.pi * u) ** 2
        w = wave * np.sin(2 * np.pi * cycles * u + phase) + jog * np.tanh(3.0 * np.sin(2 * np.pi * jogc * u + phase))
        x = -half + 2 * half * u
        z = zi + env * w
        lane = np.stack([x, z], axis=1)
        if i % 2 == 1:
            lane = lane[::-1]
        pts.extend(lane.tolist())
        if i < m - 1:
            mid = zi + r
            t = np.linspace(0, np.pi, narc + 1)[1:-1]
            px = (half + r * np.sin(t)) if i % 2 == 0 else (-half - r * np.sin(t))
            pz = mid - r * np.cos(t)
            pts.extend(np.stack([px, pz], axis=1).tolist())
    xo = -half - dz
    pts.append((xo, zc))
    t = np.linspace(0, np.pi / 2, narc + 1)[1:]
    pts.extend(np.stack([xo - r * np.sin(t), (zc - r) + r * np.cos(t)], axis=1).tolist())
    t = np.linspace(0, np.pi / 2, narc + 1)[1:]
    pts.extend(np.stack([xo - r * np.cos(t), (-zc + r) - r * np.sin(t)], axis=1).tolist())
    pts.append((-half, -zc))
    P = np.asarray(pts, dtype=float)
    return _rot_pts(P, ang) if ang else P


def grid_dense(half=1440.0, dz=290.0, passes=8, bumps=()):
    """Orthogonal city-block maze: even count of straight avenues joined by 90-degree
    connectors, optional rectangular block detours (pass_index, x_center, width, depth)."""
    zc = (passes - 1) * dz / 2.0
    pts = []

    def emit(seq):
        n = max(4, int(round(float(np.hypot(seq[-1][0] - seq[0][0], seq[-1][1] - seq[0][1])) / 22.0)))
        a0, b0 = np.array(seq[0], float), np.array(seq[-1], float)
        for k in range(n):
            pts.append(a0 + (b0 - a0) * k / n)

    for p in range(passes):
        z = p * dz - zc
        seq = [(-half, z)]
        bp = sorted([b for b in bumps if b[0] == p], key=lambda b: b[1] * (1 if p % 2 == 0 else -1))
        for (_pi, xc, w, dep) in bp:
            seq += [(xc - w / 2.0, z), (xc - w / 2.0, z + dep), (xc + w / 2.0, z + dep), (xc + w / 2.0, z)]
        seq.append((half, z))
        if p % 2 == 1:
            seq = seq[::-1]
        for i in range(len(seq) - 1):
            emit([seq[i], seq[i + 1]])
        if p < passes - 1:
            xe = half if p % 2 == 0 else -half
            emit([(xe, z), (xe, z + dz)])
    emit([(-half, zc), (-half - dz, zc)])
    emit([(-half - dz, zc), (-half - dz, -zc)])
    emit([(-half - dz, -zc), (-half, -zc)])
    return np.asarray(pts, dtype=float)


def cog_dense(R_base=1580.0, R_tip=2390.0, teeth=8, tooth_w=300.0, phase=0.0,
              ring_lobe=35.0, ring_k=12, narc=24):
    """Star-port ring with radial docking fingers: base ring (scalloped) plus trapezoid
    arms ending in 180-degree hairpins; corners are rounded by curvature relief."""
    a = math.asin(min(0.95, (tooth_w / 2.0) / R_base))
    rc = R_tip - tooth_w / 2.0
    pts = []
    for k in range(teeth):
        phi = phase + 2 * math.pi * k / teeth
        a0 = phi - a - (2 * math.pi / teeth - 2 * a) if k == 0 else phase + 2 * math.pi * (k - 1) / teeth + a
        ts = np.linspace(a0, phi - a, narc, endpoint=False)
        for th in ts:
            rr = R_base + ring_lobe * math.cos(ring_k * th)
            pts.append((rr * math.cos(th), rr * math.sin(th)))
        er = np.array([math.cos(phi), math.sin(phi)])
        et = np.array([-math.sin(phi), math.cos(phi)])
        s_in = R_base * math.cos(a)
        local = [(s_in, -tooth_w / 2.0), (rc, -tooth_w / 2.0)]
        for j in range(1, narc):
            u = math.pi * j / narc
            local.append((rc + (tooth_w / 2.0) * math.sin(u), -(tooth_w / 2.0) * math.cos(u)))
        local += [(rc, tooth_w / 2.0), (s_in, tooth_w / 2.0)]
        for (sx, tx) in local:
            pts.append(tuple(sx * er + tx * et))
    return np.asarray(pts, dtype=float)


def rose_dense(R0=1450.0, d=0.62, k=7, phase=0.2, samples=6000):
    """k-petal star flower: deep rounded petals folded in and out of the centre."""
    th = np.linspace(0, 2 * np.pi, samples, endpoint=False)
    r = R0 * (1.0 + d * np.cos(k * th + phase))
    return np.stack([r * np.cos(th), r * np.sin(th)], axis=1)


def star_dense(Rmid=1660.0, A=750.0, k=9, phase=0.0, samples=9000):
    """Sharp k-blade star ring: alternating outer spikes and inner notches (triangle polar wave)."""
    th = np.linspace(0, 2 * np.pi, samples, endpoint=False)
    x = ((k * th + phase) / (2 * np.pi)) % 1.0
    tri = np.where(x < 0.5, 4.0 * x - 1.0, 3.0 - 4.0 * x)
    r = Rmid + A * tri
    return np.stack([r * np.cos(th), r * np.sin(th)], axis=1)


def spiral_double_dense(r0=1080.0, p=640.0, turns=1, handed=1, per_turn=240):
    """Closed double spiral vortex: an outward arm (turns), an outer U-turn, an inward
    arm interleaved half a pitch between the outward coils (turns + 1) and an inner
    U-turn that closes the loop. `handed=-1` mirrors the winding."""
    assert turns >= 1 and p >= 500.0 and r0 - p / 2.0 >= 200.0
    nA = int(round(per_turn * turns))
    th = np.linspace(0.0, 2.0 * np.pi * turns, nA + 1)
    rA = r0 + p * th / (2.0 * np.pi)
    arm_a = np.stack([rA * np.cos(th), rA * np.sin(th)], axis=1)
    r1 = r0 + p * turns
    # Outer U-turn reverses the outward arm onto the first inward coil.
    al = np.linspace(np.pi, 0.0, 72)[1:]
    c_out = r1 + p / 4.0
    outer = np.stack([c_out + (p / 4.0) * np.cos(al), (p / 4.0) * np.sin(al)], axis=1)
    nB = int(round(per_turn * (turns + 1)))
    th2 = np.linspace(2.0 * np.pi * turns, -2.0 * np.pi, nB + 1)
    rB = r0 + p / 2.0 + p * th2 / (2.0 * np.pi)
    arm_b = np.stack([rB * np.cos(th2), rB * np.sin(th2)], axis=1)
    # Inner U-turn lands back on the outward arm's start.
    al2 = np.linspace(np.pi, 2.0 * np.pi, 72)[1:-1]
    c_in = r0 - p / 4.0
    inner = np.stack([c_in + (p / 4.0) * np.cos(al2), (p / 4.0) * np.sin(al2)], axis=1)
    pts = np.vstack([arm_a, outer, arm_b, inner])
    if handed < 0:
        pts = np.stack([pts[:, 0], -pts[:, 1]], axis=1)
    return pts


def swirl_dense(pts, k, rref=1000.0):
    """Vortex shear: twist every polar angle by k * (r / rref) radians, turning a
    closed circuit into a spiral-armed variant while keeping it simple and closed."""
    P = np.asarray(pts, dtype=float)
    r = np.hypot(P[:, 0], P[:, 1])
    phi = np.arctan2(P[:, 1], P[:, 0]) + k * (r / rref)
    return np.stack([r * np.cos(phi), r * np.sin(phi)], axis=1)


def wreath_dense(R=1980.0, A=430.0, k=11, phase=0.4, squash=1.0, samples=7000):
    """Organic wavy ring: radius breathes around a circle k times -> sinuous garland
    of S-bends with no straight, no self-crossing (forest canopy wreath)."""
    th = np.linspace(0.0, 2.0 * np.pi, samples, endpoint=False)
    r = R + A * np.sin(k * th + phase)
    return np.stack([r * np.cos(th), r * np.sin(th) * squash], axis=1)


def random_dense(seed=1, R0=1750.0, K=14, ncomp=8, amp=0.80, decay=0.35, calm=0.62,
                 lo=700.0, hi=2450.0, samples=2400):
    """Seeded random closed circuit: a sum of randomly chosen harmonics (k in 3..K,
    random phase, random amplitude) modulates the radius around a circle. Every
    seed yields an organic, asymmetric loop with no mirror / rotational symmetry;
    one calm launch sector (|theta| < calm) keeps a clean start straight."""
    rng = random.Random(int(seed))
    th = np.linspace(0.0, 2.0 * np.pi, int(samples), endpoint=False)
    w = np.arctan2(np.sin(th), np.cos(th))
    env = 1.0 - np.exp(-(w / float(calm)) ** 2)
    raw = np.zeros_like(th)
    for _ in range(int(ncomp)):
        k = rng.randint(3, int(K))
        ph = rng.uniform(0.0, 2.0 * np.pi)
        a = float(amp) * rng.uniform(0.5, 1.0) / (k ** float(decay))
        raw += a * np.cos(k * th + ph)
    r = np.clip(float(R0) * (1.0 + raw * env), float(lo), float(hi))
    return np.stack([r * np.cos(th), r * np.sin(th)], axis=1)


SHAPES = {
    "serpentine": serpentine_dense,
    "wreath": wreath_dense,
    "dunespiral": spiral_double_dense,
    "grid": grid_dense,
    "cog": cog_dense,
    "rose": rose_dense,
    "star": star_dense,
    "vortex": spiral_double_dense,
    "random": random_dense,
}


def shape_dense(shape, params=None):
    params = dict(params or {})
    swirl = float(params.pop("swirl", 0.0))
    fn = SHAPES.get(shape)
    if fn is None:
        raise ValueError(shape)
    pts = fn(**params)
    if abs(swirl) > 1e-9:
        pts = swirl_dense(pts, swirl)
    return pts


def align_launch(route, spacing=SPACING, mode="straightest"):
    """Rotate + roll a closed route so station 0 sits on the straightest stretch heading +Z.
    HexGL's ShipControls always leaves the grid along +Z (its zero-yaw axis)."""
    p = route[:-1]
    n = len(p)
    rad = radius_array(p)[0]
    tx = np.roll(p[:, 0], -1) - p[:, 0]
    tz = np.roll(p[:, 1], -1) - p[:, 1]
    tl = np.hypot(tx, tz)
    tx = tx / tl
    tz = tz / tl
    win = max(3, int(round(200.0 / spacing)))
    score = np.zeros(n)
    for sh in range(-win, win + 1):
        score += np.minimum(np.roll(rad, sh), 2500.0)
    ok = rad > 380.0
    if mode == "z_straight":
        ok = ok & (np.abs(tx) < 0.25)
    score = np.where(ok, score, -1.0)
    i0 = int(np.argmax(score))
    if score[i0] < 0:
        raise AssertionError("no launch straight found")
    yaw = math.atan2(tx[i0], tz[i0])
    c, s = math.cos(yaw), math.sin(yaw)
    R = np.array([[c, -s], [s, c]])
    q = p @ R.T
    rolled = np.roll(q, -i0, axis=0)
    return np.vstack([rolled, rolled[0]])


def lap_estimate(route):
    """Rough lap time: corner speed 0.8*R capped at 360 u/s, accel 200 / brake 420 u/s^2."""
    p = route[:-1]
    n = len(p)
    ds = np.linalg.norm(np.roll(p, -1, axis=0) - p, axis=1)
    rad = radius_array(p)[0]
    v = np.minimum(360.0, 0.8 * rad)
    for _ in range(6):
        for i in range(n):
            j = (i + 1) % n
            v[j] = min(v[j], math.sqrt(max(25.0, v[i] * v[i] + 2.0 * 200.0 * ds[i])))
        for i in range(n - 1, -1, -1):
            j = (i + 1) % n
            v[i] = min(v[i], math.sqrt(max(25.0, v[j] * v[j] + 2.0 * 420.0 * ds[i])))
    return float(np.sum(ds / np.maximum(v, 25.0)))


def route_at(route, s):
    n = len(route) - 1
    f = (s % 1.0) * n
    i = int(math.floor(f)) % n
    t = f - math.floor(f)
    a, b = route[i], route[(i + 1) % n]
    return np.array([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])


def route_tan(route, s, df=0.0012):
    d = route_at(route, (s + df) % 1.0) - route_at(route, (s - df) % 1.0)
    return unit(d)


def right_of(t):
    # driver's right-hand side for heading t=(tx,tz): facing +x -> +z; facing +z -> -x
    return np.array([-t[1], t[0]])


def cyc_dist(a, b):
    d = abs((a - b) % 1.0)
    return min(d, 1.0 - d)


def r4(v):
    return round(float(v), 4)


def r6(v):
    return round(float(v), 6)


# --------------------------------------------------------------------------- #
# Terrain
# --------------------------------------------------------------------------- #
def _term_profile(grid, terms):
    """Periodic deck-profile shape: sum of tanh-shaped sine terms (sharp > 1 gives
    terraced plateaus joined by ramps; sharp ~ 1 is a plain gentle wave)."""
    y = np.zeros_like(grid, dtype=np.float64)
    for t in terms:
        sh = float(t.get("sharp", 1.0))
        wave = np.sin(2.0 * np.pi * float(t["k"]) * grid + float(t.get("phase", 0.0)))
        if sh > 1e-3:
            y += float(t["amp"]) * np.tanh(sh * wave) / math.tanh(sh)
        else:
            y += float(t["amp"]) * wave
    return y


def make_elevation(spec, arc_len, samples=8192):
    """Build the periodic 3D deck elevation profile for one circuit.

    `elevation.terms` describe the vertical shape along the lap; the whole profile
    is then scaled so the steepest ramp equals GRADE_MAX (or the span cap),
    lifted to ELEV_FLOOR. Returns the profile function plus achieved stats.
    """
    ev = spec.get("elevation") or {}
    terms = ev.get("terms") or []
    assert terms, f"{spec['id']}: elevation.terms missing"
    grid = np.arange(samples + 1, dtype=np.float64) / float(samples)
    raw = float(ev.get("base", 0.0)) + _term_profile(grid, terms)
    rng = float(raw.max() - raw.min())
    assert rng > 0.2, f"{spec['id']}: elevation profile is flat ({rng:.3f})"
    max_raw_slope = float(np.abs(np.diff(raw)).max() * samples) / arc_len  # grade per world unit
    assert max_raw_slope > 1e-9, f"{spec['id']}: elevation profile has no slope"
    scale = min(GRADE_MAX / max_raw_slope, ELEV_SPAN_MAX / rng)
    lo = float(raw.min())

    def at(s):
        s = np.mod(np.asarray(s, dtype=np.float64), 1.0)
        return (float(ev.get("base", 0.0)) + _term_profile(s, terms) - lo) * scale + ELEV_FLOOR

    y_min = ELEV_FLOOR
    y_max = ELEV_FLOOR + rng * scale
    grade = max_raw_slope * scale
    stats = {
        "min": round(y_min, 2), "max": round(y_max, 2), "range": round(y_max - y_min, 2),
        "maxGrade": round(grade, 5), "scale": round(scale, 4), "terms": terms,
    }
    assert y_min >= ELEV_FLOOR - 1e-6 and y_max <= ELEV_FLOOR + ELEV_SPAN_MAX + 1e-6
    assert grade <= GRADE_MAX + 1e-6, f"{spec['id']}: grade {grade:.4f} exceeds {GRADE_MAX}"
    assert y_max - y_min >= ELEV_MIN_RANGE, f"{spec['id']}: vertical range {y_max - y_min:.1f} too small"
    return {"at": at, "stats": stats}


def road_elevation_field(route, route_y, step=ELEV_STEP):
    """Nearest-centreline deck elevation lookup for any (x, z), built on a densely
    resampled centreline (spacing `step` world units) so the baked height map is
    smooth along the road and follows every ramp."""
    n = len(route_y) - 1
    chunks = []
    for i in range(n):
        a, b = route[i], route[i + 1]
        seg = math.hypot(float(b[0] - a[0]), float(b[1] - a[1]))
        m = max(1, int(math.ceil(seg / step)))
        t = np.arange(m, dtype=np.float64) / float(m)
        chunks.append(np.stack([
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            route_y[i] + (route_y[i + 1] - route_y[i]) * t,
        ], axis=1))
    pts = np.vstack(chunks)
    tree = cKDTree(pts[:, :2])

    def field(wx, wz):
        wx = np.asarray(wx, dtype=np.float64)
        wz = np.asarray(wz, dtype=np.float64)
        shape = np.broadcast(wx, wz).shape
        q = np.stack([np.ravel(np.broadcast_to(wx, shape)), np.ravel(np.broadcast_to(wz, shape))], axis=1)
        _d, idx = tree.query(q, k=1, workers=-1)
        return pts[idx, 2].reshape(shape)

    def at(x, z):
        _d, idx = tree.query([float(x), float(z)], k=1)
        return float(pts[int(idx), 2])

    return field, at


def make_height(spec, route=None, route_y=None, arc_len=None):
    t = spec["terrain"]
    base = float(t["base"])
    feats = t["features"]

    def raw(x, z):
        y = np.full(np.broadcast(x, z).shape, base, dtype=np.float64)
        for f in feats:
            y = y + f["amount"] * np.exp(-(((x - f["x"]) / f["rx"]) ** 2 + ((z - f["z"]) / f["rz"]) ** 2))
        return y

    field = at = None
    if route is not None and route_y is not None:
        field, at = road_elevation_field(route, route_y)

    def value(x, z):
        if field is not None:
            # Deck / shoulder elevation (the 3D viaduct profile); the surrounding
            # ground mesh keeps using the analytic `raw` hills at runtime.
            return np.maximum(60.0, np.round((field(x, z) + 1.0) * 10.0))
        return np.maximum(60.0, np.round((raw(x, z) + 1.0) * 10.0))

    def deck(x, z):
        if at is not None:
            # Same quantisation as the 24-bit map (v/10 - 1) so jump descriptors,
            # spawn and gates agree with runtime deckAt().
            return round(round((at(x, z) + 1.0) * 10.0) / 10.0 - 1.0, 4)
        return value(x, z) / 10.0 - 1.0

    return {"base": base, "features": feats, "raw": raw, "value": value, "deck": deck}


# --------------------------------------------------------------------------- #
# Jumps / barriers / arrows
# --------------------------------------------------------------------------- #
def bezier_point(p0, c1, c2, p3, u):
    v = 1.0 - u
    return (v ** 3) * p0 + 3 * (v ** 2) * u * c1 + 3 * v * (u ** 2) * c2 + (u ** 3) * p3


def bezier_length(p0, c1, c2, p3, n=64):
    total = 0.0
    prev = p0
    for i in range(1, n + 1):
        cur = bezier_point(p0, c1, c2, p3, i / n)
        total += float(np.linalg.norm(cur - prev))
        prev = cur
    return total


def build_jumps(spec, route, terrain, half_width, arc_len):
    n = len(route) - 1
    _rad, kappa = radius_array(route[:-1])
    deck = terrain["deck"]

    def win_kappa(s0, s1):
        i0 = int(round((s0 % 1.0) * n))
        cnt = max(2, int(round((s1 - s0) * n)))
        idx = np.arange(i0, i0 + cnt + 1) % n
        return float(kappa[idx].max())

    zones = [(0.0, (START_CLEAR + 70.0) / arc_len), (FINISH_STATION, 0.024)]
    for c in CP_STATIONS:
        zones.append((c, 0.024))

    ramps, barriers = [], []
    placed = []  # (centre station, half span fraction) of already placed jump footprints
    length, rise, rampHalf = RAMP["length"], RAMP["rise"], RAMP["halfWidth"]
    barrier_offset = JUMP["barrierOffset"]

    def region_blocked(lo, hi):
        mid = (lo + ((hi - lo) % 1.0) * 0.5) % 1.0
        half = ((hi - lo) % 1.0) * 0.5
        for zc, zh in zones:
            if cyc_dist(mid, zc) <= half + zh:
                return True
        for (pc, ph) in placed:
            if cyc_dist(mid, pc) <= half + ph + 0.006:
                return True
        return False

    for ji, jd in enumerate(spec["jumps"]):
        chord = float(jd["chord"])
        approach = (length + 150.0) / arc_len
        ahead = (chord + 130.0) / arc_len
        best = None
        for ds in np.linspace(-0.028, 0.028, 45):
            s = (jd["focus"] + ds) % 1.0
            lo, hi = s - approach, s + ahead
            if region_blocked(lo % 1.0, hi % 1.0):
                continue
            # Prefer zones whose landing tangent lines up with the launch heading so the
            # ship does not have to snap around a corner mid-flight.
            d0 = route_tan(route, s)
            d1 = route_tan(route, (s + (chord + 20.0) / arc_len) % 1.0)
            misalign = math.acos(max(-1.0, min(1.0, float(np.dot(d0, d1))))) / math.pi
            score = (2.2 * win_kappa(s - approach, s) + 1.0 * win_kappa(s, s + ahead)
                     + 0.4 * abs(ds) + 1.6 * misalign)
            if best is None or score < best[0]:
                best = (score, float(s))
        if best is None:
            raise AssertionError(f"{spec['id']}: no room for jump {ji} near focus {jd['focus']}")
        s_lip = best[1] % 1.0
        s_foot = (s_lip - length / arc_len) % 1.0
        s_target = (s_lip + chord / arc_len) % 1.0
        s_barrier = (s_lip + barrier_offset / arc_len) % 1.0
        span_f = (s_target - s_foot) % 1.0 + 0.012
        placed.append(((s_foot + span_f * arc_len * 0.5 / arc_len) % 1.0, span_f * 0.5))

        foot = route_at(route, s_foot)
        lip = route_at(route, s_lip)
        direction = unit(lip - foot)
        right = right_of(direction)
        prev_right = right_of(route_tan(route, s_foot))
        if float(np.dot(right, prev_right)) < 0:
            raise AssertionError("ramp frame flipped")
        chord_old = float(np.linalg.norm(lip - foot))
        target = route_at(route, s_target)
        tgt_tan = route_tan(route, s_target)
        foot_deck = float(deck(foot[0], foot[1]))
        lip_deck = float(deck(lip[0], lip[1]))
        target_deck = float(deck(target[0], target[1]))
        cp1 = lip + direction * chord_old * 0.34
        cp2 = target - tgt_tan * chord_old * 0.40
        path_len = bezier_length(lip, cp1, cp2, target)
        frames = int(round(max(JUMP["minFlightFrames"], min(JUMP["maxFlightFrames"], round(path_len / JUMP["cruiseSpeed"])))))
        flight_speed = path_len / frames
        land_idx = int(round(s_target * n)) % n

        bc = route_at(route, s_barrier)
        bt = route_tan(route, s_barrier)
        br = right_of(bt)
        span = BULWARK_HALF
        bypass = half_width - span
        assert bypass >= BYPASS_MIN, f"{spec['id']}: jump bypass lane {bypass:.1f} < {BYPASS_MIN}"

        ramp = {
            "id": f"{spec['id']}-jump-{ji + 1}", "index": ji, "jumpId": f"jump-{ji + 1}",
            "name": jd["name"], "nameZh": jd["nameZh"], "tip": jd["tip"], "color": jd["color"],
            "station": round(s_lip, 8), "footStation": round(s_foot, 8), "targetStation": round(s_target, 8),
            "x": r4(lip[0]), "z": r4(lip[1]),
            "foot": {"x": r4(foot[0]), "z": r4(foot[1]), "y": r4(foot_deck)},
            "lip": {"x": r4(lip[0]), "z": r4(lip[1]), "y": r4(lip_deck)},
            "target": {"x": r4(target[0]), "z": r4(target[1]), "y": r4(target_deck)},
            "dir": {"x": r6(direction[0]), "z": r6(direction[1])},
            "right": {"x": r6(right[0]), "z": r6(right[1])},
            "cp1": {"x": r4(cp1[0]), "z": r4(cp1[1])},
            "cp2": {"x": r4(cp2[0]), "z": r4(cp2[1])},
            "landingDir": {"x": r6(tgt_tan[0]), "z": r6(tgt_tan[1]), "index": land_idx},
            "halfWidth": rampHalf, "length": length, "rise": rise, "arc": jd["arc"],
            "chord": r4(float(np.linalg.norm(target - lip))),
            "pathLength": r4(path_len), "flightFrames": frames, "flightSpeed": r4(flight_speed),
            "footDeck": r4(foot_deck), "lipDeck": r4(lip_deck), "targetDeck": r4(target_deck),
            "launchDeckY": r4(lip_deck + rise + 0.18),
            "barrierId": f"{spec['id']}-bulwark-{ji + 1}",
        }
        barrier = {
            "id": f"{spec['id']}-bulwark-{ji + 1}", "index": ji, "jumpId": f"jump-{ji + 1}",
            "station": round(s_barrier, 8), "x": r4(bc[0]), "z": r4(bc[1]),
            "tx": r6(bt[0]), "tz": r6(bt[1]), "rx": r6(br[0]), "rz": r6(br[1]),
            "halfSpan": r4(span), "bypass": r4(bypass), "optional": True, "thickness": BARRIER_THICK, "height": BARRIER_HEIGHT,
            "roadHalfWidth": r4(half_width),
        }
        ramps.append(ramp)
        barriers.append(barrier)
    return ramps, barriers


def build_jumps_legacy(spec, route, terrain, half_width, arc_len, pattern):
    """Original v7 MAGLEAP layout rebuilt on a random loop: identical lip stations,
    target spans (fraction of the lap), arcs and ramp block (length 64 / halfWidth 15 /
    rise 12). No bulwark walls: the original obstacle set is the two lane dividers."""
    n = len(route) - 1
    deck = terrain["deck"]
    cfg = pattern["ramp"]
    length, rise, rampHalf = float(cfg["length"]), float(cfg["rise"]), float(cfg["halfWidth"])
    min_launch = float(cfg.get("minLaunchSpeed", JUMP["minLaunchSpeed"]))
    cruise = float(cfg.get("cruiseSpeed", JUMP["cruiseSpeed"]))
    min_frames = float(cfg.get("minFlightFrames", JUMP["minFlightFrames"]))
    max_frames = float(cfg.get("maxFlightFrames", JUMP["maxFlightFrames"]))
    ramps = []
    for ji, pj in enumerate(pattern["jumps"]):
        jd = spec["jumps"][ji]
        s_lip = float(pj["station"]) % 1.0
        s_foot = (s_lip - length / arc_len) % 1.0
        foot = route_at(route, s_foot)
        lip = route_at(route, s_lip)
        direction = unit(lip - foot)
        right = right_of(direction)
        prev_right = right_of(route_tan(route, s_foot))
        assert float(np.dot(right, prev_right)) >= 0.0, f"{spec['id']}: legacy jump {ji} frame flipped"
        # Landing target: same forward side of the lap as the original span, but
        # the straight-line chord is matched to the original jump's chord
        # (1113.3 / 855.2 / 948.4 / 1106.4 world units), so flight length, duration
        # and cruise speed reproduce the v7 MAGLEAP feel on the new layout.
        # chord scaled with lap length so the jump spans the same fraction of the
        # circuit as the original (1113.3 / 855.2 / 948.4 / 1106.4 on 32106.8 u).
        want_chord = float(pj["chord"]) * arc_len / float(pattern["lapLength"])
        hint = float(pj["targetDelta"])
        best_t = None
        for dd in np.arange(0.011, min(0.20, hint * 1.30), 0.0004):
            p = route_at(route, (s_lip + float(dd)) % 1.0)
            ch = float(np.linalg.norm(p - lip))
            score = abs(ch - want_chord) + 80.0 * abs(float(dd) - hint)
            if best_t is None or score < best_t[0]:
                best_t = (score, float(dd), float(ch))
        # local refinement
        base_d = best_t[1]
        for dd in np.linspace(base_d - 0.0004, base_d + 0.0004, 17):
            if dd <= 0.0 or dd >= 0.25:
                continue
            p = route_at(route, (s_lip + float(dd)) % 1.0)
            ch = float(np.linalg.norm(p - lip))
            score = abs(ch - want_chord) + 80.0 * abs(float(dd) - hint)
            if score < best_t[0]:
                best_t = (score, float(dd), float(ch))
        target_delta = best_t[1]
        s_target = (s_lip + target_delta) % 1.0
        target = route_at(route, s_target)
        assert abs(float(np.linalg.norm(target - lip)) - want_chord) < 45.0, \
            f"{spec['id']}: legacy jump {ji} cannot match chord {want_chord:.0f} (got {best_t[2]:.0f})"
        tgt_tan = route_tan(route, s_target)
        foot_deck = float(deck(foot[0], foot[1]))
        lip_deck = float(deck(lip[0], lip[1]))
        target_deck = float(deck(target[0], target[1]))
        chord_old = float(np.linalg.norm(lip - foot))
        cp1 = lip + direction * chord_old * 0.34
        cp2 = target - tgt_tan * chord_old * 0.40
        path_len = bezier_length(lip, cp1, cp2, target)
        frames = int(math.floor(max(min_frames, min(max_frames, path_len / cruise)) + 0.5))
        flight_speed = path_len / frames
        land_idx = int(round(s_target * n)) % n
        ramps.append({
            "id": f"{spec['id']}-jump-{ji + 1}", "index": ji, "jumpId": f"jump-{ji + 1}",
            "legacyId": pj.get("legacyId"), "legacyPattern": True,
            "name": jd["name"], "nameZh": jd["nameZh"], "tip": jd["tip"], "color": jd["color"],
            "station": round(s_lip, 8), "footStation": round(s_foot, 8), "targetStation": round(s_target, 8),
            "targetDelta": round(target_delta, 6), "patternTargetDelta": round(hint, 6),
            "x": r4(lip[0]), "z": r4(lip[1]),
            "foot": {"x": r4(foot[0]), "z": r4(foot[1]), "y": r4(foot_deck)},
            "lip": {"x": r4(lip[0]), "z": r4(lip[1]), "y": r4(lip_deck)},
            "target": {"x": r4(target[0]), "z": r4(target[1]), "y": r4(target_deck)},
            "dir": {"x": r6(direction[0]), "z": r6(direction[1])},
            "right": {"x": r6(right[0]), "z": r6(right[1])},
            "cp1": {"x": r4(cp1[0]), "z": r4(cp1[1])},
            "cp2": {"x": r4(cp2[0]), "z": r4(cp2[1])},
            "landingDir": {"x": r6(tgt_tan[0]), "z": r6(tgt_tan[1]), "index": land_idx},
            "halfWidth": rampHalf, "length": length, "rise": rise, "arc": int(pj["arc"]),
            "chord": r4(float(np.linalg.norm(target - lip))),
            "pathLength": r4(path_len), "flightFrames": frames, "flightSpeed": r4(flight_speed),
            "footDeck": r4(foot_deck), "lipDeck": r4(lip_deck), "targetDeck": r4(target_deck),
            "launchDeckY": r4(lip_deck + rise + 0.18),
            "barrierId": None,
        })
    ramps.sort(key=lambda r: r["station"])
    for i, r in enumerate(ramps):
        r["index"] = i
        r["jumpId"] = f"jump-{i + 1}"
    return ramps


def build_dividers(spec, route, half_width, arc_len, pattern):
    """Two original v7 lane-divider capsules (left first, then right), anchored at
    the same metric offsets after the start grid as v7 aurora (357.65 / 576.75 u).
    Profile keeps v7's inner 24 / radius 11 / apron 7 / topHeight 3.4; the outer
    edge is clipped to the new road half-width (outer = halfWidth - 1)."""
    prof = pattern["obstacleProfile"]
    out = []
    for i, ob in enumerate(pattern["obstacles"]):
        station = (float(ob["gridDistance"]) / arc_len) % 1.0
        p = route_at(route, station)
        t = route_tan(route, station, df=0.0010)
        rx, rz = float(t[1]), -float(t[0])
        outer = round(half_width - 1.0, 2)
        out.append({
            "id": ob["id"], "index": i, "side": int(ob["side"]), "station": round(station, 8),
            "routeIndex": round(station * (len(route) - 1), 2), "gridDistance": round(float(ob["gridDistance"]), 2),
            "x": r4(p[0]), "z": r4(p[1]), "tx": r6(t[0]), "tz": r6(t[1]), "rx": r6(rx), "rz": r6(rz),
            "inner": float(prof["inner"]), "outer": outer, "radius": float(prof["radius"]),
            "topHeight": float(prof["topHeight"]), "apron": float(prof["apron"]),
            "anchorOuter": round(outer + 2.0, 2), "pattern": "legacy_dividers",
        })
    return out


def build_arrows(spec, route, arc_len, half_width, ramps):
    n = len(route) - 1
    items = []

    def add(station, kind, size=1.0, tag=""):
        s = station % 1.0
        for it in items:
            if cyc_dist(it["station"], s) * arc_len < 52.0:
                return False
        for g in [START_STATION, FINISH_STATION] + CP_STATIONS:
            if cyc_dist(g, s) * arc_len < 30.0:
                return False
        t = route_tan(route, s)
        r = right_of(t)
        yaw = math.atan2(t[0], t[1])
        if kind == "left":
            yaw += 0.44
        elif kind == "right":
            yaw -= 0.44
        p = route_at(route, s)
        f = (math.sin(yaw), math.cos(yaw))
        rr = (-math.cos(yaw), math.sin(yaw))
        items.append({
            "id": f"arrow-{len(items) + 1}", "kind": kind, "tag": tag, "size": size,
            "station": round(s, 8), "x": r4(p[0]), "z": r4(p[1]),
            "tx": r6(t[0]), "tz": r6(t[1]), "rx": r6(r[0]), "rz": r6(r[1]),
            "yaw": r6(yaw), "fx": r6(f[0]), "fz": r6(f[1]), "gx": r6(rr[0]), "gz": r6(rr[1]),
        })
        return True

    # Jump arrows: placed on the approach straight, just before the kicker foot.
    for rp in ramps:
        add(rp["footStation"] - 44.0 / arc_len, "jump", 1.35, rp["jumpId"])

    def turn_kind(station):
        t1 = route_tan(route, (station + 26.0 / arc_len) % 1.0, df=0.0008)
        t2 = route_tan(route, (station + 110.0 / arc_len) % 1.0, df=0.0008)
        cross = t1[0] * t2[1] - t1[1] * t2[0]
        dot = t1[0] * t2[0] + t1[1] * t2[1]
        delta = math.atan2(cross, dot)
        if delta > 0.12:
            return "right"
        if delta < -0.12:
            return "left"
        return "straight"

    # Regular direction arrows spaced around the whole lap.
    count = int(spec.get("arrowCount", 14))
    for k in range(count):
        s = (0.055 + k / count) % 1.0
        add(s, turn_kind(s))

    # Bend arrows: pick the strongest local left/right bends first so every circuit
    # carries real turn signage in both directions, then fill the rest of the lap.
    SAMPLES = 192
    turn_profile = []
    for i in range(SAMPLES):
        s = i / float(SAMPLES)
        t1 = route_tan(route, s, df=0.0008)
        t2 = route_tan(route, (s + 100.0 / arc_len) % 1.0, df=0.0008)
        turn_profile.append(math.atan2(t1[0] * t2[1] - t1[1] * t2[0], t1[0] * t2[0] + t1[1] * t2[1]))
    turn_profile = np.asarray(turn_profile)
    left_bends, right_bends = [], []
    for i in range(SAMPLES):
        a = turn_profile[i]
        if abs(a) < 0.12:
            continue
        if abs(a) >= abs(turn_profile[(i - 1) % SAMPLES]) and abs(a) > abs(turn_profile[(i + 1) % SAMPLES]):
            (right_bends if a > 0 else left_bends).append((float(abs(a)), i / float(SAMPLES), float(a)))
    left_bends.sort(reverse=True)
    right_bends.sort(reverse=True)
    for group in (left_bends, right_bends):
        for _mag, station, _signed in group[:4]:
            add((station - 40.0 / arc_len) % 1.0, "right" if _signed > 0 else "left")

    # Guarantee straight-line signage on swirling / always-curving layouts: fill the
    # calmest station windows first until at least 8 straight arrows exist.
    straight_have = sum(1 for it in items if it["kind"] == "straight")
    if straight_have < 8:
        for i in np.argsort(np.abs(turn_profile)):
            if straight_have >= 8:
                break
            s = (float(i) / float(SAMPLES) - 26.0 / arc_len) % 1.0
            if turn_kind(s) == "straight" and add(s, "straight"):
                straight_have += 1

    items.sort(key=lambda it: it["station"])
    for i, it in enumerate(items):
        it["id"] = f"arrow-{i + 1}"
    return items


def build_boosts(spec, route, terrain, half_width, arc_len, ramps, gate_stations, dividers=()):
    """Signature mechanic type `boostPads`: glowing boost strips. One feeds every kicker,
    the rest sit on safe straights (kept clear of gates, ramps and bulwark walls)."""
    mech = spec.get("mechanic") or {}
    if mech.get("type") != "boostPads":
        return []
    prm = mech["params"]
    length, hw = float(prm["length"]), float(prm["halfWidth"])
    strength, hold = float(prm["strength"]), int(prm["holdFrames"])
    pads, blocked = [], []

    def add(station, tag):
        s = station % 1.0
        p = route_at(route, s)
        t = route_tan(route, s, df=0.0010)
        r = right_of(t)
        pads.append({
            "id": f"boost-{len(pads) + 1}", "tag": tag, "station": round(s, 8),
            "x": r4(p[0]), "z": r4(p[1]), "tx": r6(t[0]), "tz": r6(t[1]), "rx": r6(r[0]), "rz": r6(r[1]),
            "length": round(length, 2), "halfWidth": round(hw, 2),
            "strength": strength, "holdFrames": hold, "color": spec["theme"]["warn"],
        })

    # Jump-feeding vents: the pad ends 16 units before the kicker foot.
    for rp in ramps:
        s = (rp["footStation"] - (length + 16.0) / arc_len) % 1.0
        add(s, rp["jumpId"])
        blocked.append(s)
        blocked.append(rp["footStation"])
        blocked.append(rp["targetStation"])
        blocked.append(rp["station"])

    def far_from_props(s):
        for st in blocked:
            if cyc_dist(st, s) * arc_len < 100.0:
                return False
        for g in gate_stations:
            if cyc_dist(g, s) * arc_len < 120.0:
                return False
        for dv in dividers:
            if cyc_dist(dv["station"], s) * arc_len < 160.0:
                return False
        for pd in pads:
            if cyc_dist(pd["station"], s) * arc_len < 160.0:
                return False
        return True

    # Free pads: scan the calmest stations of the lap.
    _rad, kappa = radius_array(route[:-1])
    want = int(prm.get("freePads", 0))
    order = np.argsort(kappa)
    for idx in order[:: max(1, len(order) // 400)]:
        if want <= 0:
            break
        s = (float(idx) + 0.5) / float(len(route) - 1)
        if not far_from_props(s):
            continue
        add(s, "straight")
        blocked.append(s)
        want -= 1
    assert want <= 0, f"{spec['id']}: not enough room for {prm.get('freePads', 0)} free boost pads"
    pads.sort(key=lambda d: d["station"])
    for i, pd in enumerate(pads):
        pd["id"] = f"boost-{i + 1}"
    return pads


def build_pulse_gates(spec, checkpoints):
    """Signature mechanic type `pulseGates`: passing a sector checkpoint fires a boost."""
    mech = spec.get("mechanic") or {}
    if mech.get("type") != "pulseGates":
        return []
    prm = mech["params"]
    # The runtime (hexrush-trackpack.js updateMechanics) needs the gate's local frame:
    # tx/tz = direction of travel through the ring, rx/rz = across the road. Without
    # them the crossing test computes NaN and the gate can never fire.
    return [{
        "id": f"pulse-{i + 1}", "gateId": c["id"], "station": c["station"], "x": c["x"], "z": c["z"],
        "tx": c["tx"], "tz": c["tz"], "rx": c["rx"], "rz": c["rz"],
        "amount": float(prm["amount"]), "holdFrames": int(prm["holdFrames"]), "color": spec["theme"]["accent"],
    } for i, c in enumerate(checkpoints)]


def build_hazards(spec, route, half_width, arc_len, ramps, gate_stations, dividers=()):
    """Signature mechanic type `hazards`: sand pits on the OUTSIDE of the tightest corners.
    Hugging the inside line avoids them completely; drifting wide costs speed."""
    mech = spec.get("mechanic") or {}
    if mech.get("type") != "hazards":
        return []
    prm = mech["params"]
    n = len(route) - 1
    count, length, hw = int(prm["count"]), float(prm["length"]), float(prm["halfWidth"])
    drag, min_speed = float(prm["drag"]), float(prm["minSpeed"])
    _rad, kappa = radius_array(route[:-1])
    # turn sign at each station: >0 turning right (towards +right), <0 turning left
    t1 = np.array([route_tan(route, i / float(n), df=0.0008) for i in range(0, n, 2)])
    t2 = np.array([route_tan(route, (i / float(n) + 90.0 / arc_len) % 1.0, df=0.0008) for i in range(0, n, 2)])
    cross = t1[:, 0] * t2[:, 1] - t1[:, 1] * t2[:, 0]
    ks = kappa[::2]
    skip = []
    for rp in ramps:
        skip += [rp["footStation"], rp["station"], rp["targetStation"]]
    for dv in dividers:
        skip.append(dv["station"])
    cand = []
    for i in np.argsort(-ks):
        s = (float(i) * 2.0) / float(n)
        if abs(cross[i]) < 0.16:
            continue
        if any(cyc_dist(s, st) * arc_len < 240.0 for st in skip):
            continue
        if any(cyc_dist(s, g) * arc_len < 200.0 for g in gate_stations):
            continue
        if any(cyc_dist(s, h["station"]) * arc_len < 900.0 for h in cand):
            continue
        cand.append({"station": s, "outside": -1.0 if cross[i] > 0 else 1.0})
        if len(cand) >= count:
            break
    assert len(cand) == count, f"{spec['id']}: only found {len(cand)}/{count} hazard corners"
    hazards = []
    for i, c in enumerate(cand):
        s = c["station"]
        p = route_at(route, s)
        t = route_tan(route, s, df=0.0010)
        r = right_of(t)
        # lateral offset from centreline: outside edge, inset so the whole pad stays on asphalt
        lat = c["outside"] * (half_width - hw - 6.0)
        cx, cz = p[0] + r[0] * lat, p[1] + r[1] * lat
        hazards.append({
            "id": f"sandpit-{i + 1}", "station": round(s, 8), "outside": c["outside"],
            "x": r4(cx), "z": r4(cz), "tx": r6(t[0]), "tz": r6(t[1]), "rx": r6(r[0]), "rz": r6(r[1]),
            "length": round(length, 2), "halfWidth": round(hw, 2),
            "drag": drag, "minSpeed": min_speed, "lateralOffset": r4(lat),
        })
    hazards.sort(key=lambda h: h["station"])
    for i, h in enumerate(hazards):
        h["id"] = f"sandpit-{i + 1}"
    return hazards


def gate(route, gid, kind, station, label, zh, name_en, name_zh, color, half_width):
    n = len(route) - 1
    p = route_at(route, station)
    t = route_tan(route, station, df=0.0015)
    r = right_of(t)
    return {
        "id": gid, "kind": kind, "station": round(station, 8), "index": round(station * n, 4),
        "x": r4(p[0]), "z": r4(p[1]), "tx": r6(t[0]), "tz": r6(t[1]), "rx": r6(r[0]), "rz": r6(r[1]),
        "halfWidth": round(half_width + GATE_EXTRA, 2), "color": color,
        "label": label, "labelZh": zh, "nameEn": name_en, "nameZh": name_zh,
    }


# --------------------------------------------------------------------------- #
# Map baking
# --------------------------------------------------------------------------- #
def paint_maps(spec, route, terrain, ramp_list, barrier_list, half_width, width_px, dividers=None):
    """Returns collision RGB, height RGB, stats dict."""
    coll = np.zeros((MAP, MAP, 3), dtype=np.uint8)

    pts = [(MAP / 2.0 + p[0] * RATIO, MAP / 2.0 + p[1] * RATIO) for p in route[:-1]]
    mask = Image.new("L", (MAP, MAP), 0)
    dr = ImageDraw.Draw(mask)
    dr.line(pts + [pts[0]], fill=255, width=width_px, joint="curve")
    rr = width_px / 2.0
    for (px, py) in pts:
        dr.ellipse([px - rr, py - rr, px + rr, py + rr], fill=255)
    road = np.asarray(mask) > 127
    ring_px = RING_WORLD * RATIO
    dist = ndi.distance_transform_edt(~road)
    ring = (~road) & (dist <= ring_px)
    coll[road] = (255, 255, 255)
    coll[ring] = (160, 0, 0)

    gx = (np.arange(MAP, dtype=np.float32) - MAP / 2.0) / RATIO
    wx, wz = np.meshgrid(gx, gx)
    # Every drivable / shoulder pixel carries the elevated viaduct deck height
    # (terrain["value"] reads the dense-centreline elevation field).
    base_val = terrain["value"](wx, wz)

    stats = {"barrierPixels": {}, "rampPixels": {}, "dividerPixels": {},
             "roadPixels": int(road.sum()), "ringPixels": int(ring.sum())}
    wall = (160, 0, 0)

    # Barriers: solid non-fatal wall across the road, narrow bypasses at both edges.
    for b in barrier_list:
        dx, dz = wx - b["x"], wz - b["z"]
        u = dx * b["tx"] + dz * b["tz"]
        v = dx * b["rx"] + dz * b["rz"]
        hit = (np.abs(u) <= b["thickness"] + 0.3) & (np.abs(v) <= b["halfSpan"] + 0.15)
        before = int((coll[..., 0] == 255).sum())
        coll[hit] = wall
        stats["barrierPixels"][b["id"]] = int(hit.sum())
        assert int((coll[..., 0] == 255).sum()) < before, f"{b['id']} did not block any road pixel"

    # v9 original-pattern obstacles: two lane dividers (same capsule formula as v7
    # build-v7-circuit.py). Only existing pavement pixels become solid wall.
    for d in (dividers or []):
        dx, dz = wx - d["x"], wz - d["z"]
        u = dx * d["tx"] + dz * d["tz"]
        v = (dx * d["rx"] + dz * d["rz"]) * d["side"]
        vv = np.clip(v, d["inner"], d["outer"])
        dist = np.sqrt(u * u + (v - vv) ** 2)
        inside = dist <= d["radius"]
        hit = inside & (coll[..., 0] >= 160)
        fresh = inside & (coll[..., 0] == 255)
        coll[hit] = wall
        stats["dividerPixels"][d["id"]] = int(hit.sum())
        assert int(fresh.sum()) > 0, f"{d['id']} did not block any road pixel"

    val = np.where((coll[..., 0] > 0).astype(bool), base_val, float(INVALID_HEIGHT)).astype(np.float64)

    # Kicker ramps: raised wedge painted into the height map (drivable road).
    for rp in ramp_list:
        foot, lip, d, rt = rp["foot"], rp["lip"], rp["dir"], rp["right"]
        half = rp["halfWidth"] + RAMP["edgePad"]
        pad = RAMP["edgePad"] + 2.5  # >= one map pixel (2.93 world) so rounded lip/foot samples stay raised
        reach = rp["length"] + pad
        xs = [foot["x"] - d["x"] * pad - rt["x"] * half, lip["x"] + d["x"] * pad + rt["x"] * half,
              foot["x"] + rt["x"] * half, lip["x"] - rt["x"] * half]
        zs = [foot["z"] - d["z"] * pad - rt["z"] * half, lip["z"] + d["z"] * pad + rt["z"] * half,
              foot["z"] + rt["z"] * half, lip["z"] - rt["z"] * half]
        x0 = max(0, int(math.floor(MAP / 2 + min(xs) * RATIO)) - 1)
        x1 = min(MAP, int(math.ceil(MAP / 2 + max(xs) * RATIO)) + 2)
        z0 = max(0, int(math.floor(MAP / 2 + min(zs) * RATIO)) - 1)
        z1 = min(MAP, int(math.ceil(MAP / 2 + max(zs) * RATIO)) + 2)
        sx = wx[z0:z1, x0:x1] - foot["x"]
        sz = wz[z0:z1, x0:x1] - foot["z"]
        s_along = sx * d["x"] + sz * d["z"]
        lat = sx * rt["x"] + sz * rt["z"]
        inside = (s_along >= -pad) & (s_along <= reach) & (np.abs(lat) <= half)
        u = np.clip(s_along / rp["length"], 0.0, 1.0)
        surface = rp["footDeck"] + (rp["lipDeck"] - rp["footDeck"]) * u + rp["rise"] * u + 0.18
        sub = val[z0:z1, x0:x1]
        sub[inside] = np.maximum(60.0, np.round((surface[inside] + 1.0) * 10.0))
        stats["rampPixels"][rp["id"]] = int(inside.sum())
        assert int(inside.sum()) > 40, f"{rp['id']} ramp too small"

    iv = val.astype(np.int64)
    height_rgb = np.stack([(iv % 255), ((iv // 255) % 255), ((iv // 65025) % 255)], axis=-1).astype(np.uint8)
    return coll, height_rgb, road, ring, stats


# --------------------------------------------------------------------------- #
# Per-track build
# --------------------------------------------------------------------------- #
def build_track(spec):
    tid = spec["id"]
    print(f"\n=== {tid} · {spec['name']} / {spec['nameZh']} ===")
    dense = shape_dense(spec["shape"], spec.get("shapeParams"))
    route = resample_closed(dense, SPACING)
    for _ in range(5):
        pre = radius_array(route[:-1])[0]
        if float(pre.min()) >= RELIEF_RMIN:
            break
        route = curvature_relief(route, RELIEF_RMIN, max_iters=900)
        route = resample_closed(route, SPACING)
    # HexGL's ShipControls always leaves the grid heading +Z (its zero-yaw axis), so
    # rotate + roll each closed loop until station 0 sits on a straight heading +Z.
    route = align_launch(route, SPACING, spec.get("align", "straightest"))
    route = resample_closed(route, SPACING)
    n = len(route) - 1
    seg = np.linalg.norm(route[1:] - route[:-1], axis=1)
    arc_len = float(seg.sum())
    rad, _kappa = radius_array(route[:-1])
    min_sep = 1e9
    for sep in range(int(0.07 * n), n // 2 + 1):
        dd = np.linalg.norm(route[:-1] - np.roll(route[:-1], -sep, axis=0), axis=1)
        min_sep = min(min_sep, float(dd.min()))

    width_px = int(round(2.0 * spec["halfWidth"] * RATIO))
    if width_px % 2 == 0:
        width_px -= 1  # odd width -> symmetric coverage around centreline
    half_width = (width_px / 2.0 - 0.5) / RATIO
    xmin, xmax = float(route[:, 0].min()), float(route[:, 0].max())
    zmin, zmax = float(route[:, 1].min()), float(route[:, 1].max())
    lap_sec = lap_estimate(route)
    print(f"  route: N={n} lap={arc_len:.1f} spacing={arc_len / n:.2f} minR={rad.min():.1f} minSep={min_sep:.1f} est={lap_sec:.1f}s")
    print(f"  bounds x[{xmin:.0f},{xmax:.0f}] z[{zmin:.0f},{zmax:.0f}] width_px={width_px} halfWidth={half_width:.2f}")
    assert xmin > -2500 and xmax < 2500 and zmin > -2500 and zmax < 2500, "route leaves the map envelope"
    assert float(rad.min()) >= 118.0, f"min radius {rad.min():.1f} too tight"
    assert min_sep >= 2.0 * half_width + 40.0, f"route self clearance {min_sep:.1f} too small"
    assert arc_len > 20000.0, f"lap too short ({arc_len:.0f})"
    assert LAP_MIN_SEC <= lap_sec <= LAP_MAX_SEC, f"{tid}: estimated lap {lap_sec:.1f}s outside {LAP_MIN_SEC}-{LAP_MAX_SEC}s"

    elev = make_elevation(spec, arc_len)
    route_y = np.array([float(elev["at"](i / float(n))) for i in range(n)] + [float(elev["at"](0.0))], dtype=np.float64)
    # Grade check on the real station spacing (30 world units): never above GRADE_MAX.
    step_grade = float(np.abs(np.diff(route_y)).max()) / (arc_len / n)
    assert step_grade <= GRADE_MAX + 0.002, f"{tid}: station grade {step_grade:.4f} too steep"
    print(f"  elevation: min={route_y.min():.1f} max={route_y.max():.1f} range={route_y.max() - route_y.min():.1f} "
          f"grade={elev['stats']['maxGrade']:.4f} startY={route_y[0]:.1f}")

    terrain = make_height(spec, route=route, route_y=route_y, arc_len=arc_len)
    jump_pattern = spec.get("jumpPattern", "v8_bulwark")
    if jump_pattern == "legacy":
        assert LEGACY_PATTERN is not None, "LEGACY_PATTERN missing: run build_legacy_aurora first"
        ramps = build_jumps_legacy(spec, route, terrain, half_width, arc_len, LEGACY_PATTERN)
        barriers = []
        dividers = build_dividers(spec, route, half_width, arc_len, LEGACY_PATTERN)
    else:
        ramps, barriers = build_jumps(spec, route, terrain, half_width, arc_len)
        dividers = []
    # Jump descriptors must carry the elevated deck heights (foot / lip / landing).
    for rp in ramps:
        for key in ("foot", "lip", "target"):
            assert abs(float(terrain["deck"](rp[key]["x"], rp[key]["z"])) - rp[key]["y"]) < 0.25, \
                f"{tid}: {rp['id']} {key} deck mismatch"
    arrows = build_arrows(spec, route, arc_len, half_width, ramps)

    gate_hw = half_width + GATE_EXTRA
    start = gate(route, "start", "start", START_STATION, "START", "起点", "START LINE", "起点", spec["theme"]["primary"], half_width)
    finish = gate(route, "finish", "finish", FINISH_STATION, "FINISH", "终点", "FINISH LINE", "终点", 0xFFD36B, half_width)
    checkpoints = []
    for i, cps in enumerate(spec["checkpoints"]):
        cp = gate(route, f"sector-{i + 1}", "checkpoint", CP_STATIONS[i], f"CHECKPOINT {i + 1:02d}",
                  f"检查点 {i + 1:02d}", cps["nameEn"], cps["nameZh"], cps["color"], half_width)
        checkpoints.append(cp)
    gate_stations = [START_STATION, FINISH_STATION] + list(CP_STATIONS)
    boosts = build_boosts(spec, route, terrain, half_width, arc_len, ramps, gate_stations, dividers)
    pulse_gates = build_pulse_gates(spec, checkpoints)
    hazards = build_hazards(spec, route, half_width, arc_len, ramps, gate_stations, dividers)
    mech = spec.get("mechanic") or {}

    grid_pt = route_at(route, 0.0)
    grid_tan = route_tan(route, 0.0)
    spawn = {
        "x": r4(grid_pt[0]), "y": r4(float(terrain["deck"](grid_pt[0], grid_pt[1])) + 5.0), "z": r4(grid_pt[1]),
        "yaw": r6(math.atan2(grid_tan[0], grid_tan[1])),
    }
    grid = {"x": r4(grid_pt[0]), "z": r4(grid_pt[1])}

    # Start zone must stay free of jump obstacles.
    for b in barriers:
        d = float(np.linalg.norm(np.array([b["x"] - grid["x"], b["z"] - grid["z"]])))
        assert d > START_CLEAR, f"{b['id']} intrudes into the launch zone ({d:.1f})"
    # Original-pattern dividers keep the v7 300-unit start exclusion radius.
    gxv = np.array([grid["x"], grid["z"]])
    for dv in dividers:
        worst = 1e9
        for uu in np.linspace(dv["inner"], dv["outer"], 64):
            axp = np.array([dv["x"] + dv["rx"] * dv["side"] * uu, dv["z"] + dv["rz"] * dv["side"] * uu])
            worst = min(worst, float(np.linalg.norm(axp - gxv)) - dv["radius"])
        assert worst > 300.0, f"{tid}: {dv['id']} intrudes into the legacy 300u launch zone ({worst:.1f})"
    for rp in ramps:
        d = float(np.linalg.norm(np.array([rp["foot"]["x"] - grid["x"], rp["foot"]["z"] - grid["z"]])))
        assert d > START_CLEAR, f"{rp['id']} kicker intrudes into the launch zone ({d:.1f})"

    # Arrow sanity: every track has jump arrows + left/right/straight variety.
    kinds = [a["kind"] for a in arrows]
    assert kinds.count("jump") == len(ramps) >= 4
    assert kinds.count("left") >= 2 and kinds.count("right") >= 2, f"{tid}: weak arrow variety {kinds}"
    assert len(arrows) >= 20

    coll, height_rgb, road, ring, stats = paint_maps(spec, route, terrain, ramps, barriers, half_width, width_px, dividers)

    def road_px(x, z):
        px, py = int(round(MAP / 2 + x * RATIO)), int(round(MAP / 2 + z * RATIO))
        return int(coll[py, px, 0]), int(height_rgb[py, px, 0]) + int(height_rgb[py, px, 1]) * 255 + int(height_rgb[py, px, 2]) * 65025

    for pd in boosts:
        half = pd["length"] * 0.5
        for along in (-half, 0.0, half):
            x, z = pd["x"] + pd["tx"] * along, pd["z"] + pd["tz"] * along
            r, v = road_px(x, z)
            assert r == 255 and v < 16777, f"{spec['id']}: {pd['id']} pad leaves the drivable deck at {along}"
        for side in (-1, 1):
            r, _v = road_px(pd["x"] + pd["rx"] * side * pd["halfWidth"], pd["z"] + pd["rz"] * side * pd["halfWidth"])
            assert r == 255, f"{spec['id']}: {pd['id']} pad is wider than the road"
    for dv in dividers:
        assert dv["outer"] > dv["inner"] + dv["radius"] + 4.0, f"{tid}: {dv['id']} capsule has no body"
        # The lane divider is a capsule offset laterally [inner..outer] from the
        # centreline (v7 geometry): the centreline itself must stay drivable.
        rc, vc = road_px(dv["x"], dv["z"])
        assert rc == 255 and vc < 16777, f"{tid}: {dv['id']} blocks the centreline (r={rc})"
        # the capsule body is solid along its axis ...
        for frac in (0.15, 0.5, 0.85):
            uu = dv["inner"] + (dv["outer"] - dv["inner"]) * frac
            ux = dv["x"] + dv["rx"] * dv["side"] * uu
            uz = dv["z"] + dv["rz"] * dv["side"] * uu
            r3, _v3 = road_px(ux, uz)
            assert r3 == 160, f"{tid}: {dv['id']} capsule body not solid at u={uu:.1f} (r={r3})"
        # ... the inner through-lane on the divider's side (v < inner - radius) stays open
        ix = dv["x"] + dv["rx"] * dv["side"] * 8.0
        iz = dv["z"] + dv["rz"] * dv["side"] * 8.0
        r2, v2 = road_px(ix, iz)
        assert r2 == 255 and v2 < 16777, f"{tid}: {dv['id']} blocks the inner through-lane"
        # ...while the opposite lane beside the divider stays fully open
        ox = dv["x"] - dv["rx"] * dv["side"] * (dv["inner"] + 4.0)
        oz = dv["z"] - dv["rz"] * dv["side"] * (dv["inner"] + 4.0)
        r4_, _v4 = road_px(ox, oz)
        assert r4_ == 255, f"{tid}: {dv['id']} opposite lane blocked (r={r4_})"
    for hz in hazards:
        hl, hw = hz["length"] * 0.5, hz["halfWidth"]
        for su in (-1, 0, 1):
            for sv in (-1, 0, 1):
                if su != 0 and sv != 0 and abs(su) + abs(sv) > 1:
                    continue
                x = hz["x"] + hz["tx"] * su * hl + hz["rx"] * sv * hw
                z = hz["z"] + hz["tz"] * su * hl + hz["rz"] * sv * hw
                r, v = road_px(x, z)
                assert r == 255 and v < 16777, f"{spec['id']}: {hz['id']} sand pit leaves the road at ({su},{sv}) r={r}"

    # ----- post-bake verification -----------------------------------------
    # 1) round-trip decode of the height map matches the terrain deck at the centreline.
    checked = 0
    for probe in np.linspace(0.02, 0.98, 40):
        p = route_at(route, float(probe))
        px, py = int(round(MAP / 2 + p[0] * RATIO)), int(round(MAP / 2 + p[1] * RATIO))
        assert coll[py, px, 0] == 255, f"{tid}: centreline not drivable at station {probe:.2f}"
        on_ramp = any(cyc_dist(float(probe), rp["footStation"]) * arc_len <= rp["length"] + 2.0 for rp in ramps)
        if on_ramp:
            continue
        v = int(height_rgb[py, px, 0]) + int(height_rgb[py, px, 1]) * 255 + int(height_rgb[py, px, 2]) * 65025
        expect = float(terrain["value"](p[0], p[1]))
        # steeper grades: nearest-centreline sampling + map pixel rounding can differ by ~grade * 5 world units
        assert abs(v - expect) <= 10, f"{tid}: height mismatch {v} vs {expect} at {probe:.2f}"
        checked += 1
    assert checked >= 20, f"{tid}: too few clean terrain probes ({checked})"
    # 2) each landing target is drivable with valid height; barrier pixels are solid walls.
    for rp in ramps:
        tx, ty = int(round(MAP / 2 + rp["target"]["x"] * RATIO)), int(round(MAP / 2 + rp["target"]["z"] * RATIO))
        assert coll[ty, tx, 0] == 255, f"{tid}: landing target off-road"
    # 2b) baked deck height follows the 3D elevation profile (spot checks between ramps).
    elev_checked = 0
    for j in range(1, 60):
        s = j / 60.0
        if any(cyc_dist(s, rp["footStation"]) * arc_len <= rp["length"] + 90.0 or
               cyc_dist(s, rp["targetStation"]) * arc_len <= 90.0 for rp in ramps):
            continue
        p = route_at(route, s)
        px, py = int(round(MAP / 2 + p[0] * RATIO)), int(round(MAP / 2 + p[1] * RATIO))
        v = int(height_rgb[py, px, 0]) + int(height_rgb[py, px, 1]) * 255 + int(height_rgb[py, px, 2]) * 65025
        expect_y = float(elev["at"](s))
        assert abs(v / 10.0 - 1.0 - expect_y) <= 1.2, \
            f"{tid}: deck elevation {v / 10.0 - 1.0:.1f} != profile {expect_y:.1f} at s={s:.2f}"
        elev_checked += 1
    assert elev_checked >= 30, f"{tid}: too few elevation probes ({elev_checked})"
    assert float(route_y.max() - route_y.min()) >= ELEV_MIN_RANGE - 1.0
    assert float(route_y.min()) >= ELEV_FLOOR - 0.5 and float(route_y.max()) <= ELEV_FLOOR + ELEV_SPAN_MAX + 1.0
    # 3) start zone clear of barriers / ramps.
    sy, sx = np.ogrid[:MAP, :MAP]
    near = ((sx - (MAP / 2 + grid["x"] * RATIO)) ** 2 + (sy - (MAP / 2 + grid["z"] * RATIO)) ** 2) <= (START_CLEAR * RATIO) ** 2
    for b in barriers:
        bx, by = int(round(MAP / 2 + b["x"] * RATIO)), int(round(MAP / 2 + b["z"] * RATIO))
        assert not bool(near[by, bx]), f"{tid}: {b['id']} inside start zone"

    # ----- write PNG maps ---------------------------------------------------
    out_dir = TEX_ROOT / tid
    out_dir.mkdir(parents=True, exist_ok=True)
    coll_path, height_path = out_dir / "collision.png", out_dir / "height.png"
    Image.fromarray(coll).save(coll_path, optimize=True)
    Image.fromarray(height_rgb).save(height_path, optimize=True)

    route_out = [[r4(p[0]), r4(p[1])] for p in route]
    theme = spec["theme"]
    pack = {
        "id": tid, "version": VERSION, "order": spec["order"],
        "trackId": tid, "name": spec["name"], "nameZh": spec["nameZh"],
        "subtitle": spec["subtitle"], "tagline": spec["tagline"],
        "lapLength": round(arc_len, 1), "lapEstimateSec": round(lap_sec, 1), "sampleStep": round(arc_len / n, 2),
        "halfWidth": round(half_width, 2), "mapSize": MAP, "worldSize": WORLD,
        "collisionUrl": f"textures/tracks/{tid}/collision.png",
        "heightUrl": f"textures/tracks/{tid}/height.png",
        "spawn": spawn, "grid": grid,
        "route": route_out,
        "routeY": [r4(v) for v in route_y],
        "elevation": dict(elev["stats"]),
        "start": start, "finish": finish, "checkpoints": checkpoints,
        "barriers": barriers, "arrows": arrows,
        "shape": spec["shape"], "shapeParams": spec.get("shapeParams", {}),
        "jumpPattern": jump_pattern,
        "obstaclePattern": "legacy_dividers" if jump_pattern == "legacy" else "v8_bulwark",
        "jumps": {
            "pattern": jump_pattern,
            "config": {"minLaunchSpeed": JUMP["minLaunchSpeed"], "cruiseSpeed": JUMP["cruiseSpeed"],
                       "minFlightFrames": JUMP["minFlightFrames"], "maxFlightFrames": JUMP["maxFlightFrames"]},
            "ramps": ramps,
        },
        "terrain": {"base": spec["terrain"]["base"], "features": spec["terrain"]["features"]},
        "theme": theme,
        "startClearRadius": START_CLEAR,
        "mechanics": {
            "type": mech.get("type", "none"), "id": mech.get("id", "none"),
            "nameEn": mech.get("nameEn", spec["name"]), "nameZh": mech.get("nameZh", spec["nameZh"]),
            "desc": mech.get("desc", ""), "params": mech.get("params", {}),
        },
        "boosts": boosts, "hazards": hazards, "pulseGates": pulse_gates,
        "physics": spec.get("physics"),
        "dividers": dividers,
    }
    if jump_pattern == "legacy":
        pack["legacyPattern"] = {
            "source": LEGACY_PATTERN["source"], "selectionSeed": LEGACY_PATTERN_SEED,
            "patternHalfWidth": LEGACY_PATTERN["halfWidth"], "patternLapLength": LEGACY_PATTERN["lapLength"],
            "ramp": dict(LEGACY_PATTERN["ramp"]),
            "jumps": [{"legacyId": pj.get("legacyId"), "station": pj["station"],
                       "targetDelta": pj["targetDelta"], "arc": pj["arc"],
                       "chord": pj["chord"], "flightFrames": pj["flightFrames"]} for pj in LEGACY_PATTERN["jumps"]],
            "obstacles": [{"id": ob["id"], "station": ob["station"], "side": ob["side"],
                           "gridDistance": ob["gridDistance"]} for ob in LEGACY_PATTERN["obstacles"]],
            "obstacleProfile": dict(LEGACY_PATTERN["obstacleProfile"]),
        }

    manifest = {
        "version": VERSION, "generator": "tools/build-tracks.py", "id": tid, "name": spec["name"],
        "nameZh": spec["nameZh"], "shape": spec["shape"], "shapeParams": spec.get("shapeParams", {}),
        "lapLength": round(arc_len, 1), "lapEstimateSec": round(lap_sec, 1),
        "samples": n, "sampleStep": round(arc_len / n, 2),
        "minRadius": round(float(rad.min()), 1), "minSelfClearance": round(min_sep, 1),
        "halfWidth": round(half_width, 2), "widthPx": width_px,
        "bounds": {"x": [round(xmin, 1), round(xmax, 1)], "z": [round(zmin, 1), round(zmax, 1)]},
        "elevation": {"min": r4(route_y.min()), "max": r4(route_y.max()), "range": r4(route_y.max() - route_y.min()),
                      "maxGrade": round(max(float(elev["stats"]["maxGrade"]), step_grade), 5),
                      "terms": spec["elevation"]["terms"]},
        "shape": spec["shape"], "shapeParams": spec.get("shapeParams", {}),
        "generation": {"kind": "random" if spec["shape"] == "random" else spec["shape"],
                       "seed": (spec.get("shapeParams") or {}).get("seed"),
                       "symmetric": spec["shape"] != "random"},
        "jumpPattern": jump_pattern,
        "obstaclePattern": "legacy_dividers" if jump_pattern == "legacy" else "v8_bulwark",
        "jumpCount": len(ramps), "barrierCount": len(barriers), "dividerCount": len(dividers),
        "obstacleCount": len(barriers) + len(dividers),
        "jumpStations": [round(r["station"], 6) for r in ramps],
        "arrowCount": len(arrows), "arrowKinds": {k: kinds.count(k) for k in sorted(set(kinds))},
        "mechanic": {"id": mech.get("id", "none"), "type": mech.get("type", "none"),
                     "nameZh": mech.get("nameZh", ""), "nameEn": mech.get("nameEn", ""),
                     "boostCount": len(boosts), "hazardCount": len(hazards), "pulseGateCount": len(pulse_gates),
                     "physics": spec.get("physics")},
        "outputs": {
            "collision": {"path": f"client/public/hexgl/textures/tracks/{tid}/collision.png",
                          "sha256": hashlib.sha256(coll_path.read_bytes()).hexdigest(),
                          "bytes": coll_path.stat().st_size, **{k: stats[k] for k in ("roadPixels", "ringPixels", "barrierPixels", "rampPixels", "dividerPixels")}},
            "height": {"path": f"client/public/hexgl/textures/tracks/{tid}/height.png",
                       "sha256": hashlib.sha256(height_path.read_bytes()).hexdigest(),
                       "bytes": height_path.stat().st_size},
        },
    }
    print(f"  shape={spec['shape']} seed={(spec.get('shapeParams') or {}).get('seed')} jumpPattern={jump_pattern} "
          f"obstaclePattern={pack['obstaclePattern']}")
    print(f"  jumps={len(ramps)} barriers={len(barriers)} dividers={len(dividers)} arrows={len(arrows)} kinds={manifest['arrowKinds']}")
    for rp in ramps:
        b = next((x for x in barriers if x["jumpId"] == rp["jumpId"]), None)
        if b:
            print(f"    {rp['name']}: lip s={rp['station']:.3f} chord={rp['chord']:.0f} frames={rp['flightFrames']} "
                  f"speed={rp['flightSpeed']:.2f} arc={rp['arc']} | barrier s={b['station']:.3f} span=±{b['halfSpan']} px={stats['barrierPixels'][b['id']]}")
        else:
            print(f"    {rp['name']}: lip s={rp['station']:.3f} target s={rp['targetStation']:.3f} chord={rp['chord']:.0f} "
                  f"frames={rp['flightFrames']} speed={rp['flightSpeed']:.2f} arc={rp['arc']} | legacy pattern (no bulwark)")
    for dv in dividers:
        print(f"    {dv['id']}: side={dv['side']:+d} station={dv['station']:.4f} dist={dv['gridDistance']:.1f} "
              f"inner={dv['inner']} outer={dv['outer']} radius={dv['radius']} px={stats['dividerPixels'][dv['id']]}")
    return pack, manifest, arc_len


# --------------------------------------------------------------------------- #
# Outputs
# --------------------------------------------------------------------------- #
def _nz(o):
    """JSON hygiene: collapse -0.0 to +0.0 so the JS payloads compare equal to the
    Python-side values (assert.deepEqual treats -0 and 0 as different)."""
    if isinstance(o, float):
        return 0.0 if o == 0.0 else o
    if isinstance(o, dict):
        return {k: _nz(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_nz(v) for v in o]
    return o


def write_outputs(packs, manifests, preview_items):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    EXPORTS.mkdir(parents=True, exist_ok=True)
    PREVIEWS.mkdir(parents=True, exist_ok=True)

    js = [
        "/* AUTO-GENERATED by tools/build-tracks.py — v8 FIVE FUTURE CIRCUIT PACKS. */",
        "/* Do not edit by hand: re-run `python tools/build-tracks.py`. */",
        "window.HEXRUSH_TRACK_PACKS = " + json.dumps(_nz({p["id"]: p for p in packs}), separators=(",", ":"), ensure_ascii=False) + ";",
        "",
    ]
    (DATA_DIR / "track-packs.js").write_text("\n".join(js), encoding="utf-8")

    order = [p["id"] for p in packs]
    index = {
        "version": VERSION,
        "default": order[0],
        "order": order,
        "tracks": [{
            "id": p["id"], "order": p["order"], "name": p["name"], "nameZh": p["nameZh"],
            "subtitle": p["subtitle"], "tagline": p["tagline"],
            "lapLength": p["lapLength"], "lapEstimateSec": p["lapEstimateSec"], "halfWidth": p["halfWidth"],
            "style": p["theme"]["pattern"], "backdrop": p["theme"]["backdrop"],
            "accents": ["#" + format(p["theme"]["primary"], "06x"), "#" + format(p["theme"]["secondary"], "06x"), "#" + format(p["theme"]["accent"], "06x")],
            "road": ["#" + format(p["theme"]["roadA"], "06x"), "#" + format(p["theme"]["roadB"], "06x")],
            "sky": ["#" + format(p["theme"]["skyTop"], "06x"), "#" + format(p["theme"]["skyMid"], "06x"), "#" + format(p["theme"]["skyBottom"], "06x")],
            "shape": p.get("shape"), "jumpPattern": p.get("jumpPattern"), "obstaclePattern": p.get("obstaclePattern"),
            "obstacles": len(p["barriers"]) + len(p.get("dividers", [])), "barriers": len(p["barriers"]),
            "dividers": len(p.get("dividers", [])), "jumps": len(p["jumps"]["ramps"]),
            "arrows": len(p["arrows"]), "checkpoints": len(p["checkpoints"]),
            "elevation": {"min": p["elevation"]["min"], "max": p["elevation"]["max"], "range": p["elevation"]["range"]},
            "mechanic": {"id": p["mechanics"]["id"], "type": p["mechanics"]["type"],
                         "nameZh": p["mechanics"]["nameZh"], "nameEn": p["mechanics"]["nameEn"],
                         "boosts": len(p.get("boosts", [])), "hazards": len(p.get("hazards", [])),
                         "pulseGates": len(p.get("pulseGates", []))},
            "route": [[round(pt[0], 1), round(pt[1], 1)] for pt in p["route"]],
        } for p in packs],
    }
    (DATA_DIR / "tracks-index.json").write_text(json.dumps(_nz(index), separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")

    arena = {}
    for p in packs:
        col = lambda key: "#" + format(p["theme"][key], "06x")
        arena[p["id"]] = {
            "version": VERSION, "id": p["id"], "trackId": p["trackId"], "order": p["order"],
            "name": p["name"], "nameZh": p["nameZh"],
            "subtitle": p["subtitle"], "tagline": p["tagline"],
            "lapLength": p["lapLength"], "lapEstimateSec": p["lapEstimateSec"], "halfWidth": p["halfWidth"],
            "style": p["theme"]["pattern"], "backdrop": p["theme"]["backdrop"],
            "accents": [col("primary"), col("secondary"), col("accent")],
            "road": [col("roadA"), col("roadB")],
            "sky": [col("skyTop"), col("skyMid"), col("skyBottom")],
            "shape": p.get("shape"), "jumpPattern": p.get("jumpPattern"), "obstaclePattern": p.get("obstaclePattern"),
            "obstacles": len(p["barriers"]) + len(p.get("dividers", [])),
            "dividerCount": len(p.get("dividers", [])),
            "stationCount": len(p["checkpoints"]),
            "elevation": p["elevation"],
            "route": p["route"], "start": p["start"], "finish": p["finish"],
            "checkpoints": p["checkpoints"], "barriers": p["barriers"],
            "barrierStations": [b["station"] for b in p["barriers"]],
            "dividers": p.get("dividers", []),
            "jumps": [{"id": r["id"], "x": r["foot"]["x"], "z": r["foot"]["z"], "station": r["footStation"]} for r in p["jumps"]["ramps"]],
            "jumpRamps": [{"id": r["id"], "station": r["station"], "foot": {"x": r["foot"]["x"], "z": r["foot"]["z"]},
                           "lip": {"x": r["lip"]["x"], "z": r["lip"]["z"]}, "target": {"x": r["target"]["x"], "z": r["target"]["z"]},
                           "halfWidth": r["halfWidth"]} for r in p["jumps"]["ramps"]],
            "arrows": [{"id": a["id"], "kind": a["kind"], "x": a["x"], "z": a["z"], "yaw": a["yaw"],
                        "tx": a["tx"], "tz": a["tz"]} for a in p["arrows"]],
            "boosts": [{"id": d["id"], "station": d["station"], "x": d["x"], "z": d["z"], "tx": d["tx"], "tz": d["tz"],
                        "rx": d["rx"], "rz": d["rz"], "length": d["length"], "halfWidth": d["halfWidth"],
                        "strength": d.get("strength"), "holdFrames": d.get("holdFrames"), "color": d.get("color")}
                       for d in p.get("boosts", [])],
            "hazards": [{"id": h["id"], "station": h["station"], "x": h["x"], "z": h["z"], "tx": h["tx"], "tz": h["tz"],
                         "rx": h["rx"], "rz": h["rz"], "length": h["length"], "halfWidth": h["halfWidth"],
                         "drag": h.get("drag"), "minSpeed": h.get("minSpeed"), "outside": h.get("outside")}
                        for h in p.get("hazards", [])],
            "pulseGates": [{"id": g["id"], "gateId": g["gateId"], "station": g["station"], "x": g["x"], "z": g["z"],
                            "tx": g["tx"], "tz": g["tz"], "rx": g["rx"], "rz": g["rz"],
                            "amount": g["amount"], "holdFrames": g["holdFrames"], "color": g["color"]}
                           for g in p.get("pulseGates", [])],
            "physics": p.get("physics"),
            "mechanics": p["mechanics"],
            "grid": p["grid"],
            "accent": col("primary"),
        }
    (DATA_DIR / "arena-tracks.json").write_text(json.dumps(_nz({"version": VERSION, "default": order[0], "order": order, "tracks": arena}), separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")

    for m in manifests:
        (EXPORTS / f"track-{m['id']}.json").write_text(json.dumps(m, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    summary = {"version": VERSION, "generator": "tools/build-tracks.py", "tracks": manifests}
    (EXPORTS / "tracks-v8.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return order


def draw_preview(preview_items):
    W, H = 1920, 1280
    img = Image.new("RGB", (W, H), (6, 10, 20))
    d = ImageDraw.Draw(img)
    for idx, item in enumerate(preview_items):
        spec, route, pack, m = item
        col = (idx % 3) * 640
        row = (idx // 3) * 640
        ox, oy = col + 320, row + 350
        sc = 0.108
        th = pack["theme"]
        accent = (th["primary"] >> 16 & 255, th["primary"] >> 8 & 255, th["primary"] & 255)
        road = (th["roadB"] >> 16 & 255, th["roadB"] >> 8 & 255, th["roadB"] & 255)
        pts = [(ox + p[0] * sc, oy + p[1] * sc) for p in route]
        d.rectangle([col + 8, row + 8, col + 632, row + 632], outline=(22, 34, 54))
        d.line(pts, fill=road, width=13)
        d.line(pts, fill=accent, width=3)
        # barriers
        for b in pack["barriers"]:
            cxp, cyp = ox + b["x"] * sc, oy + b["z"] * sc
            rx, rz = b["rx"] * sc, b["rz"] * sc
            hw = b["halfSpan"] * sc
            d.line([(cxp - rx * hw, cyp - rz * hw), (cxp + rx * hw, cyp + rz * hw)], fill=(255, 80, 70), width=5)
        # original-pattern lane dividers (amber capsules, axis from inner to outer)
        for dv in pack.get("dividers", []):
            ax0 = ox + (dv["x"] + dv["rx"] * dv["side"] * dv["inner"]) * sc
            ay0 = oy + (dv["z"] + dv["rz"] * dv["side"] * dv["inner"]) * sc
            ax1 = ox + (dv["x"] + dv["rx"] * dv["side"] * dv["outer"]) * sc
            ay1 = oy + (dv["z"] + dv["rz"] * dv["side"] * dv["outer"]) * sc
            d.line([(ax0, ay0), (ax1, ay1)], fill=(255, 190, 90), width=5)
        # ramps (small triangle)
        for rp in pack["jumps"]["ramps"]:
            fx, fy = ox + rp["foot"]["x"] * sc, oy + rp["foot"]["z"] * sc
            lx, ly = ox + rp["lip"]["x"] * sc, oy + rp["lip"]["z"] * sc
            d.line([(fx, fy), (lx, ly)], fill=(255, 220, 90), width=5)
        # arrows
        for a in pack["arrows"]:
            axp, ayp = ox + a["x"] * sc, oy + a["z"] * sc
            fx, fz = a["fx"], a["fz"]
            tip = (axp + fx * 7, ayp + fz * 7)
            base = (axp - fx * 4, ayp - fz * 4)
            nx, nz = a["gx"] * 3.4, a["gz"] * 3.4
            c = (255, 255, 255) if a["kind"] == "jump" else (150, 235, 255)
            d.polygon([tip, (base[0] + nx, base[1] + nz), (base[0] - nx, base[1] - nz)], fill=c)
        # boost pads (cyan-orange bars) and hazards (sand hatches)
        for bd in pack.get("boosts", []):
            bx0, by0 = ox + bd["x"] * sc, oy + bd["z"] * sc
            hx, hz = bd["tx"] * bd["length"] * 0.5 * sc, bd["tz"] * bd["length"] * 0.5 * sc
            d.line([(bx0 - hx, by0 - hz), (bx0 + hx, by0 + hz)], fill=(255, 190, 60), width=5)
        for hz_ in pack.get("hazards", []):
            hxp, hyp = ox + hz_["x"] * sc, oy + hz_["z"] * sc
            d.rectangle([hxp - 4, hyp - 4, hxp + 4, hyp + 4], outline=(240, 170, 80), width=2)
        for c in pack["checkpoints"]:
            cxp, cyp = ox + c["x"] * sc, oy + c["z"] * sc
            d.ellipse([cxp - 5, cyp - 5, cxp + 5, cyp + 5], outline=(120, 255, 190), width=2)
        sxp, syp = ox + pack["grid"]["x"] * sc, oy + pack["grid"]["z"] * sc
        d.ellipse([sxp - 7, syp - 7, sxp + 7, syp + 7], fill=(255, 210, 80))
        fxp, fyp = ox + pack["finish"]["x"] * sc, oy + pack["finish"]["z"] * sc
        d.rectangle([fxp - 5, fyp - 5, fxp + 5, fyp + 5], outline=(255, 255, 255), width=2)
        d.text((col + 20, row + 16), f"0{idx + 1}  {spec['name']} / {spec['nameZh']}", fill=(240, 248, 255))
        mech_txt = (m.get("mechanic") or {}).get("nameEn", "")
        d.text((col + 20, row + 34), f"len {m['lapLength']:.0f}  est {m['lapEstimateSec']:.0f}s  minR {m['minRadius']:.0f}  jumps {m['jumpCount']}  arrows {m['arrowCount']}  {spec['shape']}  {mech_txt}", fill=(150, 190, 215))
        # v8.2 elevation profile sparkline (deck height along the lap).
        ry = pack.get("routeY") or []
        if ry:
            e = m["elevation"]
            base_y, span_y = row + 618, 40.0
            lo, hi = e["min"], e["max"]
            npts = len(ry) - 1
            prof = []
            for q in range(0, 301):
                k = int(round(q / 300.0 * npts)) % npts
                yy = base_y - (ry[k] - lo) / max(1.0, hi - lo) * span_y
                prof.append((col + 20 + q, yy))
            d.rectangle([col + 16, base_y - span_y - 6, col + 324, base_y + 8], outline=(22, 34, 54))
            d.line(prof, fill=accent, width=2)
            d.text((col + 332, base_y - span_y - 2), f"elev {e['min']:.0f}-{e['max']:.0f}  {e['range']:.0f}u", fill=(170, 205, 225))
            d.text((col + 332, base_y - span_y + 14), f"grade max {e['maxGrade'] * 100:.1f}%", fill=(120, 160, 185))
    img.save(PREVIEWS / "tracks-v8-overview.png")


def route_overlap(route_a, route_b):
    """Directed route-difference stats: mean nearest distance, near fraction, same-corridor fraction."""
    a = np.asarray(route_a[:-1], dtype=float)
    b = np.asarray(route_b[:-1], dtype=float)
    ta = np.roll(a, -1, axis=0) - a
    ta /= np.maximum(1e-9, np.linalg.norm(ta, axis=1))[:, None]
    tb = np.roll(b, -1, axis=0) - b
    tb /= np.maximum(1e-9, np.linalg.norm(tb, axis=1))[:, None]
    sa, sb = a[::6], b[::4]
    tsa, tsb = ta[::6], tb[::4]
    cos30 = math.cos(math.radians(30.0))
    dists, corridor = [], 0
    for k in range(len(sa)):
        d = np.linalg.norm(sb - sa[k], axis=1)
        m = d < 150.0
        dists.append(float(d.min()))
        if bool(m.any()) and float(np.abs(tsb[m] @ tsa[k]).max()) > cos30:
            corridor += 1
    return float(np.mean(dists)), float(np.mean(np.asarray(dists) < 150.0)), corridor / float(len(sa))


def main():
    import sys
    import build_legacy_aurora
    packs, manifests, previews = [], [], []
    legacy_pack, legacy_manifest = build_legacy_aurora.build_legacy_aurora(sys.modules[__name__])
    legacy_ids = legacy_pattern_ids()
    print(f"\nSeeded original-pattern pick (seed {LEGACY_PATTERN_SEED}): {', '.join(legacy_ids)}")
    for spec in TRACKS:
        if spec["id"] in legacy_ids:
            spec["jumpPattern"] = "legacy"
            spec["obstaclePattern"] = "legacy_dividers"
        else:
            spec["jumpPattern"] = "v8_bulwark"
            spec["obstaclePattern"] = "v8_bulwark"
    packs.append(legacy_pack)
    manifests.append(legacy_manifest)
    previews.append(({"name": legacy_pack["name"], "nameZh": legacy_pack["nameZh"], "shape": "legacy-v7"},
                     legacy_pack["route"], legacy_pack, legacy_manifest))
    for spec in sorted(TRACKS, key=lambda s: s["order"]):
        pack, manifest, _arc = build_track(spec)
        packs.append(pack)
        manifests.append(manifest)
        previews.append((spec, pack["route"], pack, manifest))
    order = write_outputs(packs, manifests, previews)
    draw_preview(previews)

    # Cross-track uniqueness: different ids, different routes.
    for i in range(len(packs)):
        for j in range(i + 1, len(packs)):
            a, b = packs[i], packs[j]
            assert a["id"] != b["id"]
            mean_d, near_frac, corridor = route_overlap(a["route"], b["route"])
            print(f"pair {a['id']} vs {b['id']}: mean nearest {mean_d:.1f}  near(<150) {near_frac * 100:.1f}%  "
                  f"same-corridor {corridor * 100:.1f}%")
            assert mean_d > 200.0, f"{a['id']} and {b['id']} routes are too similar ({mean_d:.1f})"
            # "Same corridor" = within 150 world units AND heading within 30 degrees; crossing at an
            # angle is a legitimately different route, running along the same lane is not.
            assert corridor < 0.30, f"{a['id']} and {b['id']} routes share too much roadway ({corridor * 100:.1f}%)"

    print("\nwrote", len(packs), "tracks:", ", ".join(order))
    print("  client/public/hexgl/data/track-packs.js")
    print("  client/public/hexgl/data/tracks-index.json")
    print("  client/public/hexgl/data/arena-tracks.json")
    print("  design/exports/tracks-v8.json (+ per-track manifests)")
    print("  design/previews/tracks-v8-overview.png")


if __name__ == "__main__":
    main()

"""HexRush v10 · 赛道道具程序化建模 → r53 JSON 几何体。

沿用 tools/build-ship03.py 的纯 Python 程序化硬表面建模 + 烘焙顶点色方法，
无需 Blender / 外部素材。输出可直接由 HexGL 的 bkcore.threejs.Loader 读取：

  client/public/hexgl/geometries/items/box/box.js       神秘道具箱（金色描边装甲箱）
  client/public/hexgl/geometries/items/nitro/nitro.js   双罐氮气推进器
  client/public/hexgl/geometries/items/missile/missile.js 追踪导弹
  client/public/hexgl/geometries/items/mine/mine.js     电磁地雷
  client/public/hexgl/geometries/items/shield/shield.js 六边形能量护盾

用法：python tools/build-items.py
"""
import json
import math
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
OUT_DIR = os.path.join(ROOT, 'client', 'public', 'hexgl', 'geometries', 'items')

LIGHT = (0.35, 0.85, 0.45)
_ll = math.sqrt(sum(v * v for v in LIGHT))
LIGHT = tuple(v / _ll for v in LIGHT)

PALETTE = {
    'crate_dark': (0.055, 0.105, 0.19),
    'crate_blue': (0.09, 0.24, 0.42),
    'crate_panel': (0.12, 0.46, 0.72),
    'gold_glow': (1.0, 0.74, 0.22),
    'cyan_glow': (0.25, 0.92, 1.0),
    'white_glow': (0.86, 0.97, 1.0),
    'steel': (0.52, 0.64, 0.78),
    'steel_dark': (0.16, 0.24, 0.36),
    'nitro_blue': (0.12, 0.42, 0.86),
    'nitro_cyan': (0.34, 0.90, 1.0),
    'rocket_red': (0.94, 0.20, 0.24),
    'rocket_orange': (1.0, 0.48, 0.16),
    'rocket_dark': (0.28, 0.08, 0.12),
    'warn_yellow': (1.0, 0.84, 0.28),
    'mine_purple': (0.34, 0.14, 0.56),
    'mine_dark': (0.11, 0.06, 0.22),
    'mine_magenta': (0.98, 0.26, 0.92),
    'shield_blue': (0.10, 0.38, 0.92),
    'shield_cyan': (0.28, 0.88, 1.0),
    'shield_white': (0.72, 0.98, 1.0),
}
GLOW_KEYS = {'gold_glow', 'cyan_glow', 'white_glow', 'nitro_cyan', 'rocket_orange',
             'warn_yellow', 'mine_magenta', 'shield_cyan', 'shield_white'}


def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def mul(a, s): return (a[0] * s, a[1] * s, a[2] * s)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
def norm(v):
    l = math.sqrt(dot(v, v))
    return (v[0] / l, v[1] / l, v[2] / l) if l > 1e-12 else (0.0, 1.0, 0.0)
def lerp(a, b, t): return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


class Mesh:
    def __init__(self, name, target_size):
        self.name = name
        self.target_size = target_size
        self.tris = []

    def tri(self, a, b, c, color, hint=None):
        n = norm(cross(sub(b, a), sub(c, a)))
        if hint is not None:
            cen = ((a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0, (a[2] + b[2] + c[2]) / 3.0)
            if dot(n, hint) < 0:
                b, c = c, b
                n = (-n[0], -n[1], -n[2])
        self.tris.append(((a, b, c), (n, n, n), color))

    def quad(self, a, b, c, d, color, hint=None):
        self.tri(a, b, c, color, hint)
        self.tri(a, c, d, color, hint)


def add_box(m, center, half, color):
    cx, cy, cz = center
    hx, hy, hz = half
    x0, x1 = cx - hx, cx + hx
    y0, y1 = cy - hy, cy + hy
    z0, z1 = cz - hz, cz + hz
    p = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
         (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    m.quad(p[4], p[5], p[6], p[7], color, (0, 0, 1))
    m.quad(p[1], p[0], p[3], p[2], color, (0, 0, -1))
    m.quad(p[5], p[1], p[2], p[6], color, (1, 0, 0))
    m.quad(p[0], p[4], p[7], p[3], color, (-1, 0, 0))
    m.quad(p[7], p[6], p[2], p[3], color, (0, 1, 0))
    m.quad(p[0], p[1], p[5], p[4], color, (0, -1, 0))


def _basis(axis):
    ref = (1.0, 0.0, 0.0) if abs(axis[0]) < 0.82 else (0.0, 1.0, 0.0)
    u = norm(cross(axis, ref))
    v = norm(cross(axis, u))
    return u, v


def add_cylinder(m, p0, p1, r0, r1, segs, color, cap_color=None, cap0=True, cap1=True):
    axis = norm(sub(p1, p0))
    u, v = _basis(axis)
    center = mul(add(p0, p1), 0.5)
    ring0, ring1 = [], []
    for i in range(segs):
        t = 2.0 * math.pi * i / segs
        rad = add(mul(u, math.cos(t)), mul(v, math.sin(t)))
        ring0.append(add(p0, mul(rad, r0)))
        if r1 > 1e-6:
            ring1.append(add(p1, mul(rad, r1)))
    cap_color = cap_color or color
    for i in range(segs):
        j = (i + 1) % segs
        if r1 <= 1e-6:
            a, b = ring0[i], ring0[j]
            mid = mul(add(add(a, b), p1), 1.0 / 3.0)
            m.tri(a, b, p1, color, sub(mid, center))
        elif r0 <= 1e-6:
            a, b = ring1[i], ring1[j]
            mid = mul(add(add(a, b), p0), 1.0 / 3.0)
            m.tri(a, b, p0, color, sub(mid, center))
        else:
            a, b, c, d = ring0[i], ring0[j], ring1[j], ring1[i]
            mid = mul(add(add(a, b), add(c, d)), 0.25)
            m.quad(a, b, c, d, color, sub(mid, center))
        if cap0 and r0 > 1e-6:
            m.tri(p0, ring0[j], ring0[i], cap_color, mul(axis, -1.0))
        if cap1 and r1 > 1e-6:
            m.tri(p1, ring1[i], ring1[j], cap_color, axis)


def add_sphere(m, center, radius, rings, segs, color):
    rows = []
    for r in range(rings + 1):
        lat = -math.pi / 2 + math.pi * r / rings
        rr = max(0.0001, math.cos(lat)) * radius
        yy = math.sin(lat) * radius
        row = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            row.append((center[0] + math.cos(a) * rr, center[1] + yy, center[2] + math.sin(a) * rr))
        rows.append(row)
    for r in range(rings):
        for s in range(segs):
            j = (s + 1) % segs
            a, b, c, d = rows[r][s], rows[r][j], rows[r + 1][j], rows[r + 1][s]
            mid = mul(add(add(a, b), add(c, d)), 0.25)
            hint = sub(mid, center)
            if r == 0:
                m.tri(a, c, d, color, hint)
            elif r == rings - 1:
                m.tri(a, b, c, color, hint)
            else:
                m.quad(a, b, c, d, color, hint)


# ------------------------------------------------------------------ models

def build_box():
    m = Mesh('item_box', 11.0)
    # 内层深蓝能量核心 + 六面装甲板
    add_box(m, (0, 0, 0), (3.55, 3.55, 3.55), 'crate_dark')
    for axis in [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]:
        c = mul(axis, 3.62)
        if axis[0] != 0:
            add_box(m, c, (0.22, 2.65, 2.65), 'crate_panel')
            add_box(m, mul(axis, 3.83), (0.12, 1.45, 1.45), 'cyan_glow')
            add_box(m, mul(axis, 3.94), (0.10, 0.55, 0.55), 'white_glow')
        elif axis[1] != 0:
            add_box(m, c, (2.65, 0.22, 2.65), 'crate_blue')
            add_box(m, mul(axis, 3.83), (1.45, 0.12, 1.45), 'gold_glow')
            add_box(m, mul(axis, 3.94), (0.55, 0.10, 0.55), 'white_glow')
        else:
            add_box(m, c, (2.65, 2.65, 0.22), 'crate_panel')
            add_box(m, mul(axis, 3.83), (1.45, 1.45, 0.12), 'cyan_glow')
            add_box(m, mul(axis, 3.94), (0.55, 0.55, 0.10), 'white_glow')
    # 12 条金色发光棱边
    for sy in (-1, 1):
        for sz in (-1, 1):
            add_box(m, (0, sy * 3.86, sz * 3.86), (4.3, 0.36, 0.36), 'gold_glow')
    for sx in (-1, 1):
        for sz in (-1, 1):
            add_box(m, (sx * 3.86, 0, sz * 3.86), (0.36, 4.3, 0.36), 'gold_glow')
    for sx in (-1, 1):
        for sy in (-1, 1):
            add_box(m, (sx * 3.86, sy * 3.86, 0), (0.36, 0.36, 4.3), 'gold_glow')
    # 8 个冰蓝角标
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                add_box(m, (sx * 4.05, sy * 4.05, sz * 4.05), (0.52, 0.52, 0.52), 'cyan_glow')
    return m


def build_nitro():
    m = Mesh('item_nitro', 9.0)
    for sx in (-1, 1):
        x = sx * 1.62
        # 主罐体：后部推进锥 + 钢蓝罐身 + 青色能量箍
        add_cylinder(m, (x, 0, -4.0), (x, 0, -2.5), 0.95, 1.52, 12, 'steel_dark', 'steel_dark')
        add_cylinder(m, (x, 0, -2.5), (x, 0, 2.8), 1.55, 1.55, 14, 'nitro_blue', 'steel')
        add_cylinder(m, (x, 0, 2.8), (x, 0, 4.35), 1.55, 0.0, 14, 'steel')
        for z, r, col in [(-1.85, 1.62, 'nitro_cyan'), (0.15, 1.64, 'cyan_glow'), (2.05, 1.62, 'nitro_cyan')]:
            add_cylinder(m, (x, 0, z - 0.26), (x, 0, z + 0.26), r, r, 14, col, col, False, False)
        # 后喷口内芯
        add_cylinder(m, (x, 0, -4.12), (x, 0, -4.02), 0.72, 0.58, 12, 'white_glow', 'white_glow', False, False)
        # 外侧稳定翼
        outer = sx * 3.42
        add_box(m, (outer, 0, -1.65), (0.28, 0.22, 1.62), 'steel')
        add_box(m, (outer + sx * 0.06, 0, -2.7), (0.20, 1.12, 0.58), 'nitro_cyan')
    # 中间蓝色能量桥 + 白色箭头灯
    add_box(m, (0, 1.42, 0.25), (1.15, 0.32, 2.25), 'steel')
    add_box(m, (0, 1.78, 0.35), (0.46, 0.14, 1.62), 'white_glow')
    add_box(m, (0, -1.42, 0.25), (1.15, 0.32, 2.25), 'steel_dark')
    return m


def build_missile():
    m = Mesh('item_missile', 9.0)
    # 弹体沿 +Z，尾喷口朝 -Z
    add_cylinder(m, (0, 0, -3.55), (0, 0, -2.9), 0.72, 1.32, 12, 'rocket_dark', 'rocket_dark')
    add_cylinder(m, (0, 0, -4.0), (0, 0, -3.55), 0.82, 0.82, 12, 'rocket_orange', 'rocket_orange', False, False)
    add_cylinder(m, (0, 0, -2.9), (0, 0, 1.75), 1.48, 1.48, 14, 'rocket_red', 'rocket_red')
    add_cylinder(m, (0, 0, -0.95), (0, 0, -0.35), 1.54, 1.54, 14, 'white_glow', 'white_glow', False, False)
    add_cylinder(m, (0, 0, 0.55), (0, 0, 1.15), 1.54, 1.54, 14, 'rocket_orange', 'rocket_orange', False, False)
    add_cylinder(m, (0, 0, 1.75), (0, 0, 4.55), 1.48, 0.0, 14, 'rocket_orange')
    # 四片尾翼
    for sx in (-1, 1):
        add_box(m, (sx * 2.12, 0, -2.05), (1.05, 0.19, 1.45), 'rocket_dark')
        add_box(m, (sx * 2.78, 0, -2.38), (0.42, 0.23, 0.92), 'warn_yellow')
    for sy in (-1, 1):
        add_box(m, (0, sy * 2.12, -2.05), (0.19, 1.05, 1.45), 'rocket_red')
        add_box(m, (0, sy * 2.78, -2.38), (0.23, 0.42, 0.92), 'warn_yellow')
    # 导引头与侧向姿态喷口
    add_cylinder(m, (0, 0, 3.25), (0, 0, 3.95), 0.72, 0.28, 12, 'white_glow', 'white_glow')
    for sx in (-1, 1):
        add_cylinder(m, (sx * 1.38, 0, 1.38), (sx * 1.92, 0, 1.38), 0.38, 0.24, 10, 'steel_dark')
    return m


def build_mine():
    m = Mesh('item_mine', 8.5)
    add_sphere(m, (0, 0, 0), 2.65, 8, 14, 'mine_purple')
    # 赤道能量带
    add_cylinder(m, (0, -0.42, 0), (0, 0.42, 0), 2.74, 2.74, 18, 'mine_magenta', 'mine_magenta', False, False)
    add_cylinder(m, (0, -0.16, 0), (0, 0.16, 0), 2.78, 2.78, 18, 'white_glow', 'white_glow', False, False)
    # 6 根主尖刺 + 8 根斜向尖刺
    main_dirs = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
    for d in main_dirs:
        p0 = mul(d, 2.25)
        p1 = mul(d, 4.25)
        add_cylinder(m, p0, p1, 0.62, 0.0, 10, 'mine_dark')
        add_cylinder(m, mul(d, 3.55), mul(d, 4.12), 0.44, 0.0, 10, 'mine_magenta')
    k = 1.0 / math.sqrt(3.0)
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                d = (sx * k, sy * k, sz * k)
                add_cylinder(m, mul(d, 2.25), mul(d, 3.55), 0.42, 0.0, 8, 'mine_magenta')
    # 顶部信标
    add_cylinder(m, (0, 4.05, 0), (0, 4.7, 0), 0.26, 0.26, 8, 'warn_yellow')
    return m


def build_shield():
    m = Mesh('item_shield', 8.5)
    # 六边形能量盾：外层靛蓝装甲 + 青蓝能量层 + 白色核心
    add_cylinder(m, (0, 0, -0.72), (0, 0, 0.72), 3.78, 3.78, 6, 'shield_blue', 'shield_blue')
    add_cylinder(m, (0, 0, 0.72), (0, 0, 1.05), 3.38, 3.05, 6, 'steel_dark', 'steel_dark')
    add_cylinder(m, (0, 0, 1.05), (0, 0, 1.38), 2.72, 2.72, 6, 'shield_cyan', 'shield_cyan')
    add_cylinder(m, (0, 0, 1.38), (0, 0, 1.68), 1.72, 1.72, 6, 'shield_blue', 'shield_blue')
    add_cylinder(m, (0, 0, 1.68), (0, 0, 2.08), 1.02, 0.72, 6, 'shield_white', 'shield_white')
    # 背面同样可读（道具会旋转）
    add_cylinder(m, (0, 0, -1.05), (0, 0, -0.72), 3.05, 3.38, 6, 'steel_dark', 'steel_dark')
    add_cylinder(m, (0, 0, -1.38), (0, 0, -1.05), 2.72, 2.72, 6, 'shield_cyan', 'shield_cyan')
    add_cylinder(m, (0, 0, -1.68), (0, 0, -1.38), 1.72, 1.72, 6, 'shield_blue', 'shield_blue')
    add_cylinder(m, (0, 0, -2.08), (0, 0, -1.68), 0.72, 1.02, 6, 'shield_white', 'shield_white')
    # 三个外侧金色/青色稳定节点
    for i in range(3):
        a = math.pi * 2 * i / 3 + math.pi / 6
        x, y = math.cos(a) * 4.15, math.sin(a) * 4.15
        add_sphere(m, (x, y, 0), 0.42, 4, 8, 'cyan_glow')
    return m


# ------------------------------------------------------------------ export

def shade(color_name, n):
    base = PALETTE[color_name]
    lam = max(0.0, dot(n, LIGHT))
    sh = max(0.0, min(1.0, 0.62 + 0.52 * lam))
    if color_name in GLOW_KEYS:
        sh = 0.88 + 0.14 * sh
    return (base[0] * sh, base[1] * sh, base[2] * sh)


def export(m):
    # 归一化到目标最大边长，居中放置（x/z/y 都居中，方便旋转与悬浮）
    mn = [min(p[i] for pts, _, _ in m.tris for p in pts) for i in range(3)]
    mx = [max(p[i] for pts, _, _ in m.tris for p in pts) for i in range(3)]
    mid = [(mn[i] + mx[i]) / 2.0 for i in range(3)]
    size = [mx[i] - mn[i] for i in range(3)]
    scale = m.target_size / max(size)

    def xf(p):
        return ((p[0] - mid[0]) * scale, (p[1] - mid[1]) * scale, (p[2] - mid[2]) * scale)

    def idx(mp, lst, key, val):
        i = mp.get(key)
        if i is None:
            i = len(lst)
            mp[key] = i
            lst.append(val)
        return i

    def hex_color(rgb):
        return ((max(0, min(255, int(round(rgb[0] * 255)))) << 16)
                | (max(0, min(255, int(round(rgb[1] * 255)))) << 8)
                | max(0, min(255, int(round(rgb[2] * 255)))))

    v_map, n_map, c_map = {}, {}, {}
    v_list, n_list, c_list = [], [], []
    faces = []
    for pts, nrms, color in m.tris:
        face = [2 | 8 | 32 | 128]
        for p in pts:
            q = xf(p)
            key = (round(q[0], 4), round(q[1], 4), round(q[2], 4))
            face.append(idx(v_map, v_list, key, key))
        face.append(0)
        for _ in range(3):
            face.append(0)
        for n in nrms:
            key = (round(n[0], 4), round(n[1], 4), round(n[2], 4))
            face.append(idx(n_map, n_list, key, key))
        for n in nrms:
            hx = hex_color(shade(color, n))
            face.append(idx(c_map, c_list, hx, hx))
        faces.extend(face)

    vertices = []
    for p in v_list:
        vertices.extend(p)
    normals = []
    for n in n_list:
        normals.extend(n)
    data = {
        'metadata': {
            'formatVersion': 3.1,
            'sourceFile': 'procedural_' + m.name,
            'generatedBy': 'HexRush tools/build-items.py',
            'vertices': len(v_list), 'faces': len(m.tris), 'normals': len(n_list),
            'colors': len(c_list), 'uvs': 1, 'materials': 1,
            'size': [round(size[0] * scale, 3), round(size[1] * scale, 3), round(size[2] * scale, 3)],
        },
        'scale': 1.0,
        'materials': [{
            'DbgColor': 15658734, 'DbgIndex': 0, 'DbgName': 'hexrush_' + m.name,
            'colorAmbient': [1.0, 1.0, 1.0], 'colorDiffuse': [1.0, 1.0, 1.0],
            'colorSpecular': [0.0, 0.0, 0.0], 'illumination': 1, 'opticalDensity': 1.0,
            'specularCoef': 10.0, 'transparency': 0.0,
        }],
        'vertices': vertices, 'morphTargets': [], 'morphColors': [],
        'normals': normals, 'colors': c_list, 'uvs': [[0.0, 0.0]], 'faces': faces,
    }
    folder = 'box' if m.name == 'item_box' else m.name.replace('item_', '')
    out = os.path.join(OUT_DIR, folder, folder + '.js')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, separators=(',', ':'))
    print('EXPORTED', m.name, 'tris', len(m.tris), 'verts', len(v_list), 'size', data['metadata']['size'], 'bytes', os.path.getsize(out))


def main():
    for builder in (build_box, build_nitro, build_missile, build_mine, build_shield):
        export(builder())


if __name__ == '__main__':
    main()

// 全局配置：API / WS 地址、竞速赛制与 HexGL 渲染参数。
export const CONFIG = {
  // Optional chaining keeps pure input/domain modules importable by Node tests
  // (import.meta.env only exists inside Vite's browser build).
  apiBase: import.meta.env?.VITE_API_BASE || '',
  wsBase: import.meta.env?.VITE_WS_URL || '',

  // 三个赛制都直接运行 HexGL 的 Cityscape 环形赛道与 timeattack 规则；
  // laps 决定圈数，difficulty=1 使用 HexGL 的高难车辆调校（更快但更敏感）。
  modes: {
    sprint: {
      code: 'SPRINT',
      label: '单圈冲刺',
      en: 'ONE-LAP SPRINT',
      desc: '一圈定胜负。新秀调校：1 号原版 AURORA VERTIGO 极光回旋为 32.1 km 初代深空天轨（两座分流岛 + 四段原版 MAGLEAP 飞坡）；3 号 NEON METROPOLIS 霓虹都会（棋盘街区高架）与 5 号 DUNE EMPIRE 流金沙海（六瓣回旋沙丘花环）为完全对称的初版布局；2 号 CINDER CALDERA 赤焰火山与 4 号 VERDANT MAW 幽林秘境为随机生成的非对称赛道（2 号沿用原版飞跃与分流岛模式）。',
      laps: 1,
      difficulty: 0,
      tune: '新秀调校',
      accent: '#39f3d2',
    },
    circuit: {
      code: 'CIRCUIT',
      label: '三圈正赛',
      en: 'THREE-LAP CIRCUIT',
      desc: '三圈计时赛。新秀调校：四段 MAGLEAP 飞坡可选冲坡或走两侧宽车道；1 号原版 AURORA VERTIGO 与沿用原版障碍模式的 2 号 CINDER CALDERA 以两座分流岛为障碍；3 号 NEON METROPOLIS、4 号 VERDANT MAW、5 号 DUNE EMPIRE 以四道能量闸/岩闸封住跳台走廊；漂移攒满后松开可换取 mini-boost。',
      laps: 3,
      difficulty: 0,
      tune: '新秀调校',
      accent: '#40b8ff',
    },
    grandprix: {
      code: 'GRAND PRIX',
      label: '极速大奖赛',
      en: 'GRAND PRIX · PRO TUNE',
      desc: '三圈专业调校：极速更高、漂移转向更敏捷、护盾损伤更低。适合已经把五条赛道的标志玩法、四段飞跃与坡顶线路记熟的车手。',
      laps: 3,
      difficulty: 1,
      tune: '专业调校',
      accent: '#ff8a3d',
    },
  },

  // 内嵌 HexGL 运行时（由 client/public/hexgl 构建到静态目录）。
  engine: {
    page: './hexgl/race.html',
    quality: 2, // 0 低 / 1 中 / 2 高（v5：1.5–2× 超采样 + MSAA + 各向异性，全尺寸纹理，无泛光）/ 3 极高（2× + 泛光/阴影，旧引擎上较重）
  },

  net: {
    heartbeatMs: 5000,
    // 服务端在 45 秒无入站消息时才清理通道；电脑端多等一会再主动重建，
    // 避免手机热点短暂卡顿引起两端同时断开、互相错过重连。
    disconnectMs: 35000,
    reconnectBaseMs: 500,
    reconnectMaxMs: 5000,
    scoreSubmitTimeoutMs: 8000,
    mobileInputTimeoutMs: 600,
  },
};

/**
 * v7.6 桌面运行环境（由 Electron preload 注入只读 window.hexrushDesktop.runtime）。
 * 网页版/Node 测试返回 null；桌面离线模式 mode='offline'；在线模式 mode='online' 且带 wsBase。
 */
export function desktopRuntime() {
  if (typeof window === 'undefined' || !window.hexrushDesktop) return null;
  const rt = window.hexrushDesktop.runtime;
  return rt && typeof rt === 'object' ? rt : null;
}

export function desktopMode() {
  const rt = desktopRuntime();
  return rt && typeof rt.mode === 'string' ? rt.mode : null;
}

// 网页版：生产环境由 Spring Boot 托管在 8443，Netty WSS 网关在 9443；开发时可显式覆盖。
// v8.4 独立桌面版（preload 注入 window.hexrushDesktop.standalone）：单机本地服务在同源端口
// 17861 上直接提供 /ws 玩家通道（只监听 127.0.0.1），手机经内置局域网 WSS 接入同一个配对会话。
// v7.6 桌面在线模式：apiBase 保持相对同源（由主进程代理），wsBase 指向主进程本地中继。
export function deriveEndpoints() {
  const rt = desktopRuntime();
  if (rt && rt.mode === 'online' && rt.wsBase) {
    return { apiBase: '', wsBase: rt.wsBase };
  }
  const proto = location.protocol === 'https:' ? 'https' : 'http';
  const host = location.host;
  const wsProto = proto === 'https' ? 'wss' : 'ws';
  const standalone = typeof window !== 'undefined' && window.hexrushDesktop && window.hexrushDesktop.standalone === true;
  return {
    apiBase: CONFIG.apiBase || `${proto}://${host}`,
    wsBase: CONFIG.wsBase || (standalone ? `${wsProto}://${host}` : `${wsProto}://${location.hostname}:9443`),
  };
}

export function getModeConfig(key) {
  return CONFIG.modes[key] || CONFIG.modes.circuit;
}

// v9.1 五条赛道（与 client/public/hexgl/data/arena-tracks.json / tracks-index.json 同源）。
// 1 号 = v7.6 备份原样导入的原始 AURORA VERTIGO（极光回旋，legacy 管线）；
// 3 号 NEON METROPOLIS（grid 棋盘街区）与 5 号 DUNE EMPIRE（rose 六瓣花环）为与最初版本完全对称的布局；
// 2 号 CINDER CALDERA 与 4 号 VERDANT MAW 为固定种子随机生成的非对称赛道（种子 20261226 仅 magma 沿用
// 原版飞跃与分流岛障碍模式）。所有赛制共享同一赛道选择：?track=aurora|magma|neon|cryo|solar。
export const TRACKS = Object.freeze([
    {
    id: 'aurora', order: 1, name: 'AURORA VERTIGO', nameZh: '极光回旋',
    subtitle: '初代经典 · 极光回旋深空天轨（原版）',
    tagline: 'v7 原始赛道原样还原：32.1 km 旧地形与高程、原始出生点、三处初代检查点、起步区两座琥珀分流岛，以及四段原版 MAGLEAP 磁跃飞坡（极地 / 极光 / 泰坦 / 天顶）与落点靶环；碰撞图、高度图与旧版深空场景未做任何改动。',
    accent: '#37e6ff', accent2: '#7b6cff', accent3: '#53ffc8',
    lapKm: 32.1, lapSec: 95.3, jumps: 4, arrows: 0,
    mechanicId: 'classic_sector', mechanicKind: 'legacy', mechanicZh: '初代回旋', mechanicEn: 'AURORA VERTIGO',
    mechanicDesc: '原始极光回旋原样运行：32.1 km 旧地形、原始出生点、三处检查点、两座分流岛障碍与四段 MAGLEAP 磁跃飞坡（极地/极光/泰坦/天顶），不叠加任何新版道具。',
  },
    {
    id: 'magma', order: 2, name: 'CINDER CALDERA', nameZh: '赤焰火山',
    subtitle: '火山熔岩 · 随机生成玄武岩环道（原版飞跃/分流岛模式）',
    tagline: '由随机种子生成的火山口环道：非对称弯序穿过 90–612 的熔岩阶地（最大坡度 16%），没有任何规则的放射或镜像图形。本条沿用原始极光回旋的飞跃与障碍模式——四段 MAGLEAP 飞坡按原版的站位比例、弧高（160 / 140 / 125 / 100）与落点跨度排布，起步区左、右各设一座琥珀分流岛（原版胶囊剖面），不再立能量闸；六条熔岩喷流加速带保持不变（四段飞坡前各一条 + 两条长直道）。',
    accent: '#ff5a1f', accent2: '#ffb03a', accent3: '#ff2e1a',
    lapKm: 21.5, lapSec: 87.7, jumps: 4, arrows: 34,
    mechanicId: 'thermal_vents', mechanicKind: 'boostPads', mechanicZh: '熔岩喷流', mechanicEn: 'THERMAL VENTS',
    mechanicDesc: '六条熔岩喷流加速带：踩中即获得短暂超频推进（+0.9 档、1.2 秒），每条喷流冷却 2 秒；四段飞跃前各有一条，另两条藏在长直道内侧线。',
  },
    {
    id: 'neon', order: 3, name: 'NEON METROPOLIS', nameZh: '霓虹都会',
    subtitle: '赛博雨夜 · 棋盘街区霓虹高架',
    tagline: '雨夜赛博都会的八条双向大道被四处街块凸角切成交替直角减速弯，高架在 90–488 的楼宇间六次起落（落差 398、最大坡度 16%）。八趟往返的棋盘网格完全对称，还原最初版本的霓虹高架布局；三座霓虹检查点门即脉冲门：每次干净穿过检查点都会触发 1.3 秒脉冲超频，把直线速度带进下一个街口；四道激光闸可飞跃亦可绕行。',
    accent: '#ff2e88', accent2: '#18e0ff', accent3: '#ffe14d',
    lapKm: 27.7, lapSec: 109.8, jumps: 4, arrows: 39,
    mechanicId: 'checkpoint_pulse', mechanicKind: 'pulseGates', mechanicZh: '检查点脉冲', mechanicEn: 'PULSE GATES',
    mechanicDesc: '三座检查点门同时是脉冲门：向前穿过任一检查点即获得 +0.85 档、1.3 秒脉冲超频；同一扇门每圈只触发一次。',
  },
    {
    id: 'cryo', order: 4, name: 'VERDANT MAW', nameZh: '幽林秘境',
    subtitle: '萤光森林 · 随机生成林间环道',
    tagline: '由随机种子生成的林间环道：非对称弯序在古树巨根之间盘绕（90–385、落差约 295、最大坡度 16%），没有固定花环或对称瓣形。这里是漂移者的主场：漂移充能速度提升 70%、起漂门槛降低，松手 mini-boost 来得更快；四段 MAGLEAP 飞坡与四道藤蔓能量闸仍可飞越亦可走两侧宽车道。',
    accent: '#58e07a', accent2: '#f2c14e', accent3: '#9bff6a',
    lapKm: 21.0, lapSec: 94.4, jumps: 4, arrows: 34,
    mechanicId: 'drift_overcharge', mechanicKind: 'driftOvercharge', mechanicZh: '藤脉回流', mechanicEn: 'DRIFT OVERCHARGE',
    mechanicDesc: '森林赛道的漂移充能速率由 0.020 提升到 0.034（×1.7），起漂门槛由 0.30 降到 0.24：更短的漂移即可换来 mini-boost，但基础极速与其他赛道一致。',
  },
    {
    id: 'solar', order: 5, name: 'DUNE EMPIRE', nameZh: '流金沙海',
    subtitle: '烈日沙海 · 六瓣回旋沙丘花环',
    tagline: '六瓣回旋沙丘花环在烈日下舒展：每瓣外缘扫上沙丘脊线，瓣间深谷回落到 90 沙谷，风蚀旋剪把六条花瓣扭成螺旋沙纹（落差约 365、最大坡度 16%），完全对称还原最初版本的花环布局，是全场平均速度最高的赛道。六个流沙陷坑埋在每瓣急弯外侧的宽线上——贴内线走可完全避开，贪宽线则会被每秒 1.6 档地拖慢；四道岩闸可飞跃亦可绕行。',
    accent: '#ffb347', accent2: '#2ec4b6', accent3: '#ffe08a',
    lapKm: 22.0, lapSec: 85.3, jumps: 4, arrows: 31,
    mechanicId: 'sand_pits', mechanicKind: 'hazards', mechanicZh: '流沙陷坑', mechanicEn: 'SAND PITS',
    mechanicDesc: '六个流沙陷坑（80×20 世界单位）位于急弯外侧的宽线上：驶入后每帧被拖慢 1.6 档/秒（最低保留 0.35 档），贴内线过弯可完全避开。',
  },
]);
export const DEFAULT_TRACK_ID = 'aurora';

export function resolveTrackId(raw) {
  const id = String(raw || '').trim().toLowerCase();
  return TRACKS.some((t) => t.id === id) ? id : DEFAULT_TRACK_ID;
}

export function getTrackMeta(id) {
  const key = resolveTrackId(id);
  return TRACKS.find((t) => t.id === key) || TRACKS[0];
}

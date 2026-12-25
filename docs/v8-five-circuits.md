# v8 FIVE CIRCUITS · 五条 3D 赛道包（v9.1：1 号原版 + 3/5 号对称还原 + 2/4 号随机）

> 赛道数据 schema 仍为 `version: 8`。所有赛道由 `tools/build-tracks.py` 离线生成（1 号赛道由 `tools/build_legacy_aurora.py` 从 v7.6 备份导入），运行时不改物理图；游戏入口 `race.html?track=<id>` 选择赛道包。
> 历史：v8.1 螺旋造型与场外景观 → v8.2 立体高架 → v8.3 更深起伏 + 可选飞跃 → v8.4 独立桌面版手机手柄 → v8.5 地图重做 → v9.0 1 号原版回归 + 2–5 号随机 → **v9.1 3 号 / 5 号还原为最初版本完全对称布局，2 号 / 4 号保持随机（本文档第 0 节，当前版本）**。`## 0A` 为 v9.0 历史规格（其中 neon/solar 的随机拓扑、随机种子与“两条随机赛道沿用原版模式”已被 v9.1 取代）；第 1 节起为 v8.5 历史记录。

## 0. v9.1 最新规格（当前版本）

### 0.1 需求对照

| 要求 | 实现 |
|---|---|
| ① 保持其余赛道不变，3 号与 5 号还原为与最初版本完全对称的赛道布局 | `neon` 回到 `shape: "grid"` 的最初版本棋盘街区八通道网格：`shapeParams {half:1480, dz:300, passes:8, bumps:[[1,340,220,130],[3,-200,220,130],[4,-520,220,130],[6,300,220,130]]}`，`generation {kind:"grid", seed:null, symmetric:true}`；`solar` 回到 `shape: "rose"` 的最初版本六瓣回旋沙丘花环：`shapeParams {R0:1500, d:0.52, k:6, phase:0.2, swirl:0.35}`，`generation {kind:"rose", seed:null, symmetric:true}`。两条赛道重新烘焙物理图/高程/高架、飞跃与障碍、箭头与小地图，并恢复原版文案/副标题。`aurora`（legacy 原版）、`magma`（random seed 13）、`cryo`（random seed 78）数据与 v9.0 完全一致。 |
| ② 随机赛道仅 2 号 / 4 号；原版飞跃/障碍模式仅 2 号沿用 | `TRACKS` 中 `shape=="random"` 只剩 `magma`、`cryo`；`legacy_pattern_ids()` 在 `["magma","cryo","neon","solar"]` 中按 `LEGACY_PATTERN_SEED=20261226` 抽样 2 条后再与随机赛道集合求交，结果仅 `magma` 生效（`magma.jumpPattern="legacy"` / `obstaclePattern="legacy_dividers"`，2 座胶囊分流岛）。`neon`、`solar` 回到 v8 规范的 `v8_bulwark`（各 4 道能量闸 + 17 宽跳台）且 `dividers=0`；`cryo` 保持 `v8_bulwark`。 |
| ③ 赛道 × 赛制独立排行榜 | 后端 `race_record.track` + `/api/leaderboard|best|me/records?track=&mode=`、`/api/scores` 与 WS `score` 的 `track` 字段；前端大厅先在地图按钮（`#boardTabs` 五张地图）中选择赛道，再显示该赛道「单圈冲刺 / 三圈正赛 / 极速大奖赛」三张榜（每人个人最佳、总用时升序、阈值行、完赛人数、当前玩家高亮）。 |
| ④ 星星迁到赛道层级，5 赛道 × 9 = 45★ | 每赛道 3 模式 × 3 档（1★/2★/3★），`Progress.tracks[]` 给出每赛道 3 模式进度与阈值；总产出固定 45★（忽略 `TRACK_COUNT`）。 |
| ⑤ 飞艇定价按 45★ 重算并逐艘递增 | `feisar 0★ / overtone 4★ / xstarfighter 8★ / fighter 13★ / ship03 19★`（合计 44★，留 1★ 余量）。离线桌面版与在线/网页版统一按星兑换（离线档案 `purchases` 持久化，新账号仅 Feisar）。 |
| ⑥ 桌面版正常运行 | `client npm run build` → `node tools/sync-static.mjs` → `node desktop/scripts/sync-game.mjs` → `cd desktop && npm run package`；实测 `cd client && npm test` 78/78、`cd desktop && npm test` 31/31、`cd backend && mvn -B test` 59/59、`tools/e2e_v85_tracks.py` `BAD: []`、`.workbuddy/tools/e2e_desktop_v91.py` `BAD: []`。 |

### 0.2 当前五条赛道数据（重新生成后）

| id | 名称 | 形状来源 | 长度 | 单圈估算 | 路半宽 | 最小半径 | 最小自间距 | 高程（落差） | 飞跃/障碍 | 箭头 | 机制 |
|---|---|---|---:|---:|---:|---:|---:|---|---|---:|---|
| aurora | AURORA VERTIGO 极光回旋 | v7 原版导入（legacy） | 32 106.8 | 95.3 s | 62.63 | 221.1 | 267.9 | 52.8–862.2（809.4，0.475） | 4 段原版飞坡 / 2 座分流岛 | 0 | `classic_sector`（legacy） |
| magma | CINDER CALDERA 赤焰火山 | random seed 13 | 21 466.4 | 87.7 s | 46.88 | 125.0 | 616.2 | 90–612.5（522.5，0.16） | **原版模式** 4 飞坡 + 2 分流岛 | 34 | `thermal_vents`（6 加速带） |
| neon | NEON METROPOLIS 霓虹都会 | **grid 对称网格（v8.5 原版布局）** | 27 679.5 | 109.8 s | 43.95 | 125.4 | 178.4 | 90–488.1（398.1，0.16） | v8 模式 4 飞坡 + 4 能量闸 | 39 | `checkpoint_pulse`（3 脉冲门） |
| cryo | VERDANT MAW 幽林秘境 | random seed 78 | 20 986.0 | 94.4 s | 43.95 | 124.3 | 584.9 | 90–385.2（295.2，0.16） | v8 模式 4 飞坡 + 4 能量闸 | 34 | `drift_overcharge`（0.034 / 0.24） |
| solar | DUNE EMPIRE 流金沙海 | **rose 六瓣花环（v8.5 原版布局）** | 22 049.5 | 85.3 s | 46.88 | 124.0 | 618.1 | 90–454.5（364.5，0.16） | v8 模式 4 飞坡 + 4 能量闸 | 31 | `sand_pits`（6 坑，1.6 / 0.35） |

- `neon` 对称性：棋盘八通道（4 纵 × 4 横，8 趟往返）关于中心旋转 180° 与镜像均对称；`solar` 六瓣花环（`k=6`）六重旋转对称，`swirl=0.35` 的旋剪只破坏镜像不破坏旋转。`client/tests/track-packs.test.mjs` 对二者断言 `generation.symmetric === true`、精确 `shapeParams`、`arrows/jumps/barriers/pulseGates/hazards` 数量、跳台弧高与弦长（neon `110/118/112/110`，solar `116/112/122/114`）、提示文案与几何/高程/物理地图。
- 随机赛道（magma / cryo）仍满足两两及与对称赛道之间平均最近距离 > 200、同走廊占比 < 25%；`aurora` 仍走 legacy 管线（`arenaState.trackPack === null`，不建 v8 机制）。
- 小地图与文案：`arena-tracks.json` 由生成器同步导出，`v81-minimap-consistency.test.mjs` 保证 pack ↔ arena 逐字段一致；`client/src/config.js` 中 neon / solar 的副标题、简介、里程/单圈/箭头数已改回对称原版描述。
- 重新生成：`C:/Users/12895/.workbuddy/binaries/python/envs/default/Scripts/python.exe tools/build-tracks.py`（aurora = legacy 导入；magma = random 13（原版模式）；neon = grid；cryo = random 78；solar = rose）。

## 0A. v9.0 规格（历史，其中 neon/solar 已被 v9.1 还原）

### 0.1 需求对照

| 要求 | 实现 |
|---|---|
| ① 1 号赛道替换为此前确认的原始赛道（v7.5 `AURORA VERTIGO`），保留全部布局/地形/飞跃/障碍 | `aurora` 走 `legacy.runtime = "legacy-v7-pipeline"`：`hexrush-trackpack.js` 对 legacy 提前 return，不发布 `HEXRUSH_PHYSICS_URLS`，不覆写 `HEXRUSH_CIRCUIT_V7 / HEXRUSH_JUMPS`；`hexrush-arena.js activePack()` 返回 `null`（不建 v8 世界/机制）；`Cityscape.applyTrackPack()` 返回 `null`。运行时加载原 `collision-aurora.png`、`height-wide.png`（与 `design/legacy-v7/` 快照逐字节相同，0 像素重绘）、原 `aurora-v7.js` / `aurora-vertigo.js` / `aurora-jumps.js`，原版路线（268 段）、出生点、三处检查点、四段运行期 MAGLEAP 飞坡、两座分流岛（`divider-1` 左 / `divider-2` 右，内 24 / 半径 11 / 顶高 3.4 / 外 62）与深空场景完全照旧。`pack` 仅作镜像数据（`arrows/boosts/hazards/pulseGates/barriers = []`、`physics = null`）。 |
| ② 2–5 号改为随机赛道，去掉对称图形，玩法规则不变 | `random_dense(seed)`：θ 均匀 2400 点，半径 `r = clip(R0·(1 + Σ a_k cos(kθ+φ_k)) , 700, 2450)`（`R0=1750`，`ncomp=8`，`k∈3..14`，`amp=0.8`，`decay=0.35`，发车段 `calm=0.62` 衰减包络），再走 `resample → curvature_relief → align_launch('straightest') → resample`。种子 13/53/78/104 → magma/neon/cryo/solar；`generation.symmetric=false`。四条机制保持原参数：`thermal_vents`（6 加速带，0.9 / 70 帧 / 2 冷却）、`checkpoint_pulse`（3 脉冲门，0.85 / 80 帧）、`drift_overcharge`（0.034 / 0.24）、`sand_pits`（6 坑，拖速 1.6 / 下限 0.35）。 |
| ③ 随机挑 2 条，其飞跃与障碍模式与原始赛道一致 | `LEGACY_PATTERN_SEED = 20261226`，`random.Random(seed).sample(sorted(ids), 2)` → **magma、neon**。两条赛道 `jumpPattern = "legacy"`、`obstaclePattern = "legacy_dividers"`：4 段飞跃使用原版 lip 站位（0.075201 / 0.286716 / 0.45068 / 0.788839）、弧高（160 / 140 / 125 / 100）、跳台长 64 / 半宽 15 / 抬升 12，弦长按圈长等比缩放（magma 744/572/634/740，neon 731/562/623/726；110–138 帧）；障碍为两座原版胶囊分流岛（`inner=24, radius=11, topHeight=3.4, apron=7, outer=round(halfWidth−1,2), anchorOuter=outer+2`，沿赛道距发车格 357.65 / 576.75，左 −1 / 右 +1），烘焙进 collision 图（160 实心）并由 `hexrush-roadworks.js` 渲染（`buildV7Data().barriers = p.dividers`，`buildJumpData().ramp.halfWidth = 15`）。`cryo`、`solar` 保留 4 座 v8 能量闸（半跨 19.6、侧道 24.3/27.3）与 17 宽跳台。 |
| ④ 桌面版正常运行 | `client npm run build` → `node tools/sync-static.mjs` → `node desktop/scripts/sync-game.mjs` → `cd desktop && npm run package`；`desktop/out/HexRush-win32-x64/HexRush.exe` 已重打；`cd desktop && npm test` 26/26、`cd client && npm test` 74/74、`tools/e2e_v85_tracks.py` `BAD: []`。 |

### 0.2 当前五条赛道数据（`design/exports/track-*.json` / `tracks-index.json` / `arena-tracks.json`）

| id | 名称 | 形状来源 | 长度 | 单圈估算 | 路半宽 | 最小半径 | 最小自间距 | 高程（落差） | 飞跃/障碍 | 箭头 | 机制 |
|---|---|---|---:|---:|---:|---:|---:|---|---|---:|---|
| aurora | AURORA VERTIGO 极光回旋 | v7 原版导入（legacy） | 32 106.8 | 95.3 s | 62.63 | 221.1 | 267.9 | 52.8–862.2（809.4，maxGrade 0.475） | 4 段原版飞坡 / 2 座分流岛 | 0 | `classic_sector`（legacy，无新版道具） |
| magma | CINDER CALDERA 赤焰火山 | random seed 13 | 21 466.4 | 87.7 s | 46.88 | 125.0 | 616.2 | 90–612.5（522.5，0.16） | **原版模式** 4 飞坡 + 2 分流岛 | 34 | `thermal_vents`（6 加速带） |
| neon | NEON METROPOLIS 霓虹都会 | random seed 53 | 21 078.0 | 86.4 s | 43.95 | 122.5 | 616.5 | 90–393.1（303.1，0.16） | **原版模式** 4 飞坡 + 2 分流岛 | 37 | `checkpoint_pulse`（3 脉冲门） |
| cryo | VERDANT MAW 幽林秘境 | random seed 78 | 20 986.0 | 94.4 s | 43.95 | 124.3 | 584.9 | 90–385.2（295.2，0.16） | v8 模式 4 飞坡 + 4 能量闸 | 34 | `drift_overcharge`（0.034 / 0.24） |
| solar | DUNE EMPIRE 流金沙海 | random seed 104 | 20 899.2 | 90.4 s | 46.88 | 124.1 | 327.2 | 90–435.5（345.5，0.16） | v8 模式 4 飞坡 + 4 能量闸 | 35 | `sand_pits`（6 坑，1.6 / 0.35） |

- 随机性/非对称校验（`client/tests/track-packs.test.mjs`）：随机赛道两两之间、以及与 aurora 之间平均最近距离 ≥ 305、60 单位同走廊占比 ≤ 13.6%；旋转对称最小平均偏移 ≥ 222、镜像 ≥ 190（真实对称图形约为 0–40）；径向变异系数 0.26–0.30。所有赛道路线在 ±2470 世界单位内。
- 运行期差异：`cryo` 的漂移充能参数由 `mechanics.physics` 在建立世界时立即写入 `shipControls`；`magma`/`neon` 不生成 `barriers`，仅生成 `hexrush-roadworks` 分流岛（2 个 `v7-roadworks:divider-*` 组）；legacy `aurora` 的 `arenaState.trackPack` 为 `null`，不跑任何 v8 机制。
- 小地图：`arena-tracks.json` 由生成器同时导出，`v81-minimap-consistency.test.mjs` 保证 pack ↔ arena 逐字段相等；原版模式 lip 允许超出路缘（原版弦向摆放），仅做投影入画布校验。
- 重新生成：`C:/Users/12895/.workbuddy/binaries/python/envs/default/Scripts/python.exe tools/build-tracks.py`（内部先调 `build_legacy_aurora` 导入 1 号，再随机生成 2–5 号并烘焙/导出）。

## 1. v8.5 需求对照（历史）

| 用户要求 | 实现 |
|---|---|
| ① 用旧版本备份里的**初始地图**替换第一张地图，数据完整 | `aurora` 从备份分支 `backup/v7.6-pre-rebase`（commit `8e8ecc9472056b21f26d398170f9101494663ea5`）快照 `design/legacy-v7/` 原样导入：原始 `height-wide.png` 地形（52.8–862.2，最大坡度 47.5%）、268 个路线采样、原始出生点、三处初代检查点、两处分流岛全部保留；`legacy` 字段记录 ref/commit/快照 SHA-256 与未改动像素统计（1579 / 4194304）。 |
| ② 后四张地图**美术风格多样化**（不只换配色） | 四套新 `theme`：火山熔岩（basalt 路面 + 火山灰夜空 + 火口熔岩湖/喷发柱/玄武岩柱）、赛博雨夜（LED 面板路面 + 霓虹光环月/双层天际线/斜雨 + 全息广告）、萤光森林（苔石路面 + 金色薄暮/三层树冠/光柱 + 古树/发光蘑菇）、烈日沙海（风蚀沙纹路面 + 正午烈日/沙丘/石拱 + 台地/方尖碑/尘卷）。天空、地面、路面、景观四层各自独立实现。 |
| ③ 借鉴开源与设计案例，为后四张地图做**差异化玩法** | 四条赛道各有独立拓扑 + 一条标志机制：熔岩喷流（加速带）、检查点脉冲（过门加速）、藤脉回流（漂移充能加快）、流沙陷坑（弯外减速）。机制由 `hexrush-trackpack.js` 的 `buildMechanics/updateMechanics` 在引擎内真实生效。 |
| ④ 每张小地图与对应地图**完全匹配** | 小地图统一从 `arena-tracks.json` 按 `trackId` 取数；单机 HUD 传 `trackId`、联机按 `id` 建索引；`map.js` 绘制分流岛/加速带/流沙坑/脉冲门/跳台楔形与落点；新增 `client/tests/v81-minimap-consistency.test.mjs` 逐项比对赛道包与地图数据、校验所有要素落在路面内并可投影进画布。 |

## 2. 五条赛道（`design/exports/track-*.json`）

| id | 名称 | 拓扑 | 长度 | 单圈估算 | 最小半径 | 最小自间距 | 跳台/路障/箭头 | 高程（落差） | 标志机制 |
|---|---|---|---:|---:|---:|---:|---|---|---|
| aurora | AURORA SECTOR 极光星区 | v7.6 备份原版环道（legacy） | 32 106.8 | 95.3 s | 221.1 | 267.9 | 4 / 4 / 36 | 52.8–862.2（809.4，maxGrade 47.5%） | `classic_sector` 初代星区（无机制，保留原版分流岛） |
| magma | CINDER CALDERA 赤焰火山 | 八脊放射火山口齿轮（cog 8 齿） | 24 169.5 | 109.4 s | 124.7 | 300.0 | 4 / 4 / 34 | 90–678（588） | `thermal_vents` 熔岩喷流：6 条加速带，0.9 强度超推进，2 s 冷却 |
| neon | NEON METROPOLIS 霓虹都会 | 棋盘街区八通道（grid） | 27 679.5 | 109.8 s | 125.4 | 178.4 | 4 / 4 / 39 | 90–488（398） | `checkpoint_pulse` 检查点脉冲：3 座检查点门正向穿越即 0.85 超推进 |
| cryo | VERDANT MAW 幽林秘境 | 十一弯藤蔓花环（wreath） | 22 517.0 | 99.9 s | 124.4 | 664.3 | 4 / 4 / 35 | 90–407（317） | `drift_overcharge` 藤脉回流：漂移充能 0.02→0.034、最低释放 0.30→0.24 |
| solar | DUNE EMPIRE 流金沙海 | 六瓣回旋沙丘花环（rose） | 22 049.5 | 85.3 s | 124.0 | 618.1 | 4 / 4 / 31 | 90–455（365） | `sand_pits` 流沙陷坑：6 处弯外陷坑，drag 1.6、最低保留速度 0.35 |

- 路半宽：aurora 62.63、magma 46.88、neon 43.95、cryo 43.95、solar 46.88。
- 两两路线差异（`mean nearest` / 同走廊占比）：aurora–magma 336.0 / 11.1%，aurora–neon 537.3 / 11.1%，aurora–cryo 353.1 / 11.1%，aurora–solar 325.3 / 17.8%，magma–neon 415.5 / 6.7%，magma–cryo 210.3 / 24.4%，magma–solar 239.8 / 8.9%，neon–cryo 578.0 / 3.2%，neon–solar 222.9 / 16.9%，cryo–solar 274.0 / 17.5%（脚本断言 `mean > 200`、同走廊 `< 30%`）。
- **id 说明**：`cryo` 是历史 id（曾为霜晶主题），v8.5 起主题改为萤光森林，id 保持不变以兼容后端白名单 `TRACK_IDS`、本地存储与已有房间。

### 设计思路来源（网络开源参考）

后四张地图的拓扑与机制参考了公开的赛道生成/设计项目与通用关卡设计范式（仅借鉴思路，未复制代码或素材）：

- 参数化赛道生成与曲率/自间距校验：<https://github.com/LasseHenrich/racetrack-generation>
- 赛道数据与 JSON 描述驱动渲染：<https://github.com/GameDev-Toolkit/track-json-builder>
- 低多边形赛道几何与路面/护栏构建：<https://github.com/ranton256/LowPolyCartJS>
- 赛道布局与弯道节奏案例：<https://github.com/pawngames/RaceTrack>

落到玩法层的四条原则：风险-回报分支（冲坡 vs 绕行）、压缩-释放节奏（连续弯后给加速带/脉冲门）、弯外惩罚（流沙坑逼出内线）、按赛道调参的漂移手感（藤脉回流）。

## 3. 美术分层（`hexrush-trackpack.js`）

| 赛道 | 路面纹样 `pattern` | 天空 `backdrop` | 地面贴图 | 场外景观 |
|---|---|---|---|---|
| aurora | `hex` | `cosmos`（层叠极光帘 + 带环冰巨星 + 星云） | 极光网格 | 极光冰晶地标 + 摩天楼群 |
| magma | `basalt`（熔岩裂隙发光 + 焦壳板块 + 余烬） | `volcano`（灰烬夜空 + 喷发火山锥 + 熔岩流 + 余烬雨） | 熔岩脉 + 发光坑 | 中央火口熔岩湖 + 喷发柱 + 烟球 + 玄武岩柱 + 熔岩河 |
| neon | `cyber`（LED 面板网格 + 扫描线 + 湿路面反光） | `cyber`（霓虹光环月 + 前后双层天际线 + 竖招牌 + 斜雨） | 俯视街区网格与亮窗 | 全息广告牌 + 悬浮霓虹环 + 摩天楼群 |
| cryo | `moss`（古石板 + 苔藓 + 发光根脉 + 孢子） | `forest`（金色薄暮 + 三层树冠 + 光柱 + 萤火虫） | 落叶 + 发光环 | 古树（板根/叶球冠/发光垂藤）+ 发光蘑菇 + 树根光环 |
| solar | `sand`（风蚀沙纹 + 吹沙 + 砾石） | `desert`（正午烈日 + 四层沙丘 + 石拱/方尖碑/金字塔剪影） | 平行沙脊波纹 + 绿洲水洼 | 三层台地 mesa + 方尖碑/残柱列 + 光环拱门 + 尘卷 |

机制视觉：加速带 `boostTexture`（双前行 V 形箭头滚动）、流沙坑 `hazardTexture`（漩涡旋转）、脉冲门 `TorusGeometry(halfWidth+4.2)` 主环 + 外圈 halo。

## 4. 物理图约定

- 尺寸 2048×2048，世界 6000，`RATIO = 2048/6000`。
- `collision.png`：`R=255` 可行驶、`R=160` 实体路障/非致命墙、`R=0` 虚空。
- `height.png`：24-bit 小端高度 `v = r + g*255 + b*65025`；`v/10 - 1` 为甲板高度，`v >= 16777` 无效；船体物理高度 `v/10 + 4`。
- 生成赛道：路面与路肩像素写入高程剖面的绝对甲板高度（90 起），跳台在剖面之上叠加 `rise=12`；虚空像素为无效值。aurora 使用备份原图 `height-wide.png`，仅在跳台处加 3 单位起跳平台（`crest = max(1.0, length - 3.0)`）以保证唇缘像素落在楔形内。
- 跳台：`surface = footDeck + (lipDeck - footDeck) * u + rise * u + 0.18`；路障覆盖 `|u| <= thickness + 0.3` 且 `|v| <= halfSpan + 0.15`，两侧留绕行车道（`barriers[].optional = true`）。
- 每条赛道输出：`client/public/hexgl/textures/tracks/<id>/{collision,height}.png`，清单记录 SHA-256 与像素统计。

## 5. 运行时接线

| 文件 | 作用 |
|---|---|
| `data/track-packs.js` | `window.HEXRUSH_TRACK_PACKS`：五条赛道完整数据（route、routeY、门、跳台、路障、箭头、主题、物理图 URL、机制要素 `boosts/hazards/pulseGates/physics`）。 |
| `data/arena-tracks.json` | 小地图/大厅数据源：`{version, default, order, tracks:{<id>:{id, trackId, route, start, finish, checkpoints, barriers, dividers, jumps, jumpRamps, arrows, boosts, hazards, pulseGates, physics, mechanics, road, sky, accents, accent, halfWidth, elevation, grid …}}}`。 |
| `hexrush-trackpack.js` | 读取 `?track=`；映射旧全局 `HEXRUSH_CIRCUIT*`；构建天空/地面/路面/桥墩/箭头/能量闸/场外景观；`buildMechanics` 生成加速带、流沙坑、脉冲门，`updateMechanics` 逐帧判定并调用 `shipControls.applyOverBoost` / 改写 `speed` / 覆写漂移参数；`ensureFrame()` 为缺局部坐标系的旧包从路线推导切线。 |
| `hexrush-arena.js` | `updateArena` 中先 `updateMechanics` 再 `updateWorld`。 |
| `Cityscape.js` / `hexrush-jumps.js` | `applyTrackPack()` 覆盖出生点/赛道名/检查点；`packPhysics()` 加载 pack 的 PNG；`prebaked` 跳台分支直接适配 `jumpSystem`。 |
| `arena/js/map.js` | 小地图：`_palette()` 用赛道 `accent/accents/road/sky` 着色；`_drawFeatures()` 绘制分流岛、加速带、流沙坑、脉冲门、方向箭头、跳台楔形（foot→lip）+ 落点虚线、能量闸。 |
| `arena/js/app.js` | 联机端：`_loadTracks()` 按 `order` 取赛道并用 `id`（缺省回退 `trackId`）建索引；`_selectTrack()` 重建小地图/蓝图；赛道卡片与候场标签显示机制名；首页图例按所选赛道显隐分流岛/加速带/流沙坑/脉冲门。 |
| `client/src/ui/ui.js` | 单机端：`loadTrackData(trackId)` 从 `arena-tracks.json` 按 id 取图（缺失才回退 v7 单图）；`showHUD(mode, ship, trackId)` 用该赛道建 `TrackMap`，并在 HUD 显示赛道名与机制名。 |
| `client/src/main.js` | 发车时 `showHUD(this.mode, getShip(this.shipId), this.trackId)`。 |
| `ArenaService` / `ArenaController` | 房间冻结 `trackId`（白名单五选一），房间视图与 `race_started` 广播 `trackId`。 |

## 6. 测试

- `client/tests/track-packs.test.mjs`：五条数据完整性/圈速/箭头/主题与机制差异；PNG 解码校验出生点、检查点、落点、路障、跳台抬升与清单 SHA-256；legacy 赛道使用放宽阈值。
- `client/tests/v81-minimap-consistency.test.mjs`（v8.5 新增）：
  1. `arena-tracks.json` 每条赛道与赛道包逐项一致（route/起终点/检查点/路障/分流岛/跳台/箭头/机制要素/物理/高程）；
  2. 每张小地图的要素都落在本赛道路面内（偏离中心线 ≤ 路半宽）且能投影进画布；
  3. 脉冲门带归一化且正交的局部坐标系，与行进方向同向并绑定真实检查点；
  4. `map.js` 覆盖全部要素类型，并用桩 canvas 对五条赛道实际渲染（含 hero 蓝图）无异常；
  5. 单机 HUD / 联机大厅按 `trackId` 取图、机制标签与图例接线；
  6. `config.js TRACKS` ↔ `tracks-index.json` ↔ `arena-tracks.json` 元数据一致；
  7. 运行时只用随包 three.js（r50）真实导出的构造器与 `Texture` 字段（r50 没有 `CircleGeometry` / `ConeGeometry`，贴图也没有 `center` / `rotation`）；
  8. 贴地要素四边形按像素尺寸正确投影（不得二次缩放）。
- 实机验收脚本（需要 Chrome + Playwright，用带 playwright 的解释器运行）：
  - `python tools/e2e_v85_tracks.py`：逐条赛道启动 `race.html`，校验引擎 ready、机制对象数量与局部坐标系、物理图加载、出生点落在有效甲板像素、赛道物理覆盖已生效。输出 `BAD: []` 即通过。
  - `python tools/e2e_hud_minimap.py <trackId>`：登录 → 大厅选赛道 → 发车，把 HUD 小地图与五条赛道的参考渲染逐一比对，最接近者必须是所选赛道（同时校验 HUD 赛道名与机制名）。
- 运行：`cd client && npm test`（72 项全绿）；`cd backend && mvn test`。

## 7. 使用

- 单人：`/game/index.html` 大厅点击赛道卡片，或直接访问 `/game/hexgl/race.html?track=magma`。
- 联机：房主在首页选择赛道后创建房间；其他电脑加入后自动加载同一赛道包。
- 重新生成全部赛道（Windows，需要带 numpy/scipy/Pillow 的解释器）：
  `C:/Users/12895/.workbuddy/binaries/python/envs/default/Scripts/python.exe tools/build-tracks.py`
  生成后执行 `cd client && npm run build`、`node tools/sync-static.mjs`、`node desktop/scripts/sync-game.mjs`。

---

## 附录：历史演进（v8.1 – v8.3）

### v8.1 螺旋造型与场外景观
- 赛道螺旋化：`spiral_double_dense` 双螺旋与 `swirl_dense(k)` 旋涡角剪切；跳台楔形增加 2.5 世界单位边缘余量。
- 场外景观：约 58 座发光窗格摩天楼 + 32 个浮空光球（避让行车走廊 ≥ halfWidth+140），各主题地标（冰晶尖塔/极光光带、熔岩火山锥、霓虹全息广告、霜晶水晶簇、轨道环与采集塔）。

### v8.2 立体高架与高程剖面
- `elevation.terms`：`amp * tanh(sharp * sin(2πk·s + phase)) / tanh(sharp)` 周期项之和，闭合圈首尾高度自动相等；`road_elevation_field()` 用 `cKDTree` 把中心线高程写入 `height.png`。
- 运行时：`routeY` 驱动路面/路肩/裙边起伏；`buildPiers()` 每 8 个站点建桥墩；`terrainHeight()` 在走廊内开挖峡谷。

### v8.3 更深起伏与可选飞跃
- `GRADE_MAX` 9.5% → 16%，`ELEV_SPAN_MAX` 760 → 920，`ELEV_MIN_RANGE` 220 → 280。
- 能量闸只覆盖跳台走廊（`BULWARK_HALF = 19.6`），两侧各留 `bypass = halfWidth - halfSpan` 完整车道，不飞跃也能通过。
- 清晰度：`quality >= 2` 时 `renderPixelRatio = max(2.0, min(2.5, dpr))`；船体逐像素光照；路面/路肩纹理 2× 栅格化、各向异性 16。

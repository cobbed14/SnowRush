# HexRush 极速光轨 · v10.0.1 玩法 + 桌面版 0.4.0「一个安装包、一个入口、局域网直接联机」

## ⬇️ 立即下载（Windows x64）

<a href="https://github.com/cobbed14/SnowRush/releases/download/v0.4.0-desktop-lan/HexRush-Setup-0.4.0-win32-x64.exe">
  <img src="https://img.shields.io/badge/Download-HexRush_v0.4.0_Windows_x64-54e8ff?style=for-the-badge&logo=windows&logoColor=white" alt="下载 HexRush 桌面版 v0.4.0 安装包" />
</a>

**一键安装包（推荐）**：[HexRush-Setup-0.4.0-win32-x64.exe](https://github.com/cobbed14/SnowRush/releases/download/v0.4.0-desktop-lan/HexRush-Setup-0.4.0-win32-x64.exe) · 233 MB · 内置 Java 运行时与联机后端，玩家无需安装其它软件。[查看 Release 说明](https://github.com/cobbed14/SnowRush/releases/tag/v0.4.0-desktop-lan) · [校验值 SHA-256](https://github.com/cobbed14/SnowRush/releases/download/v0.4.0-desktop-lan/HexRush-Setup-0.4.0-win32-x64.exe.sha256)：`fd6f7f84d72ec22235c256eb7fc5b4a788f7e4df60ec637dc5c330d8f8c6bf60`

> Windows 10/11 x64 · 首次安装需允许一次管理员授权（用于写入防火墙联机规则）。安装包暂未代码签名，若 SmartScreen 提示未知发布者，请点「更多信息 → 仍要运行」。安装后把同一个安装包发给朋友；同一 Wi-Fi / 路由器下，一人点「创建局域网房间」，其他人打开 HexRush 即可在主菜单自动发现并加入。

基于开源 [HexGL](https://github.com/BKcore/HexGL) 的局域网多人竞技竞速游戏。v7.1 保留单机竞速、账号与排行榜，同时把联机模式升级为 **电脑显示并驾驶、手机只做本机玩家的陀螺仪手柄**；v7.2 新增四艘来自素材包的飞船与五选一选船界面；v7.3 将选船图全部改为高科技未来感渲染、以 `spaceship_3.zip` 新模型替换第四艘 Fighter，并把三个检查点全部改到飞跃近道（shortcut）出口之后；v7.4 重设计第五艘飞船为双环推进宽翼战舰，单机 HUD 加入实时战术地图与 3 艘纯视觉幽灵对手，整体美术由像素风切换为深青蓝全息深空风；v7.5 新增 `desktop/` 独立离线桌面版：Electron 壳内置本地静态服务与离线单机 API，双击 `HexRush.exe` 即可脱离浏览器与后端，在 1280×720 窗口里以与参考截图同一套 WebGL 渲染栈游玩单机；v7.6 为其加入**在线模式**：桌面端通过本地反向代理与 WebSocket 中继连接现有 Java 后端（后端与数据库零改动、无迁移），支持线上排行榜、联机大厅建房/加入、同步发车与单机手机体感配对；默认仍为离线模式（离线单机手机手柄由 v8.4 内置配对服务提供）。

## 桌面版 0.4.0（v10.1 体验升级）：双击即玩 · 同一 Wi-Fi 就能联机

**不再需要先启动 Java 后端/浏览器/配置服务器。** Windows 一键安装包 `desktop/dist-installer/HexRush-Setup-0.4.0-win32-x64.exe` 内置精简 JRE 与联机后端；安装后双击唯一入口 `HexRush` 进入统一主菜单：

- **单人竞速**：离线档案、五条赛道、三赛制、排行榜/成就/商店与单机手机体感手柄（原功能保留，旧版 `%APPDATA%\hexrush-desktop` 存档不丢）。
- **创建局域网房间**：本机自动成为房主并启动内嵌 Java 后端（HTTPS REST + WSS 网关，约 5 秒），直接进入联机大厅。
- **自动发现并加入**：同一 Wi-Fi/交换机的其他玩家打开同一个 HexRush → 主菜单「发现的主机」会自动列出房主（有房间时直接显示 6 位房间码）→ 点击即用严格证书校验连接，自动预填房号，输入昵称入座。2–8 人准备后同步发车。
- 网络：UDP 47821 每秒广播发现；房主证书由内置本地 CA 签发并导出 PKCS#12，玩家从只读引导口下载公开 CA 后核对 Beacon 的 SHA-256 指纹；不依赖公网、DNS、路由器配置或 Hosts。安装器自动添加所需 Windows 防火墙规则（TCP `18443-18463,19443-19463,18088-18108` + UDP `47821`）。
- 代码入口：`desktop/hub.html|css|js`、`desktop/lan-host.cjs`、`desktop/lan-discovery.cjs`、`desktop/pair-certs.cjs`（新增 `createPkcs12`）、`desktop/main.cjs`、`desktop/preload.cjs`、`desktop/online-proxy.cjs`（`caPem` 信任锚）、`client/src/ui/ui.js` 与 `client/public/arena/*`；运行时由 `npm run runtime` 生成到 `desktop/runtime`。
- 构建：`cd desktop && npm run runtime` → `npm test` → `npm run dist:win`（安装器）/ `npm run package`（免安装目录）。当前安装包未做代码签名，外网下载可能触发 SmartScreen 提示。
- 详细设计、安全边界、截图与完整验证记录见 [docs/v10.1-desktop-one-installer-lan.md](docs/v10.1-desktop-one-installer-lan.md)。原网页版/自建公网服务器模式仍保留。

## v10.0.0 改动：道具系统（单机 + 联机）· AI 对手削弱 · 手机手柄「道具」键

1. **AI 幽灵不再超模**：VEGA / LYRA / ORION 的固定 54/62/70 秒圈速改为按当前赛道估算圈速动态缩放（×1.06 / ×1.16 / ×1.28）。以极光回旋 95.3s 基准实算为 **101.0 / 110.5 / 122.0 秒**，玩家正常走线 + 漂移即可战胜；离线单机、在线排行榜模式及五条赛道统一生效。联机房一直是真人对战，没有 AI 机器人。
2. **赛道上的道具箱**：每条赛道 10 排 × 3 车道共 **30 个发光道具箱**（首排约 2.2% 进度），3.2 秒重生；高速下采用线段碰撞不漏拾。每轮只能持有一个道具，名次越靠后越容易抽到氮气/导弹，领跑更易拿到护盾/地雷。
3. **四种道具**（借鉴 Mario Kart / QQ 飞车的道具赛思路，模型全部原创程序化生成）：
   - **氮气推进**：+100 km/h 约 3 秒（复用 ShipControls 的 over-boost 通道）；
   - **追踪导弹**：命中前方最近对手 → 立即砍速到 60% 并短时减速/扣少量护盾；单机目标幽灵损失 2.4 秒进度；
   - **电磁地雷**：布设在身后，后车经过触发减速；单机 AI 幽灵按路线进度穿越判定损失 1.9 秒，联机由服务端维护雷区（45 秒过期，最多 24 枚）；
   - **能量护盾**：6 秒护盾气泡，抵挡一次导弹/地雷并抵挡撞墙护盾损伤，同时回复 12% 护盾。
4. **操作**：PC 键盘 **F** 或点击 HUD 左下道具槽；手机手柄在**右侧「推进/加速」按钮正上方**新增同尺寸圆形 **「道具」** 按钮（v3.0.4 布局；`use-item` 事件，离线内置配对与联机后端网关均已放行）。单机与联机 Arena 共用同一套引擎模块 `hexrush-items.js`，联机导弹目标、地雷命中、道具命中广播由 `ArenaService.useItem` 权威裁决。
5. **建模沿用旧方法**：新增 `tools/build-items.py`（与 `build-ship03.py` 同款纯 Python 程序化硬表面建模 + 烘焙顶点色 → r53 JSON），产出道具箱/双罐氮气/追踪导弹/电磁地雷/六边形护盾五个模型（360–668 三角），注册进 Cityscape 低/高画质资源清单；不依赖 Blender 或外部素材。
6. **版本**：游戏 **v10.0.1**，桌面安装包 **0.3.1**，手机手柄页 **v3.0.4**（含仅页面内生效的横屏保护 + 右侧大圆形道具按键）。

详细设计、参数与验证记录见 [docs/v10-items-ai.md](docs/v10-items-ai.md)。

## v9.1 改动：3 号 / 5 号赛道还原为最初版本对称布局 + 赛道×赛制独立排行榜 + 赛道层级 45★ 成就

1. **赛道（其余三条保持不变）**：
   - ① `aurora` 仍为 v7 原版 `AURORA VERTIGO`（legacy 管线）；② `magma` 仍为随机 seed 13 的 21.5 km 火山环道，且是唯一沿用原版飞跃/分流岛模式的随机赛道；④ `cryo` 仍为随机 seed 78 的 21.0 km 萤光森林环道。
   - ③ `neon` NEON METROPOLIS 霓虹都会：还原为最初版本**完全对称的棋盘街区八通道网格**（`shape: "grid"`，`half=1480 / dz=300 / passes=8`，四处路肩凸起 `[1,340,220,130] [3,-200,220,130] [4,-520,220,130] [6,300,220,130]`），27.68 km / 约 109.8 s、39 方向箭头、4 段 110–118 弧高飞坡、3 座检查点脉冲门、4 道能量闸；旋转 + 镜像对称（平均偏移约 46 / 43，真实对称级）。
   - ⑤ `solar` DUNE EMPIRE 流金沙海：还原为最初版本**六瓣回旋沙丘花环**（`shape: "rose"`，`R0=1500 / d=0.52 / k=6 / phase=0.2 / swirl=0.35`），22.05 km / 约 85.3 s、31 方向箭头、4 段 112–122 弧高飞坡、6 处流沙陷坑、4 道能量闸；六重旋转对称（平均偏移约 17，镜像因 swirl 略高约 157）。
   - 生成器 `tools/build-tracks.py` 中原版模式抽取已随随机赛道集合收窄为仅 `magma`；`client/tests/track-packs.test.mjs` 同步校验形状参数、对称性指标、几何/高程/物理地图与运行时接线。
2. **排行榜（赛道 × 赛制）**：`race_record` 新增 `track`，`/api/leaderboard?track=&mode=`、`/api/best?track=&mode=`、`/api/me/records?track=&mode=`、`POST /api/scores` 与 WebSocket `score`/`score_ack` 全面支持 `track`（缺省 `aurora`，非法 400）。大厅排行榜区先展示 5 个地图按钮（编号 + 英文名 + 中文名），选定地图后分别列出该赛道「单圈冲刺 / 三圈正赛 / 极速大奖赛」三张榜：每人只显示个人最佳、按完赛总用时从短到长排名、显示该赛道该赛制 1★/2★/3★ 阈值与完赛人数，并高亮当前玩家。后端旧库由 `SchemaUpgrader` 启动时幂等补列与索引（`ALTER TABLE … DEFAULT 'aurora'` 回填），离线档案自动迁移。
3. **成就星星迁到赛道层级**：每赛道独立 3 模式 × 3 档（1★/2★/3★ 按完赛总用时判定，边界含等号），每赛道 9★，五赛道共 **45★**；阈值表见 [docs/backend-api.md](docs/backend-api.md)。进度结构新增 `tracks[]`（含 15 个 `(track, mode)` 阈值与个人最佳），大厅模式卡按当前选中赛道显示各模式已得星数与阈值、个人最佳，选船坞/钱包同步。离线桌面版与网页/在线版规则统一（离线档案 `purchases` 持久化兑换记录，新账号只拥有免费 Feisar）。
4. **飞艇定价（按 45★ 重新计算，逐艘严格递增）**：`feisar` 0★（免费）→ `overtone` **4★** → `xstarfighter` **8★** → `fighter` **13★** → `ship03` **19★**，收费合计 44★，相对 45★ 总产出保留 1★ 余量；兑换校验未知 404 / 免费 400 / 已拥有 409 / 余额不足 400，兑换成功即时扣星并刷新钱包。

**验证与产物**：`cd client && npm test` 78/78；`cd desktop && npm test` 31/31；`cd backend && mvn -B test` 59/59；`tools/e2e_v85_tracks.py` 五赛道引擎冒烟 `BAD: []`；打包桌面版实测 `.workbuddy/tools/e2e_desktop_v91.py` `BAD: []`（新账号仅 Feisar、地图优先榜单与地图切换、跨赛道/跨赛制隔离与升序、3★/2★/1★ 进度、4/8/13/19★ 余额拦截与兑换扣星、切至 neon 发车加载 `track=neon` 且驾驶已兑换 Overtone、正常关闭后重启保留兑换/余额/座驾/赛道/榜单）。新 exe SHA-256：`e83374756da6f632264fb9550cadf09d0a7f78e1f6dd3de595b0348397b7c97d`（`desktop/out/HexRush-0.2.0-win32-x64.sha256`）。

## v9.0.1 修复：桌面版双击 exe 后长时间只有深色空屏（约 1 分钟）

- **现象**：双击 `HexRush.exe` 后窗口只显示标题栏与菜单，内容区一片深色，约 60 秒后才出现登录页/维修区。
- **根因**：旧档案 `settings.json` 仍是「在线模式」且联机地址是已失效的局域网地址（`https://10.43.226.174:8443`），同时本地存有在线登录态。前端进入大厅前依次等待 3 个模式的排行榜、个人最佳与成就/商店（4 轮串行请求）；桌面在线代理只设了 socket 空闲超时，TCP 连接挂起要等操作系统超时（实测约 21 秒/轮）→ 总等待约 63 秒且页面 body 为空。次生问题：本地页面端口顺延到 17862 时会撞上手机手柄配对服务的 HTTPS 端口，页面挂起空白。
- **修复**：
  - 主进程 `resolveOnlineState()`：启动/切换模式时先对在线服务器做 2.5 秒探测，不可达立即降级为离线单机（`runtime.onlineError` 记录原因、启动离线手机配对），设置不改，下次启动或菜单切换会自动重试在线；
  - `startLocalServer()` 端口顺延跳过 17862 / 17863（配对服务专用）；在线代理请求改为含连接阶段的硬总超时；
  - 前端有登录态时先显示「正在进入维修区…」过渡画面，排行榜与个人最佳并行拉取，两批只读请求各受 2.5 秒上限约束，超时先按空数据渲染大厅。
- **验证**：真实默认档案冷启动 2.76 s 探测失败并降级离线、3.0 s 窗口内容就绪、8 s 截图为已登录的离线维修区（五张赛道卡正常）；占住 17861 时页面服务改用 17864 并正常显示登录页。`cd client && npm test` 76/76、`cd desktop && npm test` 29/29。新 exe SHA-256 `44ef8b564d9efae80ab0b05469ad2bdcce18dda7f2a10bd0b555d70b534d716f`，详见 [docs/desktop-boot-fix.md](docs/desktop-boot-fix.md)。

## v9.0 改动：1 号原版回归 + 后四条改为随机赛道（其中两条沿用原版飞跃/障碍模式）

- **1 号赛道 `aurora` = 原始 `AURORA VERTIGO` 极光回旋**：v9 让 1 号赛道直接走 **v7 原版运行时管线**（`legacy-v7-pipeline`）——`collision-aurora.png`、`height-wide.png` 两个原图逐字节未改（与 `design/legacy-v7/` 快照 SHA-256 一致，0 像素重绘），原版路线（268 段）、原始出生点/三处检查点、动态 MAGLEAP 磁跃飞坡（POLAR LEAP / AURORA LEAP / TITAN ASCENT / ZENITH SOAR）、两座琥珀胶囊分流岛（`divider-1/2`）和旧版深空天幕/地标全部按 v7 原样运行，不再叠加 v8 道具与箭头。32.1 km，单圈约 95 s。
- **2–5 号赛道全部改为随机生成**：`random_dense(seed)` 用随机谐波叠加调制半径（固定种子 13 / 53 / 78 / 104），再经曲率起伏与最顺直发车段对齐生成非对称环道；没有旋转/镜像对称，四条路线两两不重叠（平均最近距离 ≥ 305，同走廊 ≤ 18%）。各自机制规则不变：

| id | 名称 | 风格 | 随机种子 | 长度 / 单圈 | 障碍/飞跃模式 | 标志机制（不变） |
|---|---|---|---|---:|---|---|
| magma | CINDER CALDERA 赤焰火山 | 火山熔岩（玄武岩裂隙路面 + 火山背景） | 13 | 21.5 km / 87.7 s | **原版模式**：4 段原版站位/弧高飞跃 + 2 座原版胶囊分流岛 | 熔岩喷流：6 条加速带（0.9 档 / 70 帧） |
| neon | NEON METROPOLIS 霓虹都会 | 赛博雨夜（LED 面板路面 + 霓虹都市） | 53 | 21.1 km / 86.4 s | **原版模式**：4 段原版站位/弧高飞跃 + 2 座原版胶囊分流岛 | 检查点脉冲：3 座检查点门过门 +0.85 档 |
| cryo | VERDANT MAW 幽林秘境 | 萤光森林（苔石路面 + 暮色森林） | 78 | 21.0 km / 94.4 s | v8 模式：4 道能量闸 + 17 宽跳台 | 藤脉回流：漂移充能 0.02→0.034、门槛 0.30→0.24 |
| solar | DUNE EMPIRE 流金沙海 | 烈日沙海（风蚀沙纹路面 + 沙漠台地） | 104 | 20.9 km / 90.4 s | v8 模式：4 道能量闸 + 17 宽跳台 | 流沙陷坑：6 处弯外陷坑（drag 1.6 / 最低 0.35 档） |

- **原版模式随机抽取**：`LEGACY_PATTERN_SEED = 20261226` 对四条随机赛道做 `random.sample(..., 2)`，抽中 **magma、neon**。这两条沿用 `aurora` 的飞跃站位（0.0752 / 0.2867 / 0.4507 / 0.7888）、弧高（160 / 140 / 125 / 100）、跳台尺寸（长 64 / 半宽 15 / 抬升 12）与按圈长等比缩放的原版弦长；障碍改为两座原版胶囊分流岛（内 24 / 半径 11 / 高 3.4 / 外沿=半宽−1；距发车格沿赛道 357.65 / 576.75 单位，左−1、右+1）。`cryo`、`solar` 保留 4 道 v8 能量闸。全部记录在各自 `track-*.json` 的 `legacyPattern` 与 `arena-tracks.json` 中。
- **桌面版同步**：`client npm run build` → `node tools/sync-static.mjs` → `node desktop/scripts/sync-game.mjs` → `cd desktop && npm run package`（重出 `desktop/out/HexRush-win32-x64/HexRush.exe`）；`cd client && npm test` 74 项全绿，`tools/e2e_v85_tracks.py` 输出 `BAD: []`（aurora 走 legacy 管线、无 v8 机制；magma/neon 仅加速带/脉冲门；cryo 漂移覆盖生效；solar 6 个陷坑）。
- 赛道详情、数据表与接线见 [docs/v8-five-circuits.md](docs/v8-five-circuits.md)；总览预览见 `design/previews/tracks-v8-overview.png`。

## v8.5 改动：地图重做（历史记录，v9.0 已把 2–5 号替换为随机赛道）

- **1 号赛道 `aurora` AURORA SECTOR 极光星区**：从旧版本备份分支 `backup/v7.6-pre-rebase`（`design/legacy-v7/`）原样导入初始地图——原始地形（高程 52.8–862.2）、原始出生点、三处初代检查点、两处分流岛全部保留，32.1 km / 单圈约 95 s。
- **后四张赛道重做**（拓扑、美术、玩法各不相同，机制在引擎内真实生效）：

| id | 名称 | 风格 | 拓扑 | 长度 / 单圈 | 标志机制 |
|---|---|---|---|---|---|
| magma | CINDER CALDERA 赤焰火山 | 火山熔岩（玄武岩裂隙路面、火山灰夜空、火口熔岩湖） | 八脊放射火山口齿轮 | 24.2 km / 109 s | 熔岩喷流：6 条加速带 |
| neon | NEON METROPOLIS 霓虹都会 | 赛博雨夜（LED 面板路面、霓虹天际线、斜雨、全息广告） | 棋盘街区八通道 | 27.7 km / 110 s | 检查点脉冲：过门加速 |
| cryo | VERDANT MAW 幽林秘境 | 萤光森林（苔石路面、金色薄暮、古树与发光蘑菇） | 十一弯藤蔓花环 | 22.5 km / 100 s | 藤脉回流：漂移充能更快 |
| solar | DUNE EMPIRE 流金沙海 | 烈日沙海（风蚀沙纹路面、正午烈日、台地与石拱） | 六瓣回旋沙丘花环 | 22.0 km / 85 s | 流沙陷坑：弯外减速 |

- **小地图与地图完全一致**：单机 HUD 按 `trackId` 从 `arena-tracks.json` 取图，联机按 `id` 建索引；小地图绘制分流岛、加速带、流沙坑、脉冲门、跳台楔形与落点；`client/tests/v81-minimap-consistency.test.mjs` 逐项校验（`cd client && npm test` 共 70 项全绿）。
- 设计思路来源（开源赛道生成/设计项目）与完整规格见 [docs/v8-five-circuits.md](docs/v8-five-circuits.md)。

## v8 改动：FIVE CIRCUITS（五条 3D 赛道）

在 v7.x 单机竞速/排行榜、联机竞速与深空科幻美术之上，新增 **5 条离线烘焙的 3D 赛道包**：每条 22–32 km、单圈约 1 分 25 秒至 1 分 50 秒、4 处可飞跃能量闸、31+ 方向箭头；v8.1 加入螺旋/旋涡造型与主题化 3D 景观；v8.2 升级为立体盘旋高架（路面沿各自高程剖面爬升/俯冲，高架桥墩落地、地面按高程开挖峡谷，物理高度图、跳台、落点、门架与出生点全部随坡一致）；v8.3 把立体落差放大到 317–588 世界单位、最大坡度 16%，并将 4 处飞跃改为**可选**：能量闸只封跳台走廊，侧道 ≥24 宽可直接绕过；同时提高渲染超采样与船体逐像素光照，路面纹理 2× 栅格化。v8.5 起主题（路面纹样/天空/地面/场外景观）、路线、高程剖面与标志机制各不相同。

- 赛道选择：单人端大厅点击赛道卡片（或 `?track=aurora|magma|neon|cryo|solar`）；联机房主在首页选赛道后创建房间，其他电脑自动跟随同一赛道。
- 赛道详情、物理图约定与接线见 [docs/v8-five-circuits.md](docs/v8-five-circuits.md)；总览预览见 `design/previews/tracks-v8-overview.png`。
- 重新生成（需带 numpy/scipy/Pillow 的解释器）：`C:/Users/12895/.workbuddy/binaries/python/envs/default/Scripts/python.exe tools/build-tracks.py`，随后 `cd client && npm run build`、`node tools/sync-static.mjs`、`node desktop/scripts/sync-game.mjs`。

## v8.4 改动：独立桌面版也能连接手机体感手柄（无需 Java / 外网）

`HexRush.exe` 单机模式现在内置完整手机手柄链路：大厅点击 **「连接手机手柄」** 得到 4 位码与二维码，手机与电脑连同一 Wi‑Fi/热点，用**系统相机/Chrome/Edge/Safari** 扫码；首次按引导安装一次 HexRush 本地根证书（仅公开证书），打开 HTTPS 手柄页并启用体感即可。电脑显示并驾驶，手机只发陀螺仪转向与推进/刹车/漂移输入并显示速度/圈数/护盾读数，不加载游戏画面。之后每局点同一按钮刷新配对码，手机重新扫码/打开即可；根证书已安装无需重复安装。

- 桌面内置 `pairing.cjs` / `pair-hub.cjs` / `pair-certs.cjs`：Electron 主进程在本机生成并保存 CA/服务器证书（`%APPDATA%\hexrush-desktop\pairing\certs\`），启动局域网 HTTPS+WSS（默认 17862）与仅托管首次引导页/公开根证书的明文 HTTP 引导（默认 17863）。PC 玩家 `/api/pair` 与 `/ws?role=player` 仍只监听 `127.0.0.1:17861`；局域网端口只接受 `role=controller`，不暴露 `/api/*` 与游戏页。
- PC 端配对页、输入注入、心跳重连、遥测/撞击反馈全部复用现有 `client/src` 逻辑（独立版 `wsBase` 改为同源本地端口）；离线成绩仍走 REST，不依赖 WebSocket。
- 防火墙首次弹窗请允许「专用网络」；手机陀螺仪需要 HTTPS，安装并信任根证书后系统浏览器才会开放方向传感器。完整步骤、安全边界与验证见 [docs/v8.4-desktop-phone-controller.md](docs/v8.4-desktop-phone-controller.md)。
- 自动验证：`desktop` 21 项测试（新增配对会话/钳制转发/断线重连/真实 TLS+WSS 全链路/网卡检测/证书轮换）；手机模拟客户端使用下载到的根证书严格校验 HTTPS/WSS，未跳过证书校验。本机无实体手机，实体机传感器权限与振动未人工验证。

## v7.6 改动：桌面版接入联机与线上排行榜（方案 A：桌面端作联机客户端；已合并上游 v8.4）

> 本节实现已 rebase 到上游 `main`（v8 五赛道 + v8.4 独立版内置手机体感手柄），与 v8.4 共存：**离线模式**使用内置 `pairing.cjs` 连接手机手柄（局域网 HTTPS 17862 / 首次引导 17863，`/api/pair` 真实 4 位码）；**在线模式**由桌面本地代理连接 Java 后端，手机配对与联机大厅由后端提供（本机 `/ws` 在线时由 `online-proxy` 独占中继）。

| 项 | 实现 | 验证 |
|---|---|---|
| 1. 本地同源代理 | 新增 `desktop/online-proxy.cjs`：REST 白名单路径经 HTTPS 反向代理到后端（`Host` 覆写为后端 authority、`Authorization`/请求体/响应原样透传、`rejectUnauthorized:true` 严格证书校验，CA 自动读 `%APPDATA%\hexrush-desktop\snowrush-local-ca.crt`），arena 建房/加入响应中的 `wsUrl` 改写为 `ws://127.0.0.1:<本地端口>/ws`；本地服务仅回环监听并校验 Host/Origin；请求体 64KB、上游响应 4MB、日志脱敏 | `desktop` 单测 `online-proxy.test.mjs` 5 项：配置校验/白名单、代理+Host 覆写+wsUrl 改写+跨站与 Host 防护、WS 中继（查询串透传/回显/关闭码）、不可达 503/CA 无效 503/握手失败、离线回归 |
| 2. WebSocket 本地中继 | `server.cjs` 的 `upgrade` 事件交给代理：`/ws?role/room/player/token` 经 `ws`（8.23.4）连到 `gatewayUrl`（默认 `wss://<host>:9443/ws`），双向帧透传、关闭码同步、并发上限 64、帧上限 256KB | 双客户端 E2E：房间码 6 位、双方候场名单广播 `roster=2`、双方预热完成、同步进入比赛画面 |
| 3. 双模式与设置窗口 | `desktop` 升 0.2.0：保留 v8.4 离线内置手机手柄（`pairing/hub/certs`），新增 `settings.json` 增 `mode`（`offline|online`）与 `online{serverUrl,gatewayUrl,caFile}`；CLI `--mode/--server/--gateway/--ca`；菜单「联机」：当前模式、服务器设置…、进入联机大厅、返回单人竞速、切换离线/在线；新增 `settings.html` + `settings-preload.cjs` 模态窗口（测试连接探测 `GET /api/leaderboard?mode=sprint`、保存并启用在线模式/切换离线）；`preload.cjs` 暴露 `hexrushDesktop.mode/runtime`；主窗口菜单栏常显（`autoHideMenuBar:false` + `setMenuBarVisibility(true)`），直接点选即可，不再需要按 Alt 呼出，内容区仍为 1280×720 | E2E：在线/离线客户端 `GET /api/desktop/runtime` 正确；离线 `mode=offline`、`/api/pair` 未登录 401、登录后由内置配对返回 4 位码与引导地址 |
| 4. 客户端在线适配 | 在线桌面 `deriveEndpoints()` 返回 `apiBase:''`（同源代理）、`wsBase=本地中继`；token/user 键按服务器隔离（`@online:<serverKey>`，SHA-256 前 12 位）；在线模式禁用 mock 演示榜、网络错误明确提示；默认船/全舰开放/离线星星规则仅 `mode==='offline'` 生效；登录页/大厅显示模式徽标与「联机大厅」按钮 | `client` 单测 `v76-desktop-online.test.mjs` 新增 2 项（三环境端点、令牌隔离与不降级）；E2E：在线单机默认 `feisar`、单机成绩 88000ms → `stars:3, rank:1, pointsAwarded:134` 并出现在后端 `/api/leaderboard`；离线仍 `ship03` 全舰开放 |
| 5. 打包与产物 | `npm run package`（支持 `HEXRUSH_ELECTRON_ZIP_DIR` 离线打包）产出 `desktop\out\HexRush-win32-x64\HexRush.exe`（含生产依赖 `ws` + `node-forge`）与 `HexRush-0.2.0-win32-x64.sha256` | SHA-256 `f337ee9b368f35336d8ab1fa20967e4506a90c40fcfcbe5f1bffecfa77848a23`；`e2e_desktop_online.py --packaged` 打包产物 `BAD: []`；离线 `e2e_desktop.py --packaged`（含 v8.4 配对 200 断言）`BAD: []`；单测 desktop 26/26、client 64/64、backend 58/58 |

> 桌面在线架构、配置 JSON、证书放置、改动文件、构建/打包/验证命令、备份回滚与限制见 [docs/v7.6-desktop-online.md](docs/v7.6-desktop-online.md)（方案背景见 [docs/v7.6-desktop-online-plan.md](docs/v7.6-desktop-online-plan.md)）。真实局域网使用步骤：房主启动后端并放行 TCP 8443/9443 → 玩家电脑把 `backend\certs\snowrush-local-ca.crt` 复制到 `%APPDATA%\hexrush-desktop\snowrush-local-ca.crt` → `HexRush.exe` 菜单「联机 → 服务器设置…」填 `https://<房主IP>:8443` → 测试连接 → 保存并启用在线模式。截图：`.workbuddy/renders/v76-online-login.png`、`v76-online-lobby.png`、`v76-online-arena-host.png`、`v76-online-arena-two.png`、`v76-online-race-a.png`、`v76-online-race-b.png`、`v76-offline-lobby.png`。

## v7.5 改动：独立离线桌面版（方案 A：WebView 壳封装）

| 项 | 实现 | 验证 |
|---|---|---|
| 1. 独立程序与画质一致 | 新建 `desktop/`（Electron 45.8.2，与截图同一 Chromium/WebGL 渲染栈）：`main.cjs` 单实例 + 固定 1280×720 内容区 16:9 窗口（F11 全屏；v7.5 时菜单默认隐藏按 Alt 呼出，v7.6 起菜单栏常显）+ 画质菜单（0 低 / 1 中·参考截图同款 / 2 高·默认 / 3 极高）；`server.cjs` 在 `127.0.0.1:17861` 托管 `client/dist`；`preload.cjs` 仅暴露只读 `window.hexrushDesktop` | `e2e_desktop.py --packaged` 以 `out\HexRush-win32-x64\HexRush.exe` 实测：视口 `1280×720`、`shipVerts=1412`、`skyboxSrc=.../skybox/deepspace/px.jpg`、`quality=1` 走半分辨率纹理；`BAD: []` |
| 2. 单机离线化 | `offline-store.cjs` 离线档案（`%APPDATA%\hexrush-desktop\offline-profile.json`）：注册/登录（scrypt 加盐）、排行榜、个人最佳、成绩校验与积分（公式同 `GameService`）、星级阈值（同 `AchievementService`）、全舰默认开放；`server.cjs` 提供 `/api/auth/*`、`/api/leaderboard`、`/api/best`、`/api/scores`、`/api/achievements`、`/api/shop`、`/api/pair`（v7.5 时返回 501，v8.4 已接入真实手机配对，见上）；`client/src/main.js` 独立版首次默认 Ship 03，`ui.js` 显示「独立离线版全舰开放」 | `desktop` 单测（v7.5 时 13/13；v8.4 扩至 21 项）；v7.5 E2E：注册→大厅默认 `ship03` 且无锁定卡；`POST /api/scores` 返回 `stars 3 / pointsAwarded 125 / rank 1`；二次启动免登录、`ship03` 与 `★3` 保留 |
| 3. 打包与发布 | `npm run package`（`@electron/packager`，asar + prune）产出 `desktop\out\HexRush-win32-x64\HexRush.exe`（目录约 375 MB），并写出 `HexRush-0.1.0-win32-x64.sha256`；`desktop/.gitignore` 排除 `node_modules/`、`out/`、`app/game/` | SHA-256 `949851904025016ede275dd7039d8d62bf464470bf0279b55e75c3ee92ffaa84`；产物 E2E 通过 |

> 桌面版完整架构、离线 API 契约、构建/打包命令、数据备份恢复与限制见 [docs/v7.5-desktop-standalone.md](docs/v7.5-desktop-standalone.md)。截图：`docs/screenshots/v75-desktop-race.png`、`v75-desktop-lobby.png`。

## v7.4 改动：第五艘飞船重设计 · 单机实时地图 · 深空科幻美术

| 需求 | 实现 | 验证 |
|---|---|---|
| 1. 重新设计第五艘飞船模型（科技/未来感） | 新增 `tools/build-ship03.py` 纯 Python 程序化硬表面建模：深蓝八边形机身 loft + 冰白复合装甲、前置六边形座舱（玻璃舱盖 + 琥珀遮阳条）、鼻部双叉、宽后掠双层主翼（翼展 x=±3.10，青色灯带 + 翼尖航行灯）、后掠垂直翼、尾部双侧环形推进器（青色内环 + 紫罗兰外环）与中置主喷口、腹部滑撬；导出 r53 几何 `geometries/ships/ship03/ship03.js`（2464 三角 / 1412 顶点，尺寸 `[6.2, 1.496, 7.078]`）；`hexrush-ships.js` 推进器锚点 `[0, 0.52, -3.52]`、`boosterScale 0.86`、`accent 0x5ce8ff`；两份 `ship-catalog.js` 文案/来源同步；缩略图 `ship03.png` 按新模型重渲 | `ships.test.mjs`（尺寸/来源/配色断言）；`v74-scifi-map.test.mjs`；`e2e_ships.py` BAD:[]（冷启动 ship03 `meshVerts 1412`、5 船几何/换船/对手渲染）；截图 `e2e_boot_ship03.png`、`design/ship-previews/raw/ship03.png` |
| 2. 单机模式实时地图界面 | `client/src/ui/ui.js` 在 HUD 右下挂载 `.hud-map`：复用 `arena/js/map.js` 的 `TrackMap` + 懒加载 `arena-track.json`，绘制本机与对手光点；`race-bridge.js` 新增 `GHOST_DEFS`（VEGA/LYRA/ORION 驾驶 overtone/fighter/xstarfighter）、`updateGhosts/standingsPayload`，每 50ms 遥测附带 `rivals` 与 `standings`（rank/local/gapMeters/speedKph/lap/status），并调用 `hexrushRivals.sync` 在 3D 场景渲染幽灵船；幽灵只读路线不改 `ShipControls` 物理与计圈 | `v74-scifi-map.test.mjs` 接线断言；`e2e_single_app.py` 完赛上传成功、PAGEERROR 0、`ghosts:3, rivals:3`；截图 `.workbuddy/renders/v74_single_hud_map.png`（地图 + 图例 + 3D 幽灵船） |
| 3. 整体像素风 → 未来科幻太空风 | 新增 `tools/build-deepspace-skybox.py` 生成 `skybox/deepspace` 六面（低/高画质两套，深靛星云 + 青蓝地平线辉光 + 亚像素星点），`Cityscape.js` 天空盒/反射/着色器由 `dawnclouds` 切到 `deepspace` 并改冷色环境光；`hexrush-arena.js` 灯光、极光幕、行星/光环、星场（150→280）、漂移拖尾、加速爆发全部转深青/蓝紫霓虹；`hexrush-ships.js` 贴图采样 `NearestFilter → LinearFilter`；`styles.css` 大厅背景改深空星云、选船坞/卡片/详情由像素硬边改玻璃全息圆角 + 辉光 | `v74-scifi-map.test.mjs` 美术断言；`e2e_track_shots.py` 截图 `station_0.000.png`/`aerial_0.000.png`；界面截图 `v74_login.png`/`v74_lobby_ship03.png` |

> 完整记录、文件清单与已知限制见 [docs/v7.4-scifi-redesign.md](docs/v7.4-scifi-redesign.md)。

## v7.3 改动：高科技选船图 · 第四艘新模型 · 检查点锚定近道之后

| 需求 | 实现 | 验证 |
|---|---|---|
| 1. 选船图全部改高科技未来感风格，清晰/细节/适配桌面与移动端 | 五艘船模型由 `tools/render-ship-previews.py`（Blender 4.2 Cycles CPU，1024×1024 透明底，3/4 前右上取景，金属漆 + 清漆 + 轮廓青/暖双色灯）重渲，再由 `tools/build-ship-thumbs.py` 合成为 768×768 深空星云 + 全息地格 + 轨道 HUD 环 + 船体辉光/悬浮光斑/倒影/扫描线/角标的高科技缩略图；`client/src/styles.css`、`client/public/arena/arena.css` 取消 `image-rendering: pixelated`，`width/height=768`，CSS 等比缩放 | `e2e_ships.py` 联机选船 `naturalWidth === 768`、`BAD: []`；截图目视桌面/移动布局 5 卡比例协调；`ships.test.mjs` 断言 768×768 |
| 2. 第四艘 Fighter 图片与模型替换为 `spaceship_3.zip` 渲染图 | `design/ship-packs/spaceship_3/spaceship.obj|.mtl|.blend` 入库，`tools/export-ship-packs.py -- fighter` 经 Blender `obj_import` 导出 r53 几何（292 三角 / 148 顶点 / 4 材质槽调色板：银蓝装甲、皇家蓝翼面、青色座舱、橙红反应堆），写入 `geometries/ships/fighter/fighter.js`；`hexrush-ships.js` 更新推进器锚点 `[0, 0.64, -1.413]`、`boosterScale 0.72`、`accent 0x8cc8ff`；目录描述/来源同步到两份 `ship-catalog.js` | `ships.test.mjs`（`sourceFile=spaceship.obj`、翼展 > 6.1、尺寸 `[6.2,1.392,3.526]`）；`e2e_ships.py` 中 `fighter geometryMatch:true, geoVerts:148, geoFaces:292, mapKey:none, vertexColors:2`；`e2e_arena_picker.png` / `e2e_race_fighter.png` 目视蓝白截击机 |
| 3. 检查点全部位于飞跃近道之后 | `tools/build-v7-circuit.py` 新增 `plan_checkpoints()`：锚点 `CHECKPOINT_TARGETS=[0.25,0.50,0.75]`，各取第一条 `exitProgress` 大于锚点的近道，`station = exitProgress + POST_SHORTCUT_MARGIN(0.030 ≈ 960 单位)`；生成时断言不落入任何近道区间、距下一近道入口 > 0.03、间隔 > 0.04；数据附带 `afterShortcut/shortcutEntry/shortcutExit/postShortcutMargin/nominalStation` 与 manifest `checkpointPlacement` | 新站位 `sector-1 0.3948`（aurora）、`sector-2 0.5949`（titan）、`sector-3 0.9073`（zenith）；`v7-sector.test.mjs` 断言站位/锚定/门架宽度（50/50 通过）；`e2e_track_audit.py BAD: []`；`e2e_single_lap.py` 依次触发 3 检查点 + 单圈完赛 |

> 完整方案、根因（含弯道门架 `archHalfWidth` 占地修正）、实测数据与已知限制见 [docs/v7.3-ship-previews-checkpoints.md](docs/v7.3-ship-previews-checkpoints.md)。

## v7.2 新增：五艘飞船与像素风选船

| 飞船 id | 名称 | 外观来源 | 渲染方式 |
|---|---|---|---|
| `feisar` | Feisar（原船，默认） | 上游 HexGL 原始 `feisar.js` 与涂装，**未改动** | 原始几何/贴图/Aero Kit 全保留 |
| `overtone` | Overtone | `overtone_sources.zip` → `Overtone.blend` + 原厂涂装 | 导出 r53 几何 + 原图集（最近邻）+ 烘焙光照顶点色 |
| `xstarfighter` | X-Star · 重装拦截机 | `xStarFighter.zip` → `xStarFighter.fbx` + `Texture.png` | 导出 r53 几何 + 原图集（最近邻）+ 烘焙光照顶点色 |
| `fighter` | Fighter · 蓝白截击机（v7.3 换装） | `spaceship_3.zip` → `spaceship.obj` / `spaceship.blend` | 导出 r53 几何 + 4 槽调色板（银蓝/皇家蓝/青座舱/橙红反应堆）烘焙顶点色 |
| `ship03` | Ship03 · 深空截击机 | `ship03_blend.7z` → `ship03.blend` | 导出 r53 几何 + 7 槽调色板烘焙顶点色 |

- **选船入口**：联机首页 `/arena/index.html` 与单人 `/game/index.html` 大厅都在发车前显示 5 张高科技风格舰船卡片（v7.3：768×768 高清渲染缩略图 + 强调色描边与选中高亮，`object-fit: cover` 等比缩放，网格 5/3/2 列自适应桌面与移动端；v7.2 的像素风 288×288 最近邻图已退役），点击选中并写入 `localStorage`（`hexrush.arena.ship` / `hexrush.ship`），发车时随 `start` 配置传入引擎；联机房间创建/加入把 `shipId` 存入玩家资料并在候场名单显示「座驾」，也可通过 WebSocket `{type:'ship', shipId}` 在候场阶段更换。
- **五船同规则**：运行时注册表 `client/public/hexgl/hexrush-ships.js` 只替换本地飞船网格的 `geometry`/`material`、推进火焰锚点与 Aero Kit 可见性；`ShipControls` 物理、碰撞、极速、漂移、护盾、跳跃、检查点与计圈完全沿用原逻辑，所有船归一化到同一尺度与朝向（船头 +Z、底部 y=0）。联机对手幽灵船 `hexrush-rivals.js` 按各自 `shipId` 渲染对应船体，候场换船后会重建 holder。
- **后备安全**：未知或缺失的 `shipId` 一律回退 `feisar`；新几何体在换装时补齐 r53 所需的 `boundingSphere`/`geometryGroupsList` 并重新登记到场景渲染队列（避免旧版 Three r53 切换几何体后的视锥/缓冲区错误）。
- **素材与转换**：源包原样解压于 `design/ship-packs/`，导出脚本 `tools/export-ship-packs.py`（Blender 后台，可加飞船 id 只重导某一艘）；选船图由 `tools/render-ship-previews.py`（Cycles 重渲原始透明底模型图 → `design/ship-previews/raw/`）与 `tools/build-ship-thumbs.py`（合成为 768×768 高科技风格 → `client/public/hexgl/ships/thumbs/`）两步生成；来源与许可见 [第三方声明](docs/third-party-notices.md) 与 `client/public/hexgl/ships/CREDITS.md`。

## v7.2 第二轮改动：漂移模型 · 赛道接缝修复 · 单机成绩登记 · 成就星星 · 皮肤商店

| 需求 | 实现 | 验证 |
|---|---|---|
| 1. 漂移速度 = 当前速度 + 100（不再固定 700） | `ShipControls.js` 漂移松手保留基础速度，仅 `applyOverBoost(1.0,120,'drift')`（+100 持续 2 s 后衰减，700 为绝对上限）；单人/联机共用同一 `race.html` 与 `ShipControls`，两侧桥只转发 `drift` 不覆盖调校 | `client/tests/v72-drift-speed.test.mjs` 6/6（满速/中速、双难度、平台期与衰减行为） |
| 2. 赛道建模修复（接缝/断裂/穿插） | 路肩外缘/裙边按高度图实测铺装边界逐点生成并环形平滑；分流岛胶囊与裙板按实测铺装截断、越界顶点拉回；门架立柱按各门实测铺装 + 1.75 净空外移；终点格线按实测左右铺装生成；判定走廊 60 → 96 | `.workbuddy/tools/e2e_track_audit.py` 运行时几何审计 `BAD: []`（路肩 2144 顶点 0 越界/0 脱缝、裙边 0 缝隙、路障 396 顶点 0 离路、各门 0 立柱压路、格线覆盖实测路面）+ 16 站位截图目视 |
| 3. 单机一圈完赛与成绩登记 | 新增 `POST /api/scores`（Bearer 登录态 REST，不依赖手机网关）；`main.js` `_submitScore` 改走 REST；无效/过期 token 统一 401；写操作接口禁止 mock 降级 | `.workbuddy/tools/e2e_single_fullstack.py` 真实后端 + dist：完赛 → `POST /api/scores 200` → `/api/best`、排行榜、成就同步；自动驾驶真实单圈 92,852 ms、三圈 267–269 s 完赛 |
| 4. 单机三星成就（三场阈值） | 每场按个人最佳总用时评 0–3 星：`sprint` 1★≤115s / 2★≤100s / 3★≤91s；`circuit` ≤345s / ≤298s / ≤270s；`grandprix` ≤336s / ≤293s / ≤265s（详见 [v7.2 记录](docs/v7.2-drift-tracks-stars-shop.md)） | 后端边界测试 + 实测标定（见下表） |
| 5. 皮肤商店与动态星星产出 | Feisar 免费；其余用星星兑换：1★ Overtone / 2★ X-Star / 2★ Fighter / 3★ Ship 03；总产出 = 9★ × 地图数（`TRACK_COUNT`，1 图 9★、5 图 45★），实价 = 基准价 × 地图数（总价恒为产出的 8/9） | `AchievementShopTest` / `AchievementScalingTest`(TRACK_COUNT=5) / 全链路 E2E（兑换扣星、余额不足禁用、重复 409） |

三星阈值实测依据（自动驾驶沿真实 route、全油门不漂移、真实计圈完赛，`.workbuddy/renders/autolap/*.json`）：单圈新秀 **92.85 s**（理论 600 km/h 极限 89.2 s）；三圈新秀 **269.16 s / 267.24 s**（单圈 92.7/88.5/87.9 与 91.1/88.3/87.8）；三圈专业 **262.60 s**（单圈 90.0/86.3/86.2）。3★ 锚定在自动驾驶水平，熟练玩家用漂移松手 +100 可超过。

> 完整方案、根因表、实测数据、E2E 报告与已知限制见 [docs/v7.2-drift-tracks-stars-shop.md](docs/v7.2-drift-tracks-stars-shop.md)；接口与表结构见 [docs/backend-api.md](docs/backend-api.md)。

## 当前功能

| 需求 | v7.1 实现 |
|---|---|
| 道路与两侧边界线更紧密结合 | `hexrush-runway.js` 将外圈边界光带、深蓝合金槽直接绘制进路肩铺装，与中央路面共用冷海军蓝色阶和同一张曲面；删除悬浮在路面上方的独立灯轨/接缝网格，只保留与路面等高采样、紧贴铺装的低矮裙边。 |
| 删除起点障碍、路中检查点、标注起终点 | 发车格前方净空 300 世界单位；旧 `weave-1` 彻底移除，仅保留两座与路面一体化的后方分流岛。环道 25% / 50% / 75% 中心线是三座真实发光检查门（01 极光 / 02 日冕 / 03 暮星），HUD 显示检查点进度；发车直道有 **START / 起点 · START LINE** 门架，霜冠终点有金色 **FINISH** 标牌、光柱与黑白格子线。 |
| 静止全局地图显示飞船位置 | HUD 右上角常驻 `GLOBAL MAP`，整条闭合赛道、起终点、编号 01–03 检查点全部固定不动，只有飞船标记随位置更新。**本地玩家是带白色高亮箭头与光环的大标记；其他玩家是更小、更暗的彩色圆点**，并始终最后绘制以突出自己。3D 场景中的位置与地图使用同一份实时遥测/服务器快照。 |
| 保留单人竞速和排行榜 | 根页面保留醒目的「单人竞速 / 排行榜」入口，直达 `/game/index.html`；原账号注册/登录、三种单人赛制、个人最佳与 `/api/leaderboard` 排行榜继续使用原数据库和接口。 |
| 多人在线竞技（≥2 台电脑） | 2–8 台连接同一局域网的电脑可免注册进入同一房间。**每台电脑各自显示并驾驶自己的飞船**；其他电脑显示为彩色幽灵对手船（带名牌、光晕、插值移动）。每台电脑可为自己的座位单独绑定一部手机陀螺仪手柄，输入只转发到绑定电脑，手机页**没有任何游戏画布/iframe，也不投射比赛画面**。 |

## 启动服务

需要 Java 17 + Maven。无需 MySQL，使用 H2 文件数据库（`backend/data/`）。

```powershell
cd F:\snow\SnowRush\backend
mvn spring-boot:run "-Dspring-boot.run.profiles=h2,dev"
```

看到 Tomcat `8443 (https)` 与 Netty 网关 `9443` 启动后，在房主电脑用 **Chrome / Edge** 打开：

```text
https://localhost:8443/
```

首页即电脑联机竞速入口。`/game/index.html` 仍是在线账号 + 单人竞速 + 排行榜。

## 两台电脑局域网联机步骤

1. **同一局域网**：两台（或更多）电脑、以及要使用的手机连接同一个 Wi‑Fi / 热点；Windows 防火墙允许 Java 接受 TCP `8443`、`9443` 与首次连接引导 `8088` 入站（手机热点下 Windows 常把 WLAN 识别为“公用网络”，对应配置也要放行）。
2. **访客电脑信任根证书**：把 `backend/certs/snowrush-local-ca.crt` 复制到第二台电脑并安装到「受信任的根证书颁发机构」（当前用户即可），例如：
   ```powershell
   certutil -user -addstore -f Root .\snowrush-local-ca.crt
   ```
   然后重启浏览器。根证书也由 `https://<房主局域网IP>:8443/snowrush-local-ca.crt` 提供。
3. **房主建房**：房主在 `https://localhost:8443/` 输入昵称，选圈数/调校，点「创建房间」。候场区展示 6 位房间码、邀请链接和二维码，邀请地址会自动使用房主的局域网 IP。
4. **玩家用电脑加入**：玩家在自己的电脑浏览器打开 `https://<房主局域网IP>:8443/game/arena/index.html?room=CODE`（扫描房主电脑上的邀请二维码或手动输入房间码亦可），输入昵称加入。每台电脑候场时自动预热 3D 引擎。
5. **各自绑定手机手柄（可选）**：每台电脑候场区的「本机手机体感手柄」栏点击「绑定手机手柄」，出现**该电脑专属**的 4 位配对码和二维码。用手机系统相机/Chrome/Edge/Safari 扫码会先打开明文 HTTP 首次连接引导页（`http://<电脑热点IP>:8088/controller/setup`）：下载公开根证书 `snowrush-local-ca.crt`，在手机系统设置中把它安装为 **CA 证书**并信任，再点「已安装，打开体感手柄」进入 HTTPS `/controller`，启用体感并允许动作与方向访问。证书只需安装一次；配对码在二维码的 `#` 片段里，不会进入明文 HTTP 请求。手机屏只有陀螺仪姿态、速度/护盾小读数和推进/刹车/漂移按钮，不会加载赛道或显示任何游戏画面。每台电脑的手机只操作该电脑的飞船，刷新配对码会使旧码/旧手柄失效。
6. **准备并发车**：所有在线电脑预热完成后各自点「准备」；≥2 台电脑在线且全员就绪后，房主点「开始比赛」。服务器统一下发 GO 时间戳，每台电脑以 3、2、1 同步放行；服务器还广播各电脑的发车格位姿，因此倒计时时每台电脑已经渲染 1 艘本地飞船 + N−1 艘对手飞船。
7. **比赛与结算**：每台电脑的相机、HUD、名次、右上角固定地图与 3D 场景都只在本机屏幕。完赛/护盾耗尽/断线判负后出最终排名；房主可「再来一局」，所有人回到原房间重新准备；房主离开则自动迁移给下一位在线玩家。

### 操作

- **电脑键盘（始终可用）**：`W/↑` 推进，`S/↓` 刹车，`A/D` 或 `←/→` 转向，按住 `Space` 漂移（松开释放蓄能）。HUD 顶栏显示当前是「键盘操控」还是「手机体感手柄」。
- **手机体感手柄**：横屏握持，左右倾斜控制方向；前倾推进、后仰刹车；大按钮为推进/刹车/漂移。电脑的「自动推进」默认开启，轻点 HUD 开关后可完全用手机前倾/推进按钮给油；刹车/后仰始终切断推进。松手/停止传感器帧 450ms 后模拟量自动失效，PC 键盘仍可随时接管转向。手机端只发送白名单 `input` 帧，接收的遥测仅用于速度和撞击振动显示。

### HTTPS 与证书

- 默认 `https://…:8443` 页面 + `wss://…:9443/ws` 网关 + 首次引导 `http://…:8088/controller/setup`。仓库内 `backend/src/main/resources/keystore.p12` 已按本次环境手机热点 WLAN IP `10.43.226.174`、`localhost`、`127.0.0.1`、主机名重签（至 2029-03-28），同一份根证书签发，已信任旧根的设备无需换根。
- 若手机热点或 DHCP 更换了电脑 IP，执行 `pwsh -File backend/scripts/setup-https.ps1` 后重启后端。脚本会优先选择当前默认路由所在接口的 IPv4，不再误选断开的以太网/虚拟网卡；也可用 `-LanIp <新房主IP>` 显式指定。所有电脑/手机仍使用同一份根证书，手机必须信任它并使用系统浏览器，否则陀螺仪会被浏览器禁用。`LAN_SETUP_PORT` 可覆盖首次引导端口（默认 `8088`，设为 `0` 关闭）。
- 仅想用键盘、无证书调试时可显式设 `SSL_ENABLED=false GATEWAY_SSL_ENABLED=false SERVER_PORT=8080 GATEWAY_PORT=9080` 后重启，访问 `http://localhost:8080/`；此时手机体感不可用，不推荐用于正式验收。

## 界面预览（v7.1 真实浏览器验证）

| 电脑联机首页：明确区分电脑画面与手机手柄 | 每台电脑专属的手机体感手柄绑定码 / 二维码 |
|---|---|
| ![v7.1 电脑联机首页](docs/screenshots/v71-pc-home.jpg) | ![v7.1 手柄绑定](docs/screenshots/v71-pc-pair-controller.jpg) |

| 两台电脑候场，房主已绑定手机，选手状态实时同步 | 电脑端实机比赛：本地飞船在赛道行驶（键盘操控） |
|---|---|
| ![v7.1 候场](docs/screenshots/v71-pc-lobby.jpg) | ![v7.1 电脑竞速](docs/screenshots/v71-pc-race.jpg) |

| 手机端仅陀螺仪手柄与仪表，无游戏画面 | 主机电脑视线前方渲染的对手船名牌与彩色定位 |
|---|---|
| ![v7.1 纯体感手柄](docs/screenshots/v71-phone-gyro-controller.jpg) | ![v7.1 对手船可见性](docs/screenshots/v71-host-sees-rival.jpg) |

> 截图来自 Chrome 136 headless 的真实双进程房间，非合成界面。软件 WebGL 下字体/远景清晰度低于硬件 GPU。测试夹具中的浏览器为自动化忽略证书校验；实际第二台电脑请按上文信任本地根证书。详细实现、证据数据与限制见 [v7.1 实现与验证记录](docs/v7.1-pc-arena.md)。旧 `docs/screenshots/v7-*` 与 `docs/v7-party-checkpoints.md` 是已退役的手机渲染版 v7.0 历史证据。

## 技术与协议

### 目录

| 路径 | 角色 |
|---|---|
| `client/public/arena/` | 零构建电脑竞速客户端：首页/候场/本机手柄绑定、引擎宿主、固定地图、HUD、房间网络状态机。Vite `build` 原样复制进 `dist/arena/`。 |
| `client/public/hexgl/` | vendored HexGL r53 + HexRush 场景层：`hexrush-runway.js` 路肩/内嵌边界、`hexrush-roadworks.js` 一体化分流岛、`hexrush-sectors.js` 三检查门与计圈、`hexrush-rivals.js` 3D 对手船、`race-bridge.js` iframe 桥、`Gameplay.js` 同步 GO 与检查点计圈。 |
| `client/src/` | 原账号/单人/排行榜客户端（`/game/index.html`），Vite 同时构建。 |
| `desktop/` | 独立桌面版（Electron 壳，v8.4 + v7.6）：`main.cjs` 主进程/窗口/常显菜单/画质与联机菜单、`server.cjs` 本地静态+离线 API+在线入口、`offline-store.cjs` 离线档案、`online-proxy.cjs` REST 反向代理与 WS 中继、`settings.html` 服务器设置窗口、`pairing.cjs`/`pair-hub.cjs`/`pair-certs.cjs` 离线单机手机体感手柄局域网 HTTPS/WSS 与配对会话、`tests/` 单测、`scripts/` 同步与打包；`out/HexRush-win32-x64/HexRush.exe` 为免安装产物（离线/在线双模式，默认离线）。 |
| `controller/` | 零构建手机陀螺仪手柄页（`/controller`），v7.1 由电脑候场绑定码接入 Arena 通道；旧单人配对码段保持兼容。 |
| `backend/…/arena/` | `ArenaService` 内存房间、计时、白名单位置广播、排位；本机手机手柄码、绑定/解绑、输入/遥测定向转发。 |
| `backend/…/gateway/` | Netty WSS。`role=arena` 电脑玩家；`role=controller` + Arena 码段 `1000–4999` 识别为某台电脑专属手柄，输入只发给绑定座位；旧单人码段 `5000–9999` 仍走原 `PairService`。 |
| `backend/…/game/PairService.java` | 旧 PC/手机单人配对；码段让位给 Arena 后不再与其冲突。 |
| `client/tests/`、`backend/src/test/`、`controller/tests/` | Node/JUnit 自动化回归。 |

### REST

- `POST /api/arena/rooms` `{name,laps,difficulty}`：建房，返回 `player{id,name,color,token,slot,isHost}`、`room`、`wsUrl`、`inviteBaseUrl`（房主用 localhost 时自动替换为局域网 IP）。
- `POST /api/arena/rooms/{code}/join` `{name}`：加入电脑座位。
- `GET /api/arena/rooms/{code}`：房间公开状态。
- **`POST /api/arena/controller-code`** `{room,player,token}`：电脑用自己座位的私有凭证申请本机专属 4 位手机手柄码；返回 `code`、`expiresAt`、`controllerUrl`，HTTPS 模式还返回 `bootstrapUrl`（`http://<热点IP>:8088/controller/setup#code=…&port=8443&ws=…`）。电脑端二维码优先编码 `bootstrapUrl`，手机装好根证书后由引导页打开 `controllerUrl`。二者都不是电脑邀请链接。
- **单机成绩 / 成就 / 商店（v7.2 第二轮）**：`POST /api/scores`（Bearer；单机完赛成绩，返回名次/积分/本场星级/累计与可用星星）、`GET /api/achievements`、`GET /api/shop`、`POST /api/shop/unlock {skinId}`。
- 原有 `/api/auth/*`、`/api/leaderboard`、`/api/best`、`/api/pair` 等单人/账号接口保留。

### WebSocket 消息

- 电脑 `role=arena`：`ping`、`prepared`、`ready`、`start`、`state`、`telemetry`、`finish`、`retire`、`rematch`、`leave`。
- 服务端→电脑：`arena_hello`、`room_state`、`race_started`、`race_live`、`snapshot`、`race_finished`、`controller_status{connected}`、`controller_input{seq,steer,throttle,brake,airbrake,drift}`、`controller_event`、`pong`、`error`。
- `room.players[]` 与快照含 `controllerConnected`，候场名单显示「手机体感手柄已连接」；HUD 顶栏同步显示当前输入来源。
- 手机→服务端（复用原 `/controller` 零改动页面）：`input`（模拟量 30Hz）、`event`、`ping`；服务端→手机：`paired`、`pong`、`race_state`（仅速度/圈/护盾/漂移/撞击小读数）。
- 发车前倒计时：电脑可以上报**仅位姿** `state{x,y,z,yaw,roll}`，服务端只保存位置朝向、强制速度 0/护盾 100/圈 1/检查点 0并在约 15Hz 快照中广播，因此各电脑在倒数时已能看到与参赛电脑数一致的飞船；GO 之前不能推进计时/计圈/检查点。

### 设计边界

- 各电脑本地运行 HexGL 物理并上传遥测，服务端权威管理房间阶段、统一 GO、检查点/圈数校验、完赛排序、断线与重赛。对手船是无碰撞的实时幽灵船，不做服务器权威推挤。
- 房间和手柄配对码在内存中，重启服务后清空；多人房间成绩不写入单人排行榜。单人模式数据和排名不变。
- 轨迹/帧率依赖 HexGL 旧引擎：软件 WebGL 帧率较低时本地模拟可能大幅跳跃；真实 GPU 电脑体验更好。未在实体手机上验证硬件传感器与振动，自动化的手机视角用移动 UA/视口 + 合成方向事件走同一真实陀螺仪映射与 30Hz WebSocket 路径。

## 验证

```powershell
cd F:\snow\SnowRush\client
node --test tests/*.test.mjs                         # v7.5 + 网络修复：客户端全部回归
node node_modules\vite\bin\vite.js build             # Vite 生产构建
node ..\tools\sync-static.mjs                        # 同步 client/dist → backend static

cd F:\snow\SnowRush\backend
mvn test                                             # v7.5 + 网络修复：含成就/商店/飞船与网关续期/热点引导
cd F:\snow\SnowRush\controller
node --test tests/core.test.mjs tests/ws-client.test.mjs tests/racing-mock.test.mjs

# v7.5 独立离线桌面版（Electron 壳）+ v7.6 在线模式
cd E://jingsu//desktop
node --test tests/*.test.mjs                         # 26/26（v8.4 21 项 + v7.6 online-proxy 5 项；wiring/server 断言合并）
npm start                                            # 开发运行（自动先同步 client/dist → app/game；也可单独 npm run sync-game，详见 docs/v7.5-desktop-standalone.md）
npm run package                                      # 产出 out\HexRush-win32-x64\HexRush.exe + SHA-256；离线打包可加 HEXRUSH_ELECTRON_ZIP_DIR
& "C://Users//12895//.workbuddy//binaries//python//envs//default//Scripts//python.exe" E://jingsu//.workbuddy//tools//e2e_desktop.py --packaged   # 离线回归，预期 BAD: []
# v7.6 在线模式：先按 docs/v7.6-desktop-online.md 启动测试后端（HTTP 18080 / 网关 19080 / H2 内存库），另开终端：
& "C://Users//12895//.workbuddy//binaries//python//envs//default//Scripts//python.exe" E://jingsu//.workbuddy//tools//e2e_desktop_online.py --packaged   # 预期 BAD: []
```

v7.3 端到端验收（静态 `client/dist`，真实 Chrome headless 软件 WebGL）：

```powershell
$py = "C:\Users\12895\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
& $py E:\jingsu\.workbuddy\tools\e2e_track_audit.py      # 预期：五座门 lowOnPavement 全 0，BAD: []，page errors: 0
& $py E:\jingsu\.workbuddy\tools\e2e_track_shots.py      # 预期：7 站位 + 7 俯拍截图，page errors: 0（站位含新检查点 0.3948/0.5949/0.9073）
& $py E:\jingsu\.workbuddy\tools\e2e_ships.py            # 预期：五船 geometryMatch、arena 缩略图 naturalWidth===768、BAD: []
& $py E:\jingsu\.workbuddy\tools\e2e_single_lap.py       # 预期：3 个 checkpoint + lap + finish 消息，page errors: 0
& $py E:\jingsu\.workbuddy\tools\e2e_single_app.py       # 预期：完赛结果卡 + POST /api/scores 被调用
```

v7.3 实测结果（本机，最终产物）：`e2e_track_audit.py` 输出 `start / sector-1 / sector-2 / sector-3` 各 `lowVerts 32, lowOnPavement 0`、`finish lowVerts 0`、`BAD: []`；`e2e_ships.py` 中 `fighter` 为 `geometryMatch:true, geoVerts:148, geoFaces:292, mapKey:"none", vertexColors:2, booster:[0,0.64,-1.413]`，其余四船不变，`BAD: []`；`e2e_single_lap.py` 依序触发 3 个 `checkpoint` 与 `lap`/`finish`；`e2e_single_app.py` 完赛结果卡显示「成绩已上传」且 API 日志含 `POST /api/scores`；`e2e_track_shots.py` 7 张站位 + 7 张俯拍图目视三座新检查点门柱均立于路面之外。截图见 `.workbuddy/renders/track/station_*.png`、`aerial_*.png` 与 `.workbuddy/renders/e2e_arena_picker.png`、`e2e_race_fighter.png`；五船联系表见 `design/ship-previews/contact-sheet.png`。

v7.2 第二轮端到端验收（真实 Spring Boot JAR + H2 内存库 + `client/dist`）：

```powershell
# 先启动后端（HTTP 18080，H2 内存库）
$env:SSL_ENABLED='false'; $env:GATEWAY_SSL_ENABLED='false'; $env:SERVER_PORT='18080'; $env:GATEWAY_PORT='19080'
$env:DB_URL='jdbc:h2:mem:e2e;MODE=MySQL;DB_CLOSE_DELAY=-1'; $env:DB_USER='sa'; $env:DB_PASSWORD=''
java -jar backend\target\snowrush-backend-0.1.0.jar --spring.profiles.active=h2,dev
# 另开终端：
& "C:\Users\12895\.workbuddy\binaries\python\envs\default\Scripts\python.exe" E:\jingsu\.workbuddy\tools\e2e_single_fullstack.py
# 预期：POST /api/scores -> 200；3★ 入账；兑换 Overtone 后钱包 ★ 2 / 9；Ship03 按钮禁用「星星不足（还差 1 ★）」；page/console errors 为空
& "C:\Users\12895\.workbuddy\binaries\python\envs\default\Scripts\python.exe" E:\jingsu\.workbuddy\tools\e2e_track_audit.py   # 预期 BAD: []
```

v7.2 五船端到端验收（Playwright + 本机 Chrome headless 软件 WebGL，静态目录 `client/dist`）：

```powershell
# 需已安装 playwright 的 Python 环境
& "C:\Users\12895\.workbuddy\binaries\python\envs\default\Scripts\python.exe" E:\jingsu\.workbuddy\tools\e2e_ships.py
# 预期：arena ship cards: 5；五船 renderState 全部 webglInit/webglActive/rowsMatchGeometry/bounding 为真；
#       rivals 5 个 holder 船体与材质按 shipId 对应，换船后 holder 重建；无 PAGEERROR；BAD: []。
```

v7.2 实测结果（本机，最终产物）：联机首页 5 张卡片与 288×288 缩略图加载成功，点击第 3 张后 `localStorage['hexrush.arena.ship'] === 'xstarfighter'`；`race.html?arena=1` 中依次以 `feisar / overtone / xstarfighter / fighter / ship03` 开局，本地船几何体逐把与 `lib.get('geometries','ship.<id>')` 相同、`vertexColors/贴图/Aero Kit 隐藏/推进器锚点` 均符合配置，r53 渲染状态为 `groups=1, rows=1, rowsMatchGeometry=true, bounding=true`；同一局内注入 5 个不同 `shipId` 的对手，渲染正常且中途改 `shipId` 后 holder 成功重建；另以 `shipId:'ship03'` 直接冷启动 `boot` → `start`，首帧即渲染 ship03 且 Aero Kit 隐藏；全程无运行期异常。截图见 `.workbuddy/renders/e2e_arena_picker.png`、`e2e_race_<id>.png`、`e2e_race_rivals*.png`、`e2e_boot_ship03.png`。

v7.1 在 Chrome136 headless、真实 Spring Boot(H2,dev)+Netty、三独立 Chrome 进程（房主电脑/访客电脑/Android 移动模拟）中验证：

- 房主电脑用 localhost 建房，返回 LAN 邀请 `https://10.13.32.176:8443/game/arena/index.html?room=…`；访客电脑用该地址真实加入，两端各自完成引擎预热、准备、服务器同步发车。未参与输入时两台电脑无人转向都会驶离赛道并 DNF，这是正常物理结果；独立输入响应及静止地图移动在专门的受控运行中测得。
- **飞船数与画面**：`race_started` 后倒计时阶段两台电脑 `__hexRushFrame.snapshot().rivals === 1`、`livePlayers.length === 2`、地图 2 艘；实际引擎 `components.arena.rivals.holders` 各包含 1 个可见对手，顶点 832 / 面 1676，修复后使用不依赖灯光的 `MeshBasicMaterial` 并关闭错误视锥剔除。桌面截图确认主机前方出现「访客星尘」对手名牌与对应船体/定位标记。受控运行中两端同时行驶时各端本地和对手坐标均在赛道发车段。
- **固定地图**：比赛中主机本地 telemetry 从发车格行驶 >500 世界单位，而地图布局/路线点不变；同一时刻地图同时含本地高亮标记和对手暗色圆点。
- **输入归属**：主机电脑在候场绑定手机码后，手机页 `canvas/iframe` 数量为 0，仅显示控件；手机合成右倾 `steer≈0.8455`、30Hz 发送，仅主机 `controls.analog` 收到；主机推进到 361 km/h、护盾100、仍在 racing 时航向从 0 变为 -0.136、横滚 +0.030；同一时刻访客电脑手机模拟量 null。访客用电脑键盘 `A`：仅访客收到 steer=-1，在 348 km/h 时航向 0→+0.234、横滚 -0.081，主机输入未被抢占。两路输入各归本机，地图和 3D 中同步为各自飞船。
- 手机误开电脑房间邀请链接会在加载应用前跳转到 `/controller/index.html`，不创建游戏 iframe，不显示游戏 UI；必须到电脑候场区领取本机专属手柄码。
- 真实手机仪表回传：主机 `telemetry` → 绑定手机收到 `race_state`（racing、速度、护盾）；手机没有全场景画面。
- 单人入口 `/game/index.html` 在最终构建上正常加载登录界面且 `/api/leaderboard?mode=sprint` 返回 200；自动化见 [v7.1 记录](docs/v7.1-pc-arena.md)。

### 重新签发证书（IP 变化时）

```powershell
pwsh -File F:\snow\SnowRush\backend\scripts\setup-https.ps1 -LanIp 10.13.32.176
# 重启后端；根证书不变时，已信任它的电脑/手机无需重新安装
```

## 历史与许可

- v7.1 保留 v6/v7 的加宽赛道、MAGLEAP 飞坡、三检查点计圈、Sculta 场景、原始账号/排行榜/单人竞速与旧单人手机配对。旧版 v7.0 把手机当独立游戏终端的实现仅留 Git 历史与历史文档，不再是当前行为。
- 上游 HexGL 为 MIT / CC-BY-NC；内置 `qrcode-generator 2.0.4` 为 MIT（[NOTICE](client/public/arena/js/vendor/NOTICE.txt)）。完整来源见 [第三方声明](docs/third-party-notices.md)。仅用于课程/演示，不用于商业发布。

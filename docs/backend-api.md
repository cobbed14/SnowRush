# HexRush 后端 API 与竞速数据契约

所有 `/api/**` JSON 接口由 Spring Boot 提供；`h2`、`h2,dev` 与生产默认都监听 8443 HTTPS（配套 WSS 9443）。除注册/登录/排行榜外需 `Authorization: Bearer <JWT>`。错误响应由 `GlobalExceptionHandler` 返回非 2xx 与可读 `message`。本地开发证书与手机信任步骤见根 README。

## 鉴权（原有接口保持不变）

| 方法 | 路径 | 请求 | 响应要点 |
|---|---|---|---|
| POST | `/api/auth/register` | `{username,password,nickname?}` | `{token,user:{id,username,nickname,points}}` |
| POST | `/api/auth/login` | `{username,password}` | 同上 |
| GET | `/api/me` | Bearer | 当前用户资料与车队积分 |

## 配对

`POST /api/pair`（Bearer）→ `{code:"1234", controllerUrl:"https://<PC-LAN-IP>:8443/controller?code=1234&ws=wss%3A%2F%2F<PC-LAN-IP>%3A9443%2Fws", expiresAt:<epochMs>}`。码 4 位数字、10 分钟有效；`controllerUrl` 重定向保留 `code/ws` 查询串。

URL 生成规则（`PairService.controllerUrl`）：

- 主机优先 `snowrush.gateway.public-host` / `GATEWAY_PUBLIC_HOST`；否则如果 PC 请求 Host 本身就是私网 IPv4 则沿用；否则自动枚举局域网 IPv4（排除 loopback/link-local/点对点 VPN，优先 Wi-Fi、以太网及 192.168/10/172.16 私网，虚拟网卡降权）。**绝不把 localhost/127.0.0.1 写进给手机的 URL**（除非实在没有其他地址，此时前端显示警告）。
- HTTPS 主站且 LAN 入口关闭（默认 `lan-http-port=0`、`lan-ws-port=0`）：页面 `https://<LAN>:8443/...`，`ws=wss://<LAN>:9443/ws`。这是默认配置，也是手机浏览器开放陀螺仪所需的安全上下文；手机必须信任后端证书。
- 仅当显式同时设置正的 `snowrush.pair.lan-http-port` 与 `lan-ws-port` 时，才回到旧的明文兼容模式（`LanControllerIngressConfig` 添加 HTTP connector/filter，`GatewayServer` 额外绑定明文 WS）。该模式给微信内置浏览器用，但 HTTP 页面本身不能使用陀螺仪。
- 环境变量：`LAN_HTTP_PORT`、`LAN_WS_PORT`（默认均 0）、`GATEWAY_PUBLIC_HOST`。

## 竞速成绩

只存已完赛记录。`race_record` 表：

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | BIGINT PK auto | 记录 ID |
| `user_id` | BIGINT FK user | 车手 |
| `mode` | VARCHAR(16) | `sprint` / `circuit` / `grandprix` |
| `total_ms` | BIGINT | 完赛总用时（毫秒，GO 起至冲线） |
| `best_lap_ms` | BIGINT | 最快单圈（毫秒） |
| `laps` | INT | 服务端按赛制写入：1/3/3 |
| `top_speed_kph` | INT | HexGL HUD 极速（游戏内速度单位，100 = HUD 1） |
| `boost_count` | INT | 进入氮气带/加速触发次数 |
| `collisions` | INT | 碰撞事件计数（从非碰撞到碰撞的上升沿） |
| `created_at` | DATETIME | 入库时间 |

旧 `game_record`（score/time_ms/distance_m/coins）不再读写。H2 文件库首次运行会 `CREATE TABLE IF NOT EXISTS race_record`，不会修改或删除旧表。

### 校验与积分（`GameService`）

`submitScore(user, mode, totalMs, bestLapMs, topSpeedKph, boostCount, collisions)`：

- `mode` 必须属于 `MODES`；否则 400「非法竞速赛制」。
- `totalMs ∈ [5000, 3600000]`，仅完赛；`bestLapMs ∈ [2000, totalMs]`；`bestLapMs * laps <= totalMs`；`topSpeedKph ∈ [1,2000]`；`boostCount ∈ [0,10000]`；`collisions ∈ [0,100000]`。
- `score` 字段不再接受；旧 `time/endless/slalom` 模式与缺字段请求被拒绝，不写记录不扣/加分。
- `pointsAwarded = clamp(basePoints + floor((parMs-totalMs)/1000)*pointsPerSecond, basePoints/2, basePoints+500) - min(200,collisions*collisionPenalty)`，最低 0。

| mode | laps | parMs | basePoints | pointsPerSecond | collisionPenalty |
|---|---:|---:|---:|---:|---:|
| sprint | 1 | 80000 | 150 | 2 | 5 |
| circuit | 3 | 240000 | 350 | 1 | 5 |
| grandprix | 3 | 240000 | 500 | 1 | 8 |

积分经 `UserRepository.addPoints` 累加到 `user.points`，同一局重传可能重复计分（演示限制）。

### REST 查询

**`GET /api/leaderboard?track=neon&mode=sprint&limit=20`**（公开，v9.1）：排行榜按「赛道 × 赛制」独立。`track` 取 `aurora|magma|neon|cryo|solar`，缺省/空白回退 `aurora`，非法值 → 400「非法赛道: …」；`mode` 缺省 `circuit`，非法 → 400；`limit` 夹在 1..100。每个用户只返回该赛道该赛制下的个人最佳一行，总用时升序、同成绩最快圈优先、再按 id。示例行（v9.1 起含 `track`）：

```json
{
  "id": 12, "userId": 7, "username": "racer_01", "nickname": "车手一号",
  "track": "neon", "mode": "sprint", "totalMs": 103000, "bestLapMs": 103000, "laps": 1,
  "topSpeedKph": 946, "boostCount": 4, "collisions": 2, "createdAt": "2026-12-25T09:03:16"
}
```

**`GET /api/best?track=neon&mode=sprint`**（Bearer）：按赛道 × 赛制返回个人最佳；有记录 `{track,mode,best:<totalMs>,bestLapMs,laps}`，没有记录 `{track,mode,best:null,bestLapMs:null,laps:<赛制圈数>}`（缺省 `track=aurora`、`mode=circuit`）。

**`GET /api/me/records?track=&mode=&limit=20`**（Bearer）：当前用户最近提交的 `RaceRecord` 数组（按 id 倒序，`limit` 夹 1..100）；`track`/`mode` 为空白表示不过滤，带 `track` 时只返回该赛道。

## WebSocket 竞速成绩

玩家连接 `ws(s)://host:9443/ws?role=player&token=<JWT>&code=<码>`。仅玩家可发 `score`（v9.1 起带 `track`，缺省回退 `aurora`）：

```json
{
  "type": "score", "track": "neon", "mode": "circuit", "laps": 3,
  "totalMs": 195000, "bestLapMs": 63000, "topSpeedKph": 946,
  "boostCount": 4, "collisions": 2
}
```

`laps` 即使客户端提供也不采用；Gateway 解析为 `track,mode,totalMs,bestLapMs,topSpeedKph,boostCount,collisions` 调 `GameService`。成功 ack：

```json
{
  "type": "score_ack", "track": "neon", "mode": "circuit", "recordId": 12,
  "best": 195000, "bestTotalMs": 195000, "bestLapMs": 63000, "rank": 1, "pointsAwarded": 365
}
```

`best` 保留为总用时别名，`bestTotalMs` 为显式字段；`rank` 为**该赛道该赛制**当前个人最佳榜名次（1 起）。任何 ApiException/解析错误返回 `{type:"error",message:"..."}`，客户端可在结算页重传。

## 管理端

`/admin/records` 支持 `mode` 与 `userId` 筛选，模板展示 new fields。`/admin/users/{id}` 最近对局显示赛制、总用时、最快圈、圈数、极速、氮气带、碰撞、时间。管理端登录/积分调整/封禁/公告逻辑保留不变。

## v7.2 新增：单机成绩 REST 提交、成就星星与皮肤商店

### `POST /api/scores`（Bearer）

单机完赛成绩提交：登录态即可，不再依赖手机配对或 WebSocket 网关在线。请求体为 ScoreSubmission 契约（`laps` 可带但不采信，圈数由服务端按赛制确定；`track` 缺省/空白回退 `aurora`，非法值 → 400）：

```json
{ "track": "neon", "mode": "sprint", "laps": 1, "totalMs": 103000, "bestLapMs": 103000, "topSpeedKph": 700, "boostCount": 2, "collisions": 1 }
```

校验、入库、积分、个人最佳、名次与 WS `score` 消息完全一致（同一 `GameService.submitScore`）。成功响应（v9.1 起带 `track`/`mode`）：

```json
{
  "ok": true, "recordId": 31, "track": "neon", "mode": "sprint",
  "stars": 3, "starsTotal": 3, "balanceStars": 3, "pointsAwarded": 150,
  "best": 103000, "bestTotalMs": 103000, "bestLapMs": 103000, "rank": 1
}
```

- `stars`：本场（track, mode）用时对应星级（0–3，含边界）；`starsTotal`：五个赛道累计已获得星星；`balanceStars`：可用余额（已获得 − 已兑换花费）。
- 错误：缺字段/非整数 → 400「`totalMs 须为整数`」等；非法赛道/赛制 → 400；无 token 或 token 无效/过期 → 401（`AuthService.requireUser` 已把 JWT 解析异常统一转为 401「登录已失效，请重新登录」，不再 500）。
- WebSocket `score_ack` 同步追加 `track`、`mode`、`stars`、`starsTotal`、`balanceStars` 等字段。

### 成就星星（`AchievementService.STAR_RULES`，v9.1 赛道层级）

星星机制从「3 个赛制」迁移到「5 赛道 × 3 赛制」：每个赛道独立拥有单圈冲刺 `sprint`、三圈正赛 `circuit`、极速大奖赛 `grandprix` 三种模式，每种模式按**该赛道该赛制的个人最佳完赛总用时**评 0–3 星：`totalMs ≤ 3★ 阈值得 3 星，≤ 2★ 得 2 星，≤ 1★ 得 1 星，更慢 0 星`（边界含等号）。星星不单独落库，由 `race_record`（按 `track, mode` 取个人最佳）派生，成绩变快只加星、不重复累计；每赛道满星 9★，五条赛道总产出 **45★**（固定，不再读取 `TRACK_COUNT` 配置）。

| track | mode | 1★（≤ ms） | 2★（≤ ms） | 3★（≤ ms） |
|---|---|---:|---:|---:|
| aurora | sprint | 115,000 | 100,000 | 91,000 |
| aurora | circuit | 345,000 | 298,000 | 270,000 |
| aurora | grandprix | 336,000 | 293,000 | 265,000 |
| magma | sprint | 105,000 | 91,000 | 83,000 |
| magma | circuit | 317,000 | 274,000 | 248,000 |
| magma | grandprix | 309,000 | 269,000 | 243,000 |
| neon | sprint | 132,000 | 115,000 | 104,000 |
| neon | circuit | 397,000 | 343,000 | 310,000 |
| neon | grandprix | 387,000 | 337,000 | 305,000 |
| cryo | sprint | 113,000 | 99,000 | 90,000 |
| cryo | circuit | 341,000 | 295,000 | 267,000 |
| cryo | grandprix | 332,000 | 290,000 | 262,000 |
| solar | sprint | 102,000 | 89,000 | 81,000 |
| solar | circuit | 308,000 | 266,000 | 241,000 |
| solar | grandprix | 300,000 | 262,000 | 237,000 |

### 皮肤商店（v9.1 固定总价）

- 星星总产出固定为 **45★ = 5 赛道 × 9★**（`trackCount=5`、`maxStarsPerTrack=9`）。
- 飞艇兑换价格固定为 `feisar` 0（免费默认拥有，不可兑换）、`overtone` **4★**、`xstarfighter` **8★**、`fighter` **13★**、`ship03` **19★**：逐艘严格递增，收费合计 44★，相对 45★ 总产出恒留 1★ 余量。离线桌面版（`desktop/offline-store.cjs`）与后端使用同一张表与同一错误码/文案。

| 方法 | 路径 | 请求 | 响应要点 |
|---|---|---|---|
| GET | `/api/achievements` | Bearer | `{trackCount:5,maxStarsPerTrack:9,totalStars:45,earnedStars,spentStars,balanceStars,tracks:[{track,name,nameZh,maxStars,earnedStars,modes:[{track,mode,label,stars,bestTotalMs,oneStarMs,twoStarMs,threeStarMs}]}],modes:[15 条扁平进度，含 track],skins:[{id,name,price,free,owned}]}` |
| GET | `/api/shop` | Bearer | 同上结构（进度快照） |
| POST | `/api/shop/unlock` | `{skinId}` + Bearer | `{ok:true,skinId,name,price,progress:<同上结构>}`；免费皮肤 400、未知皮肤 404、已拥有 409、余额不足 400「星星不足：兑换 X 需要 N ★，当前可用 M ★」 |

### 表 `user_skin`（`db/schema.sql` 幂等新增）

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | BIGINT PK auto | 记录 ID |
| `user_id` | BIGINT FK user | 车手 |
| `skin_id` | VARCHAR(32) | 皮肤 id（与飞船目录一致） |
| `price_paid` | INT | 兑换时支付星星（已花费星星 = 该列之和） |
| `created_at` / `updated_at` | DATETIME | 默认 `CURRENT_TIMESTAMP` |

唯一键 `uk_user_skin (user_id, skin_id)` 兜底并发重复兑换；索引 `idx_user_skin_user (user_id)`。迁移方式：`schema.sql` 使用 `CREATE TABLE IF NOT EXISTS`，重启后端自动建表（生产若用 Flyway 则新增 `V…__user_skin.sql` 同内容迁移；回滚 `DROP TABLE user_skin` 不影响其它表）。

## v9.1 数据库迁移：`race_record.track`

- `db/schema.sql` 的 `race_record` 新增 `track VARCHAR(16) NOT NULL DEFAULT 'aurora'`，并新增三条复合索引：`idx_race_track_mode_total (track, mode, total_ms)`、`idx_race_track_mode_lap (track, mode, best_lap_ms)`、`idx_race_user_track_mode (user_id, track, mode)`。
- 已有数据库（v9.0 及更早的库）由 `SchemaUpgrader`（Spring `ApplicationRunner`，启动时幂等执行）升级：检测到缺列即 `ALTER TABLE race_record ADD COLUMN track VARCHAR(16) NOT NULL DEFAULT 'aurora'`，旧记录自动归入 `aurora`；再通过 `DatabaseMetaData.getIndexInfo` + `CREATE INDEX`（已存在则忽略）补齐索引。重复启动无副作用。
- 生产（不使用自动升级）手工迁移 SQL 与回滚：

```sql
-- 上线前备份：mysqldump --single-transaction --routines --triggers hexrush > hexrush_pre_v91.sql
ALTER TABLE race_record ADD COLUMN track VARCHAR(16) NOT NULL DEFAULT 'aurora' AFTER user_id;
UPDATE race_record SET track = 'aurora' WHERE track IS NULL OR track = '';
CREATE INDEX idx_race_track_mode_total ON race_record (track, mode, total_ms);
CREATE INDEX idx_race_track_mode_lap ON race_record (track, mode, best_lap_ms);
CREATE INDEX idx_race_user_track_mode ON race_record (user_id, track, mode);
-- 回滚（旧版本代码不读取 track 列，可只删索引后保留列，或彻底回退）：
DROP INDEX idx_race_user_track_mode ON race_record;
DROP INDEX idx_race_track_mode_lap ON race_record;
DROP INDEX idx_race_track_mode_total ON race_record;
ALTER TABLE race_record DROP COLUMN track;
```

- 回滚前需先回滚应用 jar；`user_skin` 表与旧版本兼容，无需回滚。离线桌面档案由 `desktop/offline-store.cjs` 的 `loadDb()` 自动迁移（`version` 3：无 `track` 的成绩归入 `aurora`，新增 `purchases` 兑换记录数组；旧版“离线全舰开放”取消，统一按 0/4/8/13/19★ 兑换）。

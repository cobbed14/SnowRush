# 桌面版启动黑屏（空窗约 1 分钟）排查与修复 · v9.0.1

## 1. 现象

双击 `HexRush-win32-x64/HexRush.exe` 后，窗口立即出现（标题「HexRush 极速光轨 · 开源竞速联赛」+ 菜单栏），但内容区只有 `#050b16` 深色背景，约 63 秒后才显示登录页 / 维修区大厅。

用 Playwright 连接调试端口对同一份档案计时复现（修复前）：

| 时间 | 事件 |
|---:|---|
| 0.19 s | `[hexrush-desktop] server: http://127.0.0.1:17861 (mode: online -> https://10.43.226.174:8443, …)` |
| 0.78 s | 页面 `document.readyState = complete`，`body.innerText ≈ 0`（HTML 仅 907 字节，前端尚未渲染任何界面） |
| 21.45 s | `[hexrush-online] 代理失败 GET /api/leaderboard: ETIMEDOUT` ×3 |
| 42.49 s | `[hexrush-online] 代理失败 GET /api/best: ETIMEDOUT` ×3 |
| 63.54 s | `[hexrush-online] 代理失败 GET /api/shop /achievements: ETIMEDOUT` |
| 63.66 s | 页面首次出现正文（`body.innerText` 2241 字节）→ 登录页 |

## 2. 根因

1. **旧档案停留在不可达的在线模式**：`%APPDATA%/hexrush-desktop/settings.json` 为 `mode: "online"`、`serverUrl: "https://10.43.226.174:8443"`（旧局域网地址），且本地存有在线登录态（`snow_rush_token@online:*` / `snow_rush_user@online:*`）。
2. **前端首屏串行等待只读接口**：`client/src/main.js` 的 `_enterLobby()` 在渲染大厅之前先 `await` 数据；旧实现每个模式「先 `await` 排行榜、再 `await` 个人最佳」（同一回调内顺序），三个模式之后再 `await` 成就 + 商店 → 共 4 轮串行。
3. **在线代理超时不含 TCP 连接阶段**：`desktop/online-proxy.cjs` 只用 `req.setTimeout(10000)`，它是 socket 建立后的空闲超时；连接不可达地址时 TCP SYN 挂起，要等操作系统 TCP 超时（实测每轮约 21 秒）。4 轮 ≈ 63 秒，期间页面 body 为空 → 看起来就是黑屏。
4. **次生问题（端口冲突）**：`desktop/main.cjs` 的 `startLocalServer()` 从 17861 起顺延扫描，但没有避开手机手柄 pairing 固定占用的 17862（HTTPS）/ 17863（首次引导）。当 17861 被占用（第二个实例或其它程序）时，页面被指到 17862 的 TLS 服务上挂起，同样是空白页。

## 3. 修复

| 文件 | 改动 |
|---|---|
| `desktop/main.cjs` | 新增 `resolveOnlineState()`：`buildOnlineState()` 之后对在线服务器 `proxy.probe()`（`probeTimeoutMs: 2500`）；失败即关闭代理并返回 `{proxy:null, error:"联机服务器不可达：…"}` → `runtime.mode='offline'`、启动离线 pairing、登录页提示「离线模式 · 联机配置未生效」。`boot()` 与 `restartRuntime()` 均改用该函数；`settings.mode` 不入改，下次启动/菜单「切换为在线模式」会重新探测。 |
| `desktop/main.cjs` | `startLocalServer()` 候选端口过滤 `DEFAULT_PAIR_HTTPS_PORT` / `DEFAULT_PAIR_SETUP_PORT`（17862 / 17863）。 |
| `desktop/online-proxy.cjs` | `requestUpstream()` 增加覆盖连接阶段的总超时定时器（到点 `req.destroy(ETIMEDOUT)`，成功/失败时 `clearTimeout`）。 |
| `client/src/main.js` | 有 token 时 `start()` 与退出比赛回大厅路径先 `this.ui.showBooting()`；`_enterLobby()` 中排行榜与个人最佳改为同一 `Promise.all` 并行，两批只读请求分别用 `withinBootTimeout(..., LOBBY_BOOT_TIMEOUT_MS=2500)` 限时，超时先按空数据渲染大厅（迟到的响应不再阻塞首屏）。 |
| `client/src/ui/ui.js`、`client/src/styles.css` | 新增 `showBooting()` 启动过渡画面（`.boot-screen / .boot-card / .boot-bar / hr-boot-slide`）。 |

## 4. 验证

- 打包后，用**真实默认档案**（含旧的 online 设置）冷启动：
  - `2.69 s` `[hexrush-desktop] 联机服务器不可达，已降级为离线模式：联机服务器响应超时，请检查网络或稍后重试`
  - `2.71 s` `server: http://127.0.0.1:17861 (mode: offline, …)`
  - `3.02 s` `content 1280x720`
  - 8 秒截图：已登录（用户 111）的离线维修区大厅，五张赛道卡完整显示。
- 占住 17861 端口后启动全新档案：`server: http://127.0.0.1:17864 (mode: offline)`（跳过 17862/17863），登录页正常渲染。
- 自动化测试：
  - `cd client && npm test` → 76/76（新增 `tests/boot-resilience.test.mjs`）
  - `cd desktop && npm test` → 29/29（新增 `tests/boot-resilience.test.mjs`：接线静态断言；黑洞上游 400 ms 探测在窗口内返回 `ETIMEDOUT`；正常上游 probe 仍成功）
- 产物：`desktop/out/HexRush-win32-x64/HexRush.exe`，SHA-256 `44ef8b564d9efae80ab0b05469ad2bdcce18dda7f2a10bd0b555d70b534d716f`（`desktop/out/HexRush-0.2.0-win32-x64.sha256`）。

## 5. 用户侧说明

- 修复后即使旧档案指向已失效的联机地址，启动也会在约 3 秒内进入离线维修区；登录页会提示「离线模式 · 联机配置未生效：联机服务器不可达：…」。要恢复联机：菜单「联机 → 服务器设置…」填写当前可用的后端地址。
- 重新打包桌面版的离线方式：`cd desktop && HEXRUSH_ELECTRON_ZIP_DIR=<本机 electron-v45.8.2-win32-x64.zip 所在目录> npm run package`。

# HexRush 手机竞速手柄（协议 v3 · v6 历史入口）

> **v7 更新**：主版本手机不再只是 PC 的手柄，而是在 `/game/arena/index.html` 直接运行完整 3D 游戏并与好友手机同场联机。源码在 `client/public/arena/`，说明见根 [README](../README.md) 与 [docs/v7-party-checkpoints.md](../docs/v7-party-checkpoints.md)。本目录的陀螺仪手柄保留给旧 `/game/index.html` 单人 PC 模式，59 项控制器测试通过。

纯静态 HTML/CSS/JS、无构建与运行时依赖。手机浏览器与 PC 扫码配对后，经 Netty 网关以 30Hz 发送竞速输入；同时接收 PC 下行的 `race_state`，显示速度 / 圈数 / 护盾 / 漂移充能，并在真实碰撞时调用振动 API。

**手机端只使用陀螺仪体感控制方向，不提供虚拟摇杆**：左右倾角 → `steer`，前倾 → `throttle`，后仰 → `brake`；屏幕上的 GYRO LINK 姿态仪是纯展示，不接收触摸。若浏览器没有 `DeviceOrientationEvent`、权限被拒绝或收不到传感器样本，页面会明确提示，可改用系统浏览器或 PC 键盘，不会偷偷降级为摇杆。

## 仅手柄页生效的横屏保护（v3.0.2）

不修改手机系统的自动旋转/方向锁定设置，也不需要预先关闭系统自动旋转。只有在本手柄页点「启用体感并开始」进入实际操控、且页面在前台可见时才接管横屏：

1. 点击手势内同步请求全屏，全屏成功后再调用 `screen.orientation.lock('landscape')`；失败短暂重试一次。支持原生 Screen Orientation API 的浏览器（Android Chrome / Edge 等）会由浏览器把整个页面锁为横屏。
2. 浏览器不支持或拒绝原生锁（如 iOS Safari、部分内置浏览器）且物理视口变回竖屏时，页面自动给 `<html>` 加 `hr-page-landscape`：用 CSS 将手柄界面顺时针旋转 90° 并按逻辑横屏重新排版（容器查询单位 `cqw/cqh`），竖屏提示遮罩在此期间隐藏；同时把体感投影使用的屏幕角度虚拟加 90°，保证左右转向/前后俯仰不错位。
3. 切到后台、锁屏、切换其他 App、关闭或离开页面时立即释放原生方向锁（`screen.orientation.unlock()`）并移除页面内旋转 class；回到手柄页时若操控仍在则重新尝试原生锁（浏览器要求用户手势时会先由页面内旋转兜底，并在下一次真实触摸补原生锁）。其他网页/App 与系统方向设置完全不受影响。

页面调试钩子 `window.__controller.getSnapshot().landscapeGuard` 会返回当前模式（`native` / `page-css` / `none`）、物理与虚拟角度、视口是否竖屏等，便于真机排查。

## 运行

正式：启动后端后用手机相机或微信扫描 PC 大厅二维码。二维码是后端生成的 LAN URL，并显式携带 `ws` 网关。无覆盖时从页面主机名推导 `ws(s)://<hostname>:9443/ws`。

独立 mock（不依赖后端，配对码 1234）：

```bash
npm run serve          # HTTP 8080 + ws 同端口，打开 http://127.0.0.1:8080/controller/?code=1234&ws=same
npm run serve:https    # 使用 certs 下开发证书
npm test               # core + ws/重连 + 真实 TCP/RFC6455 mock 网关，共 59 个测试
```

`config.js` 的 `wsBase`、`inputHz` 可调；URL `?ws=ws://IP:19443/ws` 可覆盖网关。`?input=touch|keyboard` 可强制输入方式，`?autostart=1` 跳过首次引导，`?debug=1` 显示桌面调试滑块与实时输入日志。

## 手机提示“浏览器不能使用陀螺仪传感器”怎么办

先看页面告警区分原因。新版页面会在引导卡片和顶部横幅明确区分 `HTTP 不是安全上下文`、`权限被拒绝`、`浏览器没有 DeviceOrientationEvent`、`等待不到传感器数据`。

1. **地址是 `http://...` → 请改用后端最新默认的 `https://<电脑IP>:8443/controller?code=...&ws=wss://<电脑IP>:9443/ws`。** 后端现已默认纯 HTTPS/WSS，配对二维码不再返回 HTTP 地址；旧标签页/旧书签仍可能是 HTTP，关闭后重新扫码。Chrome / Safari 只在安全上下文开放方向传感器，`localhost` 例外但手机访问电脑 IP 不属于例外。必须让手机安装并信任 `snowrush-local-ca.crt`（Android：安装 CA 证书；iOS：安装描述文件后在“设置→通用→关于本机→证书信任设置”打开完全信任）。仅点证书警告“继续访问”在部分浏览器仍会禁传感器。
2. **不要用微信内置浏览器、QQ 内置浏览器或厂商“极速模式”。** 即使地址是 HTTPS，内置 WebView 也可能不派发方向事件或没有权限弹窗。请点右上角菜单“在浏览器打开”，使用 Android Chrome / Edge 或 iOS Safari。微信扫码只是入口，真正运行手柄建议在系统浏览器中完成。
3. **iOS Safari 权限**：必须点页面上的“启用体感并开始”按钮，并在系统弹窗选择允许“动作与方向”访问；不是先点开始再手动打开设置。若误点拒绝，到 iOS 设置→Safari→动作与方向访问 打开，或清除该站点设置后重试。不要开启“私密浏览/锁定模式”。
4. **Android Chrome**：点地址栏锁形图标→权限→允许“动作与传感器/体感”；关闭“无痕模式”、Brave 严格指纹保护、Firefox 隐私增强等会阻止传感器的模式。若仍用旧的 HTTP 调试页，`chrome://flags/#unsafely-treat-insecure-origin-as-secure` 只能作为临时绕过；最新默认 HTTPS 不需要也不建议使用该 flag。
5. **还是完全无数据**：先用手机自带的指南针/水平仪或其它 HTTPS 传感器测试页确认硬件正常；部分平板/模拟器/chromebook 无陀螺仪。PC 键盘仍可完成比赛。若要长期在微信内稳定使用，需要 Capacitor/原生 WebView 封装并桥接原生传感器，网页本身无法绕过浏览器的安全上下文限制。

后端 v3.1 起默认只监听 `8443 https` 与 `9443 wss`，`LAN_HTTP_PORT`、`LAN_WS_PORT` 默认均为 `0`，配对链接直接是 `https://<电脑IP>:8443/controller?...&ws=wss://<电脑IP>:9443/ws`。手机必须信任根证书 `backend/certs/snowrush-local-ca.crt`（HTTPS 地址 `/snowrush-local-ca.crt` 也可下载）。局域网 IP 变化时运行 `pwsh -File backend/scripts/setup-https.ps1` 重新签发；WSS 不能省，否则 HTTPS 页面会拦截混合内容。

## 操控与映射

| 操作 | 手机陀螺仪 + 按钮（横屏） | 桌面键盘（`input=keyboard`） |
|---|---|---|
| 转向 `steer` | 左右倾斜（不需要也不存在摇杆），顶部可重新校准中立位 | A/D 或 ←/→ |
| 推进 `throttle` | 前倾，或按住右侧蓝色「推进」大按钮 | W 或 ↑ |
| 刹车 `brake` | 后仰，或按住左侧橙色「刹车」大按钮 | S 或 ↓ |
| 漂移 `drift` | 按住紫色「漂移」大按钮并保持倾斜方向；松开按钮发出一帧 `drift:0`，由 PC 引擎结算 mini-boost | 按住 Space 并配合 A/D；松开 Space 结束漂移 |
| 空气制动 `airbrake` | 手机页面不暴露（字段兼容保留） | Q=-1 左 / E=+1 右 |
| 暂停 | 顶栏「暂停/继续」→ `toggle-pause` 事件 | P |
| 重开 | 顶栏「重开」→ 二次确认 → `restart` 事件 | R → Enter 确认 |

输入默认值：`steer/airbrake ∈ [-1,1]`（左负右正），`throttle/brake/drift ∈ [0,1]`。体感通过重力向量在屏幕上的投影相对校准中立位计算，带低通、死区、线性量程和屏幕旋转补偿。按钮可多点同时按住；`composeInput` 将推进 / 刹车 / 漂移按钮强制为 1，不会改变当前的倾斜转向量。按钮点击本身不再占用触觉振动，振动只用于 PC 真实碰撞。

## 协议 v3（`window.ControllerCore`，`VERSION 3.0.4`）

```json
{"type":"input","seq":12,"steer":-0.35,"throttle":0.8,"brake":0,"airbrake":0,"drift":1}
```

- 输入仅上述 7 字段；旧的 `tuck/jump/pause` 不再构造，也不会被 mock 网关归一化保留。网关与 mock 都会把 `drift` 钳制到 `0..1`；旧手柄缺省该字段时按 0 处理。
- 暂停 / 恢复：`{"type":"event","event":"toggle-pause"}`；重开：`{"type":"event","event":"restart"}`；v3.0.4 道具键：`{"type":"event","event":"use-item"}`（右侧推进按钮正上方圆形「道具」/键盘 F，离线配对与 Arena 网关白名单均已放行）。
- 下行遥测：PC 玩家发送 `race_state`，网关仅转发给配对的手柄（白名单见 [协议文档](../docs/controller-protocol.md)）。手机 `onServerMessage` 直接处理该消息，不经 `input` 通道。
- 撞击振动：`race_state.impact === true` 时，`createHapticGate` 对同一 `impactId` 去重并做 180ms 最小间隔；轻擦 / 重撞根据 `intensity` 生成不同双脉冲，例如重撞 `[81,36,117]`、“已触发”计数更新，同时全屏边缘闪红。Android Chrome / Edge 的 `navigator.vibrate` 可用；不支持的浏览器（如 iOS Safari）仍显示闪红与遥测，但无法物理振动。
- 心跳：`{"type":"ping","t":毫秒}` / `pong`，5s 周期，20s 无消息判离线；重连退避 1/2/4/5s，配对失败（码过期/错误）不自动重连而提示重试。
- 1s 滑窗统计发送频率（约30Hz）；页面切后台释放 Wake Lock 并松开键盘，回前台恢复连接并重新校准体感。顶部「重开」发送前会松开所有按键，新一局倒计时到达时手机清空撞击去重门控。

## 文件

- `index.html` / `css/controller.css`：暗色竞速 HUD、横屏优先、竖屏提示；顶部配对码 / 状态 / 延迟 / 体感 / 撞击振动 / 常亮状态；GYRO LINK 只读姿态仪、PC 遥测面板、推进 / 刹车 / 漂移三大按钮、键盘替代键帽（含 Space 漂移）、首次引导与确认遮罩。
- `js/core.js`：无 DOM 纯函数（体感映射、输入合成、漂移字段、触觉波形/去重、消息编解码、白名单事件、配对码/地址、退避/延迟）。不再导出摇杆映射。
- `js/ws-client.js`：通用连接状态机、心跳看门狗、断线重连、延迟统计，协议字段无关。
- `js/app.js`：DOM 事件、Pointer 大按钮、体感权限与校准、遥测/振动处理、Wake Lock/全屏尝试、调试面板、`window.__controller.getSnapshot()` 与 `simulateRaceState()` 自动化钩子。
- `tools/mock-ws-server.mjs`：零依赖 RFC6455 mock，归一化并校验竞速输入（含 `drift`）、事件、seq 统计；`/api/stats` 查看。`tests/`：`core.test.mjs`、`ws-client.test.mjs`、`racing-mock.test.mjs`。

详细服务端视角见 [../docs/controller-protocol.md](../docs/controller-protocol.md)。

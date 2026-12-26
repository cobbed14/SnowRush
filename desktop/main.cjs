'use strict';

// HexRush 极速光轨 · 桌面版（Electron 主进程，v0.4.0：统一主菜单 + 内置局域网联机）
//
// 设计要点：
// 1. 画面与网页版完全同栈：内置本地 HTTP 服务（127.0.0.1 固定端口 17861 优先，占用顺延）托管 client/dist
//    静态资源，页面里的 ES Module、fetch('./hexgl/data/arena-track.json')、iframe 与 postMessage 全部按线上方式工作；
// 2. 离线模式（默认）：/api 走 offline-store.cjs 本地档案；v8.4 起内置 pairing.cjs 在局域网提供单机手机体感手柄
//    （HTTPS 17862 / 首次引导 17863；/api/pair 签发真实配对码 + 本机 /ws?role=player 玩家通道），无需 Java/外网；
// 3. 在线模式：主进程经 online-proxy.cjs 把 /api/* 反向代理到 Java 后端、/ws 中继到后端 WebSocket 网关
//    （本机服务仍只监听 127.0.0.1）；后端地址/CA 证书在「联机 → 服务器设置…」或命令行 --mode/--server/--gateway/--ca 配置；
// 4. v0.4.0：安装包内置精简 JRE 与 Java 后端，双击先从统一主菜单选择「单人竞速 / 创建局域网房间 / 加入局域网房间」；
//    房主由本进程拉起内嵌后端并 UDP 广播，局域网内其它 HexRush 安装包自动发现并严格校验指纹后加入；
// 5. 窗口固定 16:9（1280×720 内容区），菜单栏常显，画质通过 ?quality=0..3 透传并持久化；
//    quality=1 与参考截图同档（半分辨率纹理、无超采样），quality=2 为默认高画质（全尺寸纹理 + 超采样 + MSAA）。

const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createStore } = require('./offline-store.cjs');
const { startGameServer } = require('./server.cjs');
const { startPairing, detectLanIps, DEFAULT_PAIR_HTTPS_PORT, DEFAULT_PAIR_SETUP_PORT } = require('./pairing.cjs');
const { createOnlineProxy, normalizeOnlineConfig } = require('./online-proxy.cjs');
const { startLanHost } = require('./lan-host.cjs');
const { createLanDiscovery, createHostBeacon, fetchHostCa, LAN_DISCOVERY_PORT, ROOM_CODE_RE } = require('./lan-discovery.cjs');

const APP_NAME = 'HexRush';
const APP_VERSION = '0.4.0';
const DEFAULT_QUALITY = 2;
// 固定本地端口：localStorage / IndexedDB 按 origin（含端口）隔离，端口每次随机会导致登录态与选船丢失。
const DEFAULT_PORT = 17861;
const PORT_SCAN = 20;
const QUALITY_ITEMS = [
  { value: 0, label: '低（最流畅）' },
  { value: 1, label: '中（与参考截图同款）' },
  { value: 2, label: '高（默认推荐）' },
  { value: 3, label: '极高（泛光/阴影，较重）' },
];

let mainWindow = null;
let settingsWindow = null;
let gameServer = null;
let pairing = null;
let pairingError = null;
let store = null;
let profileDir = '';
let lanDiscovery = null;
let lanDiscoveryError = null;
let lanHost = null;
let hostBeacon = null;
let activeLanRoom = '';
let transitioning = false;
let settings = {
  quality: DEFAULT_QUALITY,
  serverPort: DEFAULT_PORT,
  mode: 'offline',
  online: { serverUrl: '', gatewayUrl: '', caFile: '' },
};
let runtime = {
  mode: 'offline',
  serverUrl: null,
  gatewayUrl: null,
  serverKey: null,
  wsBase: null,
  appVersion: APP_VERSION,
  onlineError: null,
  lan: false,
  lanRole: null,
  lanHostName: null,
  lanHostIp: null,
};
const cli = { mode: '', serverUrl: '', gatewayUrl: '', caFile: '' };
let ipcRegistered = false;
let restarting = false;

function parseArgValue(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

// 允许 E2E / 多档案用 --profile-dir=<绝对路径> 隔离 userData；必须在 app ready 之前设置。
const customProfileDir = parseArgValue('--profile-dir=');
if (customProfileDir) {
  profileDir = path.resolve(customProfileDir);
  fs.mkdirSync(profileDir, { recursive: true });
  app.setPath('userData', profileDir);
} else if (app.isPackaged) {
  // electron-builder 的 productName 是 HexRush；继续沿用旧版桌面端的数据目录，升级后存档/登录态不丢。
  app.setPath('userData', path.join(app.getPath('appData'), 'hexrush-desktop'));
}

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function profileFile() {
  return path.join(app.getPath('userData'), 'offline-profile.json');
}

function caAutoPath() {
  return path.join(app.getPath('userData'), 'snowrush-local-ca.crt');
}

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (parsed && Number.isInteger(parsed.quality) && parsed.quality >= 0 && parsed.quality <= 3) {
      settings.quality = parsed.quality;
    }
    if (parsed && Number.isInteger(parsed.serverPort) && parsed.serverPort > 0 && parsed.serverPort <= 65535) {
      settings.serverPort = parsed.serverPort;
    }
    if (parsed && (parsed.mode === 'online' || parsed.mode === 'offline')) {
      settings.mode = parsed.mode;
    }
    if (parsed && parsed.online && typeof parsed.online === 'object') {
      const pick = (k) => (typeof parsed.online[k] === 'string' ? parsed.online[k].trim() : '');
      settings.online = { serverUrl: pick('serverUrl'), gatewayUrl: pick('gatewayUrl'), caFile: pick('caFile') };
    }
  } catch (e) { /* 首次启动或旧版设置：使用默认值 */ }
}

function saveSettings() {
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (e) {
    console.error('[hexrush-desktop] 保存设置失败:', e);
  }
}

function loadCli() {
  const mode = parseArgValue('--mode=');
  cli.mode = mode === 'online' || mode === 'offline' ? mode : '';
  cli.serverUrl = parseArgValue('--server=').trim();
  cli.gatewayUrl = parseArgValue('--gateway=').trim();
  cli.caFile = parseArgValue('--ca=').trim();
}

/** 命令行 --quality=N 仅本次运行生效，不覆盖用户设置。 */
function activeQuality() {
  const cliQ = Number(parseArgValue('--quality='));
  if (parseArgValue('--quality=') !== '' && Number.isInteger(cliQ) && cliQ >= 0 && cliQ <= 3) return cliQ;
  return settings.quality;
}

function gameDir() {
  return path.join(__dirname, 'app', 'game');
}

function pageUrl(quality) {
  return `${gameServer.url}/index.html?quality=${quality}`;
}

function arenaUrl(quality) {
  return `${gameServer.url}/arena/index.html?quality=${quality}`;
}

/** 统一主菜单（启动大厅）：单机 / 创建局域网房间 / 加入局域网房间。 */
function loadHub() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(path.join(__dirname, 'hub.html'));
}

function loadGame(quality) {
  if (!mainWindow) return;
  mainWindow.loadURL(pageUrl(quality));
}

function loadArena(quality, { room = '' } = {}) {
  if (!mainWindow || !gameServer) return;
  if (runtime.mode !== 'online') {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '联机大厅不可用',
      message: '当前为离线模式',
      detail: '请先在「联机 → 服务器设置…」填写房主后端地址并启用在线模式，再进入联机大厅。',
      buttons: ['好'],
    });
    return;
  }
  const url = arenaUrl(quality);
  mainWindow.loadURL(room && ROOM_CODE_RE.test(room) ? `${url}&room=${encodeURIComponent(room)}` : url);
}

function resolvedCaFile(inputCa) {
  const explicit = String(inputCa || '').trim();
  if (explicit) return explicit;
  const auto = caAutoPath();
  return fs.existsSync(auto) ? auto : '';
}

function resolvedMode() {
  return cli.mode || settings.mode;
}

function resolvedOnlineInput() {
  return {
    serverUrl: String(cli.serverUrl || settings.online.serverUrl || '').trim(),
    gatewayUrl: String(cli.gatewayUrl || settings.online.gatewayUrl || '').trim(),
    caFile: String(cli.caFile || settings.online.caFile || '').trim(),
  };
}

/** 根据设置构造在线代理；地址非法或无地址时返回 error 并退回离线模式运行。 */
function buildOnlineState() {
  if (resolvedMode() !== 'online') return { proxy: null, error: null };
  const input = resolvedOnlineInput();
  if (!input.serverUrl) {
    return { proxy: null, error: '在线模式尚未配置服务器地址，请在「联机 → 服务器设置…」填写房主后端地址' };
  }
  const caFile = resolvedCaFile(input.caFile);
  try {
    const proxy = createOnlineProxy({
      serverUrl: input.serverUrl,
      gatewayUrl: input.gatewayUrl,
      caFile,
      appVersion: APP_VERSION,
      probeTimeoutMs: 2500,
    });
    return { proxy, error: proxy.caError || null };
  } catch (e) {
    return { proxy: null, error: e && e.message ? e.message : String(e) };
  }
}

/**
 * 启动/切换运行时解析联机状态：在线地址已配置但服务器不可达时快速降级为离线单机（保留 onlineError 说明）。
 * 否则页面会带着旧登录态等待一串代理请求逐个超时（旧实现可达 60 秒以上），表现为窗口长时间黑屏。
 */
async function resolveOnlineState() {
  const state = buildOnlineState();
  if (state.error) console.warn('[hexrush-desktop] 联机配置提示:', state.error);
  if (!state.proxy) return state;
  const probed = await state.proxy.probe();
  if (probed.ok) return state;
  console.warn(`[hexrush-desktop] 联机服务器不可达，已降级为离线模式：${probed.message}`);
  try { state.proxy.close(); } catch (e) { /* noop */ }
  return { proxy: null, error: `联机服务器不可达：${probed.message}` };
}

function makeRuntime(proxy, error, lanInfo = null) {
  if (proxy) {
    return {
      mode: 'online',
      serverUrl: proxy.serverUrl,
      gatewayUrl: proxy.gatewayUrl,
      serverKey: proxy.serverKey,
      wsBase: null,
      appVersion: APP_VERSION,
      onlineError: proxy.caError || null,
      lan: !!lanInfo,
      lanRole: lanInfo ? lanInfo.role : null,
      lanHostName: lanInfo ? lanInfo.hostName || null : null,
      lanHostIp: lanInfo ? lanInfo.ip || null : null,
    };
  }
  return {
    mode: 'offline',
    serverUrl: null,
    gatewayUrl: null,
    serverKey: null,
    wsBase: null,
    appVersion: APP_VERSION,
    onlineError: error || null,
    lan: false,
    lanRole: null,
    lanHostName: null,
    lanHostIp: null,
  };
}

function buildMenu() {
  const current = activeQuality();
  const onlineNow = runtime.mode === 'online';
  const modeLabel = runtime.lan
    ? `当前：局域网${runtime.lanRole === 'host' ? '主机' : '玩家'}${runtime.lanRole === 'host' ? ` · ${runtime.lanHostIp || ''}` : (runtime.lanHostName ? ` · ${runtime.lanHostName}` : '')}`
    : (onlineNow
      ? `当前：在线 · ${runtime.serverUrl}`
      : (runtime.onlineError ? '当前：离线（联机配置未生效）' : '当前：离线模式'));
  const qualityRadios = QUALITY_ITEMS.map((item) => ({
    label: item.label,
    type: 'radio',
    checked: item.value === current,
    click: () => {
      settings.quality = item.value;
      saveSettings();
      buildMenu();
      const onArena = mainWindow && /\/arena\/index\.html/.test(mainWindow.webContents.getURL() || '');
      if (onArena && onlineNow) loadArena(item.value);
      else loadGame(item.value);
    },
  }));
  const template = [
    {
      label: '游戏',
      submenu: [
        { label: '返回游戏主菜单', accelerator: 'CmdOrCtrl+Shift+H', click: () => { returnToHub().catch((e) => dialog.showErrorBox('返回主菜单失败', e && e.message ? e.message : String(e))); } },
        { type: 'separator' },
        { label: '重新载入', accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.webContents.reload() },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '联机',
      submenu: [
        { label: modeLabel, enabled: false },
        { type: 'separator' },
        { label: '局域网联机（主菜单）…', click: () => { returnToHub().catch((e) => dialog.showErrorBox('打开主菜单失败', e && e.message ? e.message : String(e))); } },
        { label: '服务器设置…', click: () => openSettingsWindow() },
        { label: '进入联机大厅', enabled: onlineNow && !!gameServer, click: () => loadArena(activeQuality()) },
        { label: '返回单人竞速', click: () => loadGame(activeQuality()) },
        { type: 'separator' },
        { label: '切换为离线模式', enabled: onlineNow, click: () => switchModeFromMenu('offline') },
        { label: '切换为在线模式', enabled: !onlineNow && !!String(settings.online.serverUrl || cli.serverUrl || '').trim(), click: () => switchModeFromMenu('online') },
      ],
    },
    {
      label: '画质',
      submenu: [...qualityRadios, { type: 'separator' }, { label: '画质说明（3D 渲染档位 / 参考截图同款）', enabled: false }],
    },
    {
      label: '视图',
      submenu: [
        { label: '切换全屏', accelerator: 'F11', role: 'togglefullscreen' },
        { label: '切换开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 HexRush 桌面版',
          click: () => {
            const q = activeQuality();
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 HexRush',
              message: `HexRush 极速光轨 · 桌面版 v${APP_VERSION}`,
              detail: [
                `Electron ${process.versions.electron} / Chromium ${process.versions.chrome} / Node ${process.versions.node}`,
                `当前画质档位：${q}（${(QUALITY_ITEMS.find((i) => i.value === q) || {}).label || ''}）`,
                `运行模式：${runtime.mode === 'online' ? `在线（${runtime.serverUrl}）` : '离线单机'}`,
                runtime.onlineError ? `联机提示：${runtime.onlineError}` : '',
                `本地服务：${gameServer ? gameServer.url : '--'}`,
                `离线档案：${profileFile()}`,
                `自签 CA 自动路径：${caAutoPath()}`,
                '',
                '离线模式：单机竞速、本机档案、本地榜，离线单机手机体感手柄（v8.4 内置配对服务，手机与电脑需在同一 Wi‑Fi/热点）。',
                `手机手柄服务（离线内置）：${pairing ? `局域网 HTTPS ${pairing.httpsPort} / 首次引导 ${pairing.setupPort}` : (runtime.mode === 'online' ? '在线模式由后端提供配对' : `未启动${pairingError ? `（${pairingError.message || pairingError}）` : ''}`)}`,
                '在线模式：需房主电脑运行 Java 后端，桌面端经本地代理连接；联机大厅与手机配对由后端提供。',
              ].filter(Boolean).join('\n'),
              buttons: ['好'],
            });
          },
        },
        { label: '打开存档目录', click: () => shell.openPath(app.getPath('userData')) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 640,
    height: 600,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: !!mainWindow,
    show: false,
    backgroundColor: '#050b16',
    title: '联机服务器设置',
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.once('ready-to-show', () => settingsWindow.show());
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

function switchModeFromMenu(mode) {
  if (mode === 'online') {
    const input = resolvedOnlineInput();
    if (!input.serverUrl) { openSettingsWindow(); return; }
  }
  settings.mode = mode;
  saveSettings();
  buildMenu();
  restartRuntime().catch((e) => dialog.showErrorBox('切换模式失败', e && e.message ? e.message : String(e)));
}

/** pairing 门面：启动失败时 /api/pair 返回具体原因；成功时签发真实码并挂本机 /ws 玩家通道。 */
function pairingFacade() {
  return {
    attachPlayerGateway(server) {
      if (pairing) return pairing.attachPlayerGateway(server);
      return null;
    },
    issuePair(user) {
      if (!pairing) {
        const err = new Error(`手机手柄服务未启动${pairingError ? `：${pairingError.message || pairingError}` : ''}`);
        err.status = 503;
        throw err;
      }
      return pairing.issuePair(user);
    },
  };
}

async function stopPairing() {
  if (!pairing) return;
  const p = pairing;
  pairing = null;
  try { await p.close(); } catch (e) { /* noop */ }
  pairingError = null;
}

/** 离线单机才启动内置手机手柄服务；在线模式的手机配对由 Java 后端的 /api/pair 与网关提供。 */
async function ensurePairing(offline) {
  if (!offline) { await stopPairing(); return; }
  if (pairing) return;
  try {
    pairing = await startPairing({
      gameDir: gameDir(),
      store,
      dataDir: path.join(app.getPath('userData'), 'pairing'),
      httpsPort: DEFAULT_PAIR_HTTPS_PORT,
      setupPort: DEFAULT_PAIR_SETUP_PORT,
      appVersion: APP_VERSION,
    });
    pairingError = null;
    console.log(`[hexrush-desktop] phone pairing: https=${pairing.httpsPort}, setup=${pairing.setupPort}, ca=${path.join(app.getPath('userData'), 'pairing', 'certs', 'local-ca.crt')}`);
  } catch (e) {
    pairingError = e;
    pairing = null;
    console.error('[hexrush-desktop] 手机手柄服务启动失败:', e);
  }
}

async function restartRuntime() {
  if (restarting) return;
  restarting = true;
  try {
    await stopHostBeacon();
    await stopLanHostProcess();
    activeLanRoom = '';
    if (gameServer) {
      const old = gameServer;
      gameServer = null;
      try { await old.close(); } catch (e) { /* noop */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    const state = await resolveOnlineState();
    const offline = !state.proxy;
    await ensurePairing(offline);
    gameServer = await startLocalServer(state.proxy, state.error, offline ? pairingFacade() : null);
    runtime = makeRuntime(state.proxy, state.error);
    if (state.proxy) runtime.wsBase = `ws://127.0.0.1:${gameServer.port}`;
    console.log(`[hexrush-desktop] server: ${gameServer.url} (mode: ${runtime.mode}${runtime.serverUrl ? ' -> ' + runtime.serverUrl : ''}, quality: ${activeQuality()})`);
    buildMenu();
    loadGame(activeQuality());
  } finally {
    restarting = false;
  }
}

// ---------------------------------------------------------------------------
// v0.4.0 统一主菜单 + 局域网联机（内嵌 Java 后端 / UDP 发现 / 严格证书校验）
// ---------------------------------------------------------------------------

async function closeGameServer() {
  if (!gameServer) return;
  const old = gameServer;
  gameServer = null;
  try { await old.close(); } catch (e) { /* noop */ }
  await new Promise((r) => setTimeout(r, 120));
}

async function stopHostBeacon() {
  if (!hostBeacon) return;
  const beacon = hostBeacon;
  hostBeacon = null;
  try { await beacon.stop(); } catch (e) { /* noop */ }
}

async function stopLanHostProcess() {
  if (!lanHost) return;
  const host = lanHost;
  lanHost = null;
  try { await host.stop(); } catch (e) { /* noop */ }
}

function bundledRuntimeDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'runtime') : path.join(__dirname, 'runtime');
}

function firstLine(message) {
  return String(message || '').split(/\r?\n/)[0].slice(0, 240);
}

/** 确保当前处于离线单机运行时（内含单机手机体感手柄），供主菜单和从联机返回时使用。 */
async function ensureOfflineRuntime() {
  await closeGameServer();
  await stopHostBeacon();
  await stopLanHostProcess();
  activeLanRoom = '';
  await ensurePairing(true);
  gameServer = await startLocalServer(null, null, pairingFacade());
  runtime = makeRuntime(null, null);
  buildMenu();
  return runtime;
}

function listDiscoveredHosts() {
  if (!lanDiscovery) return [];
  return lanDiscovery.list();
}

async function startLanDiscovery() {
  if (lanDiscovery) return;
  try {
    const discovery = createLanDiscovery({ port: LAN_DISCOVERY_PORT, logger: console });
    await discovery.start();
    lanDiscovery = discovery;
    lanDiscoveryError = null;
    console.log(`[hexrush-desktop] LAN discovery listening on UDP ${LAN_DISCOVERY_PORT}`);
  } catch (e) {
    lanDiscovery = null;
    lanDiscoveryError = e && e.message ? e.message : String(e);
    console.warn('[hexrush-desktop] 局域网发现不可用:', lanDiscoveryError);
  }
}

/** 从主菜单进入单人竞速：离线运行时已在运行则直接切页，否则先恢复离线服务。 */
async function enterSoloFromHub() {
  if (transitioning) return { ok: false, message: '正在切换模式，请稍候' };
  transitioning = true;
  try {
    if (runtime.mode !== 'offline' || runtime.lan || !gameServer) await ensureOfflineRuntime();
    loadGame(activeQuality());
    return { ok: true };
  } catch (e) {
    return { ok: false, message: `无法启动单人模式：${firstLine(e && e.message ? e.message : e)}` };
  } finally {
    transitioning = false;
  }
}

/** 成为局域网房主：启动内嵌 Java 后端 + 本地代理，广播主机信息，并直接进入联机大厅。 */
async function startLanHostFromHub() {
  if (transitioning) return { ok: false, message: '正在切换模式，请稍候' };
  transitioning = true;
  let started = null;
  let proxy = null;
  try {
    await closeGameServer();
    await stopPairing();
    await stopHostBeacon();
    await stopLanHostProcess();
    activeLanRoom = '';
    try {
      started = await startLanHost({
        runtimeDir: bundledRuntimeDir(),
        dataDir: path.join(app.getPath('userData'), 'lan-server'),
        lanIps: detectLanIps(),
        hostName: os.hostname() || 'HexRush Host',
        version: APP_VERSION,
        logger: console,
      });
      lanHost = started;
      if (lanDiscovery) lanDiscovery.ignore(started.hostId);
      proxy = createOnlineProxy({
        serverUrl: started.url,
        gatewayUrl: started.gatewayUrl,
        caFile: started.caCertFile,
        appVersion: APP_VERSION,
        probeTimeoutMs: 3000,
      });
      const probed = await proxy.probe();
      if (!probed.ok) throw new Error(probed.message);
      runtime = makeRuntime(proxy, null, { role: 'host', hostName: started.name, ip: started.publicHost });
      gameServer = await startLocalServer(proxy, null, null);
      runtime.wsBase = `ws://127.0.0.1:${gameServer.port}`;
      const ownHost = started;
      hostBeacon = createHostBeacon({
        port: LAN_DISCOVERY_PORT,
        getInfo: () => ({
          hostId: ownHost.hostId,
          name: ownHost.name,
          restPort: ownHost.restPort,
          gatewayPort: ownHost.gatewayPort,
          setupPort: ownHost.setupPort,
          caFingerprint: ownHost.caFingerprint,
          appVersion: APP_VERSION,
          room: activeLanRoom,
        }),
        logger: console,
      });
      await hostBeacon.start();
      console.log(`[hexrush-desktop] LAN host ready: ${started.lanUrl} (rest=${started.restPort}, gateway=${started.gatewayPort}, setup=${started.setupPort})`);
      buildMenu();
      loadArena(activeQuality());
      return { ok: true, host: started.name, room: activeLanRoom };
    } catch (e) {
      const full = e && e.message ? e.message : String(e);
      console.error('[hexrush-desktop] 启动局域网主机失败:', full);
      await stopHostBeacon();
      try { if (proxy) proxy.close(); } catch (e2) { /* noop */ }
      await closeGameServer();
      await stopLanHostProcess();
      await ensureOfflineRuntime();
      return {
        ok: false,
        message: `无法创建局域网房间：${firstLine(full)}`,
        detail: e && e.logFile ? `详细日志：${e.logFile}` : '',
      };
    }
  } finally {
    transitioning = false;
  }
}

/** 以玩家身份加入局域网主机：校验发现指纹 → 下载公开根证书 → 严格 TLS 探测 → 进入联机大厅。 */
async function joinLanHostFromHub(hostId) {
  if (transitioning) return { ok: false, message: '正在切换模式，请稍候' };
  const host = lanDiscovery ? lanDiscovery.get(hostId) : null;
  if (!host) return { ok: false, message: '这台主机已离线或不在同一局域网，请等待列表刷新后重试' };
  transitioning = true;
  let proxy = null;
  try {
    await closeGameServer();
    await stopPairing();
    await stopHostBeacon();
    await stopLanHostProcess();
    try {
      const cert = await fetchHostCa(host.ip, host.setupPort, host.caFingerprint);
      const serverUrl = `https://${host.ip}:${host.restPort}`;
      const gatewayUrl = `wss://${host.ip}:${host.gatewayPort}/ws`;
      proxy = createOnlineProxy({ serverUrl, gatewayUrl, caPem: cert.pem, appVersion: APP_VERSION, probeTimeoutMs: 3500 });
      const probed = await proxy.probe();
      if (!probed.ok) throw new Error(probed.message);
      runtime = makeRuntime(proxy, null, { role: 'guest', hostName: host.name, ip: host.ip });
      gameServer = await startLocalServer(proxy, null, null);
      runtime.wsBase = `ws://127.0.0.1:${gameServer.port}`;
      console.log(`[hexrush-desktop] LAN guest connected: ${host.name} @ ${host.ip}:${host.restPort} room=${host.room || '-'}`);
      buildMenu();
      loadArena(activeQuality(), { room: host.room });
      return { ok: true, host: host.name, room: host.room };
    } catch (e) {
      const full = e && e.message ? e.message : String(e);
      console.error('[hexrush-desktop] 加入局域网主机失败:', full);
      try { if (proxy) proxy.close(); } catch (e2) { /* noop */ }
      proxy = null;
      await closeGameServer();
      await ensureOfflineRuntime();
      return { ok: false, message: `无法加入 ${host.name}：${firstLine(full)}` };
    }
  } finally {
    transitioning = false;
  }
}

/** 从游戏/联机大厅回到统一主菜单：停掉主机子进程/代理/手机配对，恢复离线主菜单运行时。 */
async function returnToHub() {
  if (transitioning) return { ok: false, message: '正在切换模式，请稍候' };
  transitioning = true;
  try {
    await closeGameServer();
    await stopHostBeacon();
    await stopLanHostProcess();
    await stopPairing();
    await ensureOfflineRuntime();
    if (mainWindow && !mainWindow.isDestroyed()) loadHub();
    return { ok: true };
  } catch (e) {
    console.error('[hexrush-desktop] 返回主菜单失败:', e);
    return { ok: false, message: `返回主菜单失败：${firstLine(e && e.message ? e.message : e)}` };
  } finally {
    transitioning = false;
  }
}

/** 联机大厅页面建房/入房/退房时上报当前房间码，让房主 Beacon 带上，其他人可一键预填加入。 */
function reportLanRoom(code) {
  if (!runtime.lan || runtime.lanRole !== 'host') return;
  const next = String(code || '').trim().toUpperCase();
  activeLanRoom = ROOM_CODE_RE.test(next) ? next : '';
  if (hostBeacon) hostBeacon.sendNow();
}

function ipcRuntimePayload() {
  return { ...runtime };
}

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.on('hexrush:runtime', (event) => {
    event.returnValue = ipcRuntimePayload();
  });
  ipcMain.on('hexrush:settings:get', (event) => {
    event.returnValue = {
      mode: runtime.mode,
      desiredMode: resolvedMode(),
      serverUrl: settings.online.serverUrl,
      gatewayUrl: settings.online.gatewayUrl,
      caFile: settings.online.caFile,
      caAutoPath: caAutoPath(),
      serverPort: settings.serverPort,
      profileDir: app.getPath('userData'),
      appVersion: APP_VERSION,
    };
  });
  ipcMain.handle('hexrush:settings:test', async (event, payload) => {
    const input = payload && typeof payload === 'object' ? payload : {};
    try {
      const proxy = createOnlineProxy({
        serverUrl: String(input.serverUrl || '').trim(),
        gatewayUrl: String(input.gatewayUrl || '').trim(),
        caFile: resolvedCaFile(input.caFile),
        appVersion: APP_VERSION,
        probeTimeoutMs: 5000,
      });
      const result = await proxy.probe();
      proxy.close();
      return result;
    } catch (e) {
      return { ok: false, message: e && e.message ? e.message : String(e), detail: 'INVALID' };
    }
  });
  ipcMain.handle('hexrush:settings:save', async (event, payload) => {
    const input = payload && typeof payload === 'object' ? payload : {};
    if (input.action === 'offline') {
      settings.mode = 'offline';
      saveSettings();
      buildMenu();
      setTimeout(() => {
        restartRuntime()
          .then(() => { if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close(); })
          .catch((e) => dialog.showErrorBox('切换离线模式失败', e && e.message ? e.message : String(e)));
      }, 60);
      return { ok: true, mode: 'offline' };
    }
    const serverUrl = String(input.serverUrl || '').trim().replace(/\/+$/, '');
    const gatewayUrl = String(input.gatewayUrl || '').trim();
    const caFile = String(input.caFile || '').trim();
    try {
      normalizeOnlineConfig({ serverUrl, gatewayUrl, caFile });
    } catch (e) {
      return { ok: false, message: e && e.message ? e.message : String(e) };
    }
    settings.online = { serverUrl, gatewayUrl, caFile };
    settings.mode = 'online';
    saveSettings();
    buildMenu();
    setTimeout(() => {
      restartRuntime()
        .then(() => { if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close(); })
        .catch((e) => dialog.showErrorBox('切换在线模式失败', e && e.message ? e.message : String(e)));
    }, 60);
    return { ok: true, mode: 'online' };
  });
  ipcMain.on('hexrush:settings:close', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  });
  // v0.4.0 统一主菜单 / 局域网联机 IPC（只接受主窗口页面的调用）
  const fromMain = (event) => !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  ipcMain.handle('hexrush:hub:state', (event) => {
    if (!fromMain(event)) return null;
    return {
      appVersion: APP_VERSION,
      quality: activeQuality(),
      hosts: listDiscoveredHosts(),
      discoveryError: lanDiscoveryError || null,
      runtime: { mode: runtime.mode, lan: runtime.lan, lanRole: runtime.lanRole },
    };
  });
  ipcMain.handle('hexrush:hub:hosts', (event) => {
    if (!fromMain(event)) return [];
    return listDiscoveredHosts();
  });
  ipcMain.handle('hexrush:hub:solo', (event) => fromMain(event) ? enterSoloFromHub() : { ok: false, message: '无效窗口' });
  ipcMain.handle('hexrush:hub:host', (event) => fromMain(event) ? startLanHostFromHub() : { ok: false, message: '无效窗口' });
  ipcMain.handle('hexrush:hub:join', (event, hostId) => fromMain(event) ? joinLanHostFromHub(String(hostId || '')) : { ok: false, message: '无效窗口' });
  ipcMain.handle('hexrush:hub:back', (event) => fromMain(event) ? returnToHub() : { ok: false, message: '无效窗口' });
  ipcMain.on('hexrush:lan:room', (event, code) => {
    if (fromMain(event)) reportLanRoom(code);
  });
}

function createWindow(initialView = 'game') {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    // 固定 16:9 窗口（1280×720 网页视口，与参考截图构图一致）；需要更大画面用 F11 全屏。
    // 不启用 setAspectRatio：在高 DPI 缩放下 Electron 会把外框尺寸误当内容尺寸，把视口撑成 1334×720。
    resizable: false,
    maximizable: false,
    fullscreenable: true,
    center: true,
    minWidth: 960,
    minHeight: 540,
    backgroundColor: '#050b16',
    title: 'HexRush 极速光轨',
    show: false,
    // 菜单栏常显在窗口顶部（不自动隐藏、无需按 Alt）：用户可直接点选「联机 / 画质 / 视图」等菜单。
    // 内容区仍固定 1280×720（useContentSize），菜单栏占用的是外框高度，不减少网页视口。
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mainWindow.setMenuBarVisibility(true);
  // 固定窗口时在窗口真正显示后再断言一次内容区尺寸，抵消高 DPI 首次布局的取整偏差。
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.setContentSize(1280, 720);
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.setContentSize(1280, 720);
      const [contentW, contentH] = mainWindow.getContentSize();
      console.log(`[hexrush-desktop] content ${contentW}x${contentH}`);
    }, 80);
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  // 仅允许停留在本地服务（含本地联机大厅）；外部链接交给系统浏览器。
  const allowOrigin = () => (gameServer ? gameServer.url : '');
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(allowOrigin())) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (initialView === 'hub') loadHub();
  else loadGame(activeQuality());
}

async function startLocalServer(onlineProxy, onlineError, pairingFacade = null) {
  // 手机手柄配对服务固定占用 17862（HTTPS）/ 17863（首次引导）；本地页面服务端口顺延时必须避开，
  // 否则页面会落到 TLS 端口上被挂起，表现为窗口一直空白（v9.0.1 修复）。
  const reserved = new Set([DEFAULT_PAIR_HTTPS_PORT, DEFAULT_PAIR_SETUP_PORT]);
  const candidates = [];
  if (Number.isInteger(settings.serverPort) && settings.serverPort > 0 && !reserved.has(settings.serverPort)) {
    candidates.push(settings.serverPort);
  }
  for (let p = DEFAULT_PORT; p <= DEFAULT_PORT + PORT_SCAN; p++) {
    if (!reserved.has(p) && !candidates.includes(p)) candidates.push(p);
  }
  let lastError = null;
  for (const port of candidates) {
    try {
      const srv = await startGameServer({
        gameDir: gameDir(),
        store,
        host: '127.0.0.1',
        port,
        appVersion: APP_VERSION,
        pairing: pairingFacade,
        online: onlineProxy || null,
        runtime: { onlineError: onlineError || null },
      });
      if (srv.port !== settings.serverPort) {
        settings.serverPort = srv.port;
        saveSettings();
      }
      return srv;
    } catch (e) {
      lastError = e;
      if (e && e.code === 'EADDRINUSE') continue;
      throw e;
    }
  }
  throw lastError || new Error('本地端口均被占用');
}

async function boot() {
  loadSettings();
  loadCli();
  try {
    // v9.1：星星按五条赛道 × 三赛制评估，赛道集合固定由 offline-store 的 TRACK_CATALOG 决定
    store = createStore({ file: profileFile() });
  } catch (e) {
    dialog.showErrorBox('HexRush 启动失败', `${e.message || e}\n\n请确认存档目录可写后重试。`);
    app.quit();
    return;
  }
  let initialView = 'hub';
  try {
    if (cli.mode) {
      // 兼容旧脚本/高级用法：显式 --mode=offline|online 时仍直接进入游戏页（不显示主菜单）。
      const state = await resolveOnlineState();
      const offline = !state.proxy;
      await ensurePairing(offline);
      gameServer = await startLocalServer(state.proxy, state.error, offline ? pairingFacade() : null);
      runtime = makeRuntime(state.proxy, state.error);
      if (state.proxy) runtime.wsBase = `ws://127.0.0.1:${gameServer.port}`;
      initialView = 'game';
    } else {
      // 默认入口：离线运行时只作为本机档案/单机手机手柄服务，窗口先显示统一主菜单。
      await ensurePairing(true);
      gameServer = await startLocalServer(null, null, pairingFacade());
      runtime = makeRuntime(null, null);
      await startLanDiscovery();
    }
  } catch (e) {
    dialog.showErrorBox('HexRush 启动失败', `${e.message || e}\n\n请确认安装目录完整（resources/app/app/game/index.html 应存在）。`);
    if (pairing) { const p = pairing; pairing = null; p.close().catch(() => {}); }
    app.quit();
    return;
  }
  console.log(`[hexrush-desktop] server: ${gameServer.url} (mode: ${runtime.mode}${runtime.serverUrl ? ' -> ' + runtime.serverUrl : ''}, profile: ${profileFile()}, quality: ${activeQuality()})`);

  registerIpc();
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(false));

  buildMenu();
  createWindow(initialView);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(boot);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && gameServer) createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (lanDiscovery) {
      const d = lanDiscovery;
      lanDiscovery = null;
      d.close().catch(() => {});
    }
    if (hostBeacon) {
      const b = hostBeacon;
      hostBeacon = null;
      b.stop().catch(() => {});
    }
    if (lanHost) {
      const h = lanHost;
      lanHost = null;
      h.stop().catch(() => {});
    }
    if (pairing) {
      const p = pairing;
      pairing = null;
      p.close().catch(() => {});
    }
    if (gameServer) {
      const srv = gameServer;
      gameServer = null;
      srv.close().catch(() => {});
    }
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const repoRoot = path.resolve(desktopDir, '..');
const read = (p) => fs.readFileSync(p, 'utf8');

test('Electron 主进程：16:9 窗口、隔离预加载、本地服务、双模式菜单与设置接线齐全', () => {
  const main = read(path.join(desktopDir, 'main.cjs'));
  assert.match(main, /width:\s*1280/);
  assert.match(main, /height:\s*720/);
  assert.match(main, /useContentSize:\s*true/);
  assert.match(main, /setContentSize\(1280, 720\)/);
  assert.match(main, /resizable:\s*false/);
  assert.match(main, /fullscreenable:\s*true/);
  assert.doesNotMatch(main, /setAspectRatio\(/);
  assert.match(main, /autoHideMenuBar:\s*false/);
  assert.match(main, /mainWindow\.setMenuBarVisibility\(true\)/);
  assert.match(main, /const DEFAULT_QUALITY = 2;/);
  assert.match(main, /const APP_VERSION = '0\.4\.0';/);
  assert.match(main, /const \{ startPairing, detectLanIps, DEFAULT_PAIR_HTTPS_PORT, DEFAULT_PAIR_SETUP_PORT \} = require\('\.\/pairing\.cjs'\)/);
  assert.match(main, /startPairing\(\{[\s\S]*?dataDir:\s*path\.join\(app\.getPath\('userData'\), 'pairing'\)/);
  assert.match(main, /attachPlayerGateway\(server\)[\s\S]*?issuePair\(user\)/);
  assert.match(main, /app\.on\('before-quit'[\s\S]*?p\.close\(\)\.catch/);
  assert.doesNotMatch(main, /手机体感配对与联机大厅仅在网页/);
  // v7.6：离线单机才启动内置配对，在线模式由后端配对；本机 /ws 在线时由 online-proxy 独占中继
  assert.match(main, /const offline = !state\.proxy;/);
  assert.match(main, /await ensurePairing\(offline\)/);
  assert.match(main, /preload:\s*path\.join\(__dirname, 'preload\.cjs'\)/);
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /startGameServer\(\{[\s\S]*?online:\s*onlineProxy \|\| null/);
  assert.match(main, /const DEFAULT_PORT = 17861;/);
  assert.match(main, /e\.code === 'EADDRINUSE'/);
  assert.match(main, /index\.html\?quality=\$\{quality\}/);
  assert.match(main, /arena\/index\.html\?quality=\$\{quality\}/);
  assert.match(main, /'中（与参考截图同款）'/);
  // 画质档位 0..3 与 client/src/config.js 的注释一致；菜单切换会保存设置并重新载入
  assert.match(main, /settings\.quality = item\.value;[\s\S]*?saveSettings\(\);[\s\S]*?loadGame\(item\.value\)/);
  // 安全边界：拒绝所有权限请求、拦截外部导航
  assert.match(main, /setPermissionRequestHandler\(\([^)]*\)\s*=>\s*callback\(false\)\)/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  // 档案与设置落在 userData，不写安装目录
  assert.match(main, /'offline-profile\.json'/);
  assert.match(main, /'settings\.json'/);
  // v7.6 双模式：设置项、CLI 覆盖、IPC 运行时、设置窗口与联机菜单
  assert.match(main, /mode:\s*'offline'/);
  assert.match(main, /online:\s*\{\s*serverUrl:\s*''/);
  assert.match(main, /--mode=/);
  assert.match(main, /--server=/);
  assert.match(main, /--gateway=/);
  assert.match(main, /--ca=/);
  assert.match(main, /require\('\.\/online-proxy\.cjs'\)/);
  assert.match(main, /createOnlineProxy\(/);
  assert.match(main, /ipcMain\.on\('hexrush:runtime'/);
  assert.match(main, /ipcMain\.handle\('hexrush:settings:test'/);
  assert.match(main, /ipcMain\.handle\('hexrush:settings:save'/);
  assert.match(main, /openSettingsWindow\(\)/);
  assert.match(main, /'服务器设置…'/);
  assert.match(main, /'进入联机大厅'/);
  assert.match(main, /'返回单人竞速'/);
  assert.match(main, /'切换为离线模式'/);
  assert.match(main, /'切换为在线模式'/);
  assert.match(main, /settings\.html/);
  assert.match(main, /settings-preload\.cjs/);
  assert.match(main, /snowrush-local-ca\.crt/);
  // 本地服务仍只绑定回环地址
  assert.match(main, /host:\s*'127\.0\.0\.1'/);
});

test('preload 仅暴露只读运行信息与固定主菜单 IPC，不泄漏文件/进程能力', () => {
  const preload = read(path.join(desktopDir, 'preload.cjs'));
  assert.match(preload, /contextBridge\.exposeInMainWorld\('hexrushDesktop', Object\.freeze\(info\)\)/);
  assert.match(preload, /standalone:\s*true/);
  assert.match(preload, /ipcRenderer\.sendSync\('hexrush:runtime'\)/);
  assert.doesNotMatch(preload, /require\('node:fs'\)|require\('fs'\)|require\('node:child_process'\)|require\('child_process'\)|window\.require\s*=|exposeInMainWorld\('require'/);
  // v0.4.0：只允许固定的局域网主菜单通道；不暴露通用 invoke/send(channel,...) 给页面。
  const channels = [...preload.matchAll(/ipcRenderer\.(?:invoke|send)\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(channels, [
    'hexrush:hub:back',
    'hexrush:hub:host',
    'hexrush:hub:hosts',
    'hexrush:hub:join',
    'hexrush:hub:solo',
    'hexrush:hub:state',
    'hexrush:lan:room',
  ]);
  assert.doesNotMatch(preload, /ipcRenderer\.(?:invoke|send)\(\s*[A-Za-z_$]/); // 不能把通道名做成参数
  const settingsPreload = read(path.join(desktopDir, 'settings-preload.cjs'));
  assert.match(settingsPreload, /contextBridge\.exposeInMainWorld\('hexrushSettings'/);
  assert.match(settingsPreload, /sendSync\('hexrush:settings:get'\)/);
  assert.match(settingsPreload, /invoke\('hexrush:settings:test'/);
  assert.match(settingsPreload, /invoke\('hexrush:settings:save'/);
});

test('本地服务路由契约：离线路由保留，在线分支接代理与中继', () => {
  const server = read(path.join(desktopDir, 'server.cjs'));
  for (const route of [
    "'/api/health'", "'/api/auth/register'", "'/api/auth/login'", "'/api/me'", "'/api/leaderboard'",
    "'/api/best'", "'/api/me/records'", "'/api/scores'", "'/api/achievements'", "'/api/shop'",
    "'/api/shop/unlock'", "'/api/pair'",
  ]) {
    assert.ok(server.includes(route), `缺少路由 ${route}`);
  }
  assert.match(server, /host = '127\.0\.0\.1'/);
  assert.match(server, /不支持手机体感配对/);
  assert.match(server, /'\/api\/desktop\/runtime'/);
  assert.match(server, /online\.proxyApi\(req, res, url, pathname\)/);
  assert.match(server, /server\.on\('upgrade'/);
  assert.match(server, /online\.handleUpgrade\(req, socket, head\)/);
  assert.match(server, /isProxiedApiPath/);
  assert.match(server, /mode: 'online'/);
  assert.match(server, /mode: 'offline'/);
});

test('客户端适配：v9.1 离线与在线统一按星星商店解锁飞艇，新账号默认 Feisar；在线接口按服务器模式隔离', () => {
  const mainJs = read(path.join(repoRoot, 'client', 'src', 'main.js'));
  assert.match(mainJs, /const fallback = 'feisar';/);
  assert.doesNotMatch(mainJs, /offlineDesktop \? 'ship03' : 'feisar'/);
  const uiJs = read(path.join(repoRoot, 'client', 'src', 'ui', 'ui.js'));
  assert.match(uiJs, /<span class="ship-dock-note">Feisar 免费 · 其余皮肤用成就星星兑换 · 五艘飞船操控与物理完全一致<\/span>/);
  assert.doesNotMatch(uiJs, /独立离线版全舰开放/);
  assert.doesNotMatch(uiJs, /独立离线版 · 默认解锁/);
  assert.match(uiJs, /const desktopStandalone = desktopMode\(\) === 'offline';/);
  const configJs = read(path.join(repoRoot, 'client', 'src', 'config.js'));
  assert.match(configJs, /export function desktopRuntime\(\)/);
  assert.match(configJs, /if \(rt && rt\.mode === 'online' && rt\.wsBase\)/);
  const apiJs = read(path.join(repoRoot, 'client', 'src', 'net', 'api.js'));
  assert.match(apiJs, /function isOnlineDesktop\(\)/);
  assert.match(apiJs, /@online:\$\{rt\.serverKey/);
  assert.match(apiJs, /if \(mock && !isOnlineDesktop\(\)\)/);
});

test('desktop 包清单：入口、脚本、ws 依赖与离线元数据', () => {
  const pkg = JSON.parse(read(path.join(desktopDir, 'package.json')));
  assert.equal(pkg.main, 'main.cjs');
  assert.equal(pkg.version, '0.4.0');
  assert.ok(pkg.scripts && pkg.scripts.test && pkg.scripts.start && pkg.scripts.package);
  assert.ok(pkg.devDependencies.electron && pkg.devDependencies['@electron/packager']);
  assert.ok(pkg.dependencies.ws && pkg.dependencies['node-forge'], '桌面内嵌 WSS 网关、在线中继与本地证书生成依赖');
  const ignore = read(path.join(desktopDir, '.gitignore'));
  for (const entry of ['node_modules/', 'out/', 'app/game/']) assert.ok(ignore.includes(entry));
});

test('v8.4 独立版手机手柄接线：同源玩家 WS、controller 随包同步、局域网服务仅暴露手柄资源', () => {
  const config = read(path.join(repoRoot, 'client', 'src', 'config.js'));
  assert.match(config, /const standalone = typeof window !== 'undefined' && window\.hexrushDesktop && window\.hexrushDesktop\.standalone === true;/);
  assert.match(config, /standalone \? `\$\{wsProto\}:\/\/\$\{host\}` : `\$\{wsProto\}:\/\/\$\{location\.hostname\}:9443`/);
  const sync = read(path.join(desktopDir, 'scripts', 'sync-game.mjs'));
  assert.match(sync, /controllerSrc = path\.resolve\(desktopDir, '\.\.', 'controller'\)/);
  assert.match(sync, /for \(const item of \['index\.html', 'setup\.html', 'config\.js', 'manifest\.webmanifest', 'assets', 'css', 'js'\]\)/);
  const pairing = read(path.join(desktopDir, 'pairing.cjs'));
  assert.match(pairing, /DEFAULT_PAIR_HTTPS_PORT = 17862/);
  assert.match(pairing, /DEFAULT_PAIR_SETUP_PORT = 17863/);
  assert.match(pairing, /if \(role !== 'controller'\) throw new PairError\('该端口仅接受手机手柄通道'/);
  assert.match(pairing, /if \(role !== 'player'\) throw new PairError\('本机网关仅接受玩家通道'/);
  assert.match(pairing, /application\/x-x509-ca-cert/);
  const server = read(path.join(desktopDir, 'server.cjs'));
  assert.match(server, /pairing\.attachPlayerGateway\(server\)/);
});

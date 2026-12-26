import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const repoRoot = path.resolve(desktopDir, '..');
const read = (p) => fs.readFileSync(p, 'utf8');

test('v0.4.0 统一入口：默认启动显示主菜单，内置 JRE/后端随包分发', () => {
  const main = read(path.join(desktopDir, 'main.cjs'));
  assert.match(main, /const \{ startLanHost \} = require\('\.\/lan-host\.cjs'\)/);
  assert.match(main, /createLanDiscovery, createHostBeacon, fetchHostCa, LAN_DISCOVERY_PORT, ROOM_CODE_RE/);
  assert.match(main, /let initialView = 'hub';/);
  // 默认（未指定旧式 --mode=）启动离线运行时 + UDP 发现，并加载统一主菜单。
  assert.match(main, /await ensurePairing\(true\);\s*gameServer = await startLocalServer\(null, null, pairingFacade\(\)\);\s*runtime = makeRuntime\(null, null\);\s*await startLanDiscovery\(\);/);
  assert.match(main, /createWindow\(initialView\)/);
  assert.match(main, /mainWindow\.loadFile\(path\.join\(__dirname, 'hub\.html'\)\)/);
  assert.match(main, /return app\.isPackaged \? path\.join\(process\.resourcesPath, 'runtime'\) : path\.join\(__dirname, 'runtime'\)/);
  assert.match(main, /dataDir:\s*path\.join\(app\.getPath\('userData'\), 'lan-server'\)/);
  assert.match(main, /let lanHost = null/);
  assert.match(main, /app\.on\('before-quit'[\s\S]*?h\.stop\(\)\.catch/);
});

test('v0.4.0 局域网主机/玩家接线：内嵌后端、证书指纹核对、代理与本地中继、房间广播', () => {
  const main = read(path.join(desktopDir, 'main.cjs'));
  assert.match(main, /async function startLanHostFromHub\(\)/);
  assert.match(main, /lanIps:\s*detectLanIps\(\)/);
  assert.match(main, /caFile:\s*started\.caCertFile/);
  assert.match(main, /gatewayUrl:\s*started\.gatewayUrl/);
  assert.match(main, /getInfo:\s*\(\)\s*=>\s*\(\{[\s\S]*?room:\s*activeLanRoom/);
  assert.match(main, /async function joinLanHostFromHub\(hostId\)/);
  assert.match(main, /fetchHostCa\(host\.ip, host\.setupPort, host\.caFingerprint\)/);
  assert.match(main, /createOnlineProxy\(\{ serverUrl, gatewayUrl, caPem: cert\.pem/);
  assert.match(main, /loadArena\(activeQuality\(\), \{ room: host\.room \}\)/);
  assert.match(main, /function reportLanRoom\(code\)/);
  assert.match(main, /if \(!runtime\.lan \|\| runtime\.lanRole !== 'host'\) return;/);
  for (const channel of ['hexrush:hub:state', 'hexrush:hub:hosts', 'hexrush:hub:solo', 'hexrush:hub:host', 'hexrush:hub:join', 'hexrush:hub:back', 'hexrush:lan:room']) {
    assert.ok(main.includes(`'${channel}'`), `缺少 IPC ${channel}`);
  }

  const proxy = read(path.join(desktopDir, 'online-proxy.cjs'));
  assert.match(proxy, /loadCaSource\(config\.caFile, options\.caPem\)/);
  assert.match(proxy, /rejectUnauthorized:\s*true/);
  assert.match(proxy, /!net\.isIP\(hostname\) \? hostname : undefined/);
  assert.match(proxy, /data\.wsUrl = `ws:\/\/\$\{host\}\/ws`/);
});

test('v0.4.0 主菜单页面：自包含 CSP、单机/主机/发现列表/加入动作完整', () => {
  const html = read(path.join(desktopDir, 'hub.html'));
  const js = read(path.join(desktopDir, 'hub.js'));
  const css = read(path.join(desktopDir, 'hub.css'));
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'/);
  assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1)/, '主菜单不能依赖外网资源');
  for (const id of ['btnSolo', 'btnHost', 'hostList', 'statusText', 'overlay', 'message']) assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  assert.match(js, /api\.playSolo\(\)/);
  assert.match(js, /api\.hostLan\(\)/);
  assert.match(js, /api\.joinLan\(host\.hostId\)/);
  assert.match(js, /setInterval\(refresh, 750\)/);
  assert.match(js, /textContent = host\.name/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*(?:host|h|item|entry|name)\b/, '主机名等发现数据一律用 textContent，不拼接 HTML');
  assert.match(css, /\.host-item/);
  assert.match(css, /prefers-reduced-motion/);
});

test('v0.4.0 客户端适配：离线大厅保留局域网入口，联机大厅提示同一 Wi-Fi 自动发现', () => {
  const ui = read(path.join(repoRoot, 'client', 'src', 'ui', 'ui.js'));
  assert.match(ui, /const lanDesktop = !!\(rt && rt\.lan\)/);
  assert.match(ui, /rt \? '<button class="hr-btn sm" id="btn-arena" type="button">局域网联机<\/button>' : ''/);
  assert.match(ui, /window\.hexrushDesktop\.openHub\(\);/);
  const arena = read(path.join(repoRoot, 'client', 'public', 'arena', 'js', 'app.js'));
  assert.match(arena, /_reportLanRoom\(this\.room\?\.code \|\| ''\)/);
  assert.match(arena, /_reportLanRoom\(''\)/);
  assert.match(arena, /同一 Wi-Fi 的朋友已自动发现这台主机/);
  assert.match(arena, /window\.addEventListener\('pagehide', \(\) => this\._reportLanRoom\(''\)\)/);
  const css = read(path.join(repoRoot, 'client', 'public', 'arena', 'arena.css'));
  assert.match(css, /body\.desktop-lan \.qr-frame \{ display: none; \}/);
});

test('v0.4.0 打包配置：NSIS 安装器内置运行时并放行局域网端口', () => {
  const pkg = JSON.parse(read(path.join(desktopDir, 'package.json')));
  assert.equal(pkg.version, '0.4.0');
  assert.match(pkg.scripts.runtime, /build-runtime\.mjs/);
  assert.match(pkg.scripts['dist:win'], /electron-builder --win nsis/);
  const yml = read(path.join(desktopDir, 'electron-builder.yml'));
  assert.match(yml, /productName: HexRush/);
  assert.match(yml, /from: runtime\s+to: runtime/);
  assert.match(yml, /target: nsis/);
  assert.match(yml, /oneClick: true/);
  assert.match(yml, /perMachine: true/);
  assert.match(yml, /include: build\/installer\.nsh/);
  const nsh = read(path.join(desktopDir, 'build', 'installer.nsh'));
  assert.match(nsh, /netsh advfirewall firewall add rule name="HexRush LAN TCP" dir=in action=allow protocol=TCP localport=18443-18463,19443-19463,18088-18108/);
  assert.match(nsh, /protocol=UDP localport=47821/);
  assert.match(nsh, /customUnInstall[\s\S]*?delete rule/);
  const ignore = read(path.join(desktopDir, '.gitignore'));
  for (const entry of ['runtime/', 'dist-installer/']) assert.ok(ignore.includes(entry));
});

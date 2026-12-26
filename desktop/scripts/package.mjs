// 打包 Windows 免安装目录（HexRush-win32-x64/HexRush.exe，内含 runtime 下的 JRE + 后端）并写出 exe 的 SHA-256。
// 用法：node scripts/package.mjs（会先由 prepackage 同步 client/dist -> app/game）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));

if (!fs.existsSync(path.join(desktopDir, 'app', 'game', 'index.html'))) {
  console.error('[package] 缺少 app/game/index.html，请先执行 npm run sync-game');
  process.exit(1);
}

const outDir = process.env.HEXRUSH_OUT_DIR ? path.resolve(process.env.HEXRUSH_OUT_DIR) : path.join(desktopDir, 'out');
const runtimeDir = path.join(desktopDir, 'runtime');
if (!fs.existsSync(path.join(runtimeDir, 'jre', 'bin', 'java.exe')) || !fs.readdirSync(runtimeDir).some((f) => f.startsWith('snowrush-backend-') && f.endsWith('.jar'))) {
  console.error('[package] 缺少 desktop/runtime（内置 JRE + 联机后端）。请先执行 npm run runtime。');
  process.exit(1);
}
// 可选：HEXRUSH_ELECTRON_ZIP_DIR 指向已下载的 electron-v<ver>-win32-x64.zip 目录，离线/弱网打包时跳过重新下载。
const zipDir = process.env.HEXRUSH_ELECTRON_ZIP_DIR ? path.resolve(process.env.HEXRUSH_ELECTRON_ZIP_DIR) : '';
const appPaths = await packager({
  dir: desktopDir,
  name: 'HexRush',
  executableName: 'HexRush',
  appVersion: pkg.version,
  platform: 'win32',
  arch: 'x64',
  out: outDir,
  overwrite: true,
  asar: true,
  prune: true,
  // 内置 Java 运行时/后端不能进 asar（子进程无法直接执行）；electron-packager 会把它们放到 resources/runtime。
  extraResource: [runtimeDir],
  ...(zipDir ? { electronZipDir: zipDir } : {}),
  ignore: [/^\/tests($|\/)/, /^\/scripts($|\/)/, /^\/out($|\/)/, /^\/runtime($|\/)/, /^\/dist-installer($|\/)/, /^\/build($|\/)/, /^\/\.gitignore$/, /^\/package-lock\.json$/, /^\/electron-builder\.yml$/],
  win32metadata: {
    CompanyName: 'HexRush',
    FileDescription: 'HexRush 极速光轨 · 桌面版（单人 + 局域网联机）',
    ProductName: 'HexRush',
    InternalName: 'HexRush',
    OriginalFilename: 'HexRush.exe',
  },
});

const outAppDir = appPaths[0];
const exePath = path.join(outAppDir, 'HexRush.exe');
if (!fs.existsSync(exePath)) {
  console.error(`[package] 未找到预期产物：${exePath}`);
  process.exit(1);
}
const hash = crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
const shaFile = path.join(outDir, `HexRush-${pkg.version}-win32-x64.sha256`);
fs.writeFileSync(shaFile, `${hash}  ${path.relative(outDir, exePath).replace(/\\/g, '/')}\n`, 'utf8');
console.log(`[package] 产物目录：${outAppDir}`);
console.log(`[package] 可执行文件：${exePath}`);
console.log(`[package] SHA-256：${hash}`);
console.log(`[package] 校验文件：${shaFile}`);

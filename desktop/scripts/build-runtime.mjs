// 生成桌面版内置联机运行时：desktop/runtime/{jre, snowrush-backend-0.1.0.jar}
// 用法：在 desktop/ 执行 npm run runtime
// 需要本机有 JDK 17（带 jmods 的 jlink）与 Maven；最终用户安装 HexRush 后不需要任何 Java/Maven。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const repoRoot = path.resolve(desktopDir, '..');
const backendDir = path.join(repoRoot, 'backend');
const runtimeDir = path.join(desktopDir, 'runtime');
const jreDir = path.join(runtimeDir, 'jre');
fs.mkdirSync(runtimeDir, { recursive: true });

function findJlink() {
  const exe = process.platform === 'win32' ? 'jlink.exe' : 'jlink';
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', exe));
  const probe = spawnSync(exe, ['--version'], { encoding: 'utf8' });
  if (probe.status === 0) return exe;
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('找不到 jlink。请安装 JDK 17 并设置 JAVA_HOME（需要包含 jmods）。');
}

const jlink = findJlink();
if (fs.existsSync(jreDir)) fs.rmSync(jreDir, { recursive: true, force: true });
console.log(`[runtime] jlink → ${jreDir}`);
const linked = spawnSync(jlink, [
  '--add-modules', 'ALL-MODULE-PATH',
  '--strip-debug', '--no-header-files', '--no-man-pages', '--compress=2',
  '--output', jreDir,
], { stdio: 'inherit' });
if (linked.status !== 0) throw new Error(`jlink 失败（exit ${linked.status}）`);

console.log('[runtime] mvn package → snowrush-backend');
// Windows 的 mvn.cmd 需要 cmd.exe 承载；命令是固定常量，不拼接任何外部输入。
const built = process.platform === 'win32'
  ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'mvn -B -q -DskipTests package'], { cwd: backendDir, stdio: 'inherit' })
  : spawnSync('mvn', ['-B', '-q', '-DskipTests', 'package'], { cwd: backendDir, stdio: 'inherit' });
if (built.status !== 0) throw new Error(`Maven 打包后端失败（exit ${built.status}）`);
const target = path.join(backendDir, 'target', 'snowrush-backend-0.1.0.jar');
if (!fs.existsSync(target)) throw new Error(`未找到后端产物：${target}`);
const dest = path.join(runtimeDir, 'snowrush-backend-0.1.0.jar');
fs.copyFileSync(target, dest);
// 清掉旧版本 jar，避免运行时选到过期后端。
for (const name of fs.readdirSync(runtimeDir)) {
  if (name.startsWith('snowrush-backend-') && name.endsWith('.jar') && name !== path.basename(dest)) {
    fs.rmSync(path.join(runtimeDir, name), { force: true });
  }
}
function dirSize(dir) {
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += dirSize(p);
    else bytes += fs.statSync(p).size;
  }
  return bytes;
}
console.log(`[runtime] 完成：JRE ${(dirSize(jreDir) / 1048576).toFixed(1)} MB，后端 ${(fs.statSync(dest).size / 1048576).toFixed(1)} MB`);
console.log(`[runtime] 平台：${os.platform()} ${os.arch()}（jlink 只生成当前平台运行时，Windows 安装包需在 Windows 上构建）`);

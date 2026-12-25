// v9.0.1 首屏黑屏修复的守卫测试（桌面版双击 exe 后长时间只有深色空屏 → 现在先显示启动过渡画面，且首屏请求并行 + 带总超时）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const read = (p) => fs.readFileSync(path.join(clientDir, p), 'utf8');

test('首屏不再空屏：启动过渡画面 + 大厅只读请求并行且受总超时约束', () => {
  const main = read('src/main.js');
  assert.match(main, /const LOBBY_BOOT_TIMEOUT_MS = 2500;/);
  assert.match(main, /function withinBootTimeout\(promise, fallback, ms = LOBBY_BOOT_TIMEOUT_MS\)/);
  assert.match(main, /this\.ui\.showBooting\(\);\s*\n\s*this\._enterLobby\(\);/);
  // 排行榜与个人最佳必须在同一轮 Promise.all 中并行（旧实现顺序 await，两轮各等一次代理超时）
  assert.match(main, /const \[leaderboard, best\] = await Promise\.all\(\[/);
  assert.match(main, /await withinBootTimeout\(Promise\.all\(trackIds\.flatMap/);
  assert.match(main, /await withinBootTimeout\(Promise\.all\(\[\s*\n\s*api\.getAchievements\(\)/);
  assert.doesNotMatch(main, /if \(api\.getToken\(\)\) this\._enterLobby\(\);/);
});

test('启动过渡画面有对应 UI 方法与样式', () => {
  const ui = read('src/ui/ui.js');
  assert.match(ui, /showBooting\(label = '正在进入维修区…'\) \{/);
  assert.match(ui, /class="hr-screen boot-screen"/);
  assert.match(ui, /class="boot-bar"/);
  const css = read('src/styles.css');
  assert.match(css, /\.boot-screen \{ display: grid; place-items: center; \}/);
  assert.match(css, /@keyframes hr-boot-slide/);
  assert.match(css, /@media \(prefers-reduced-motion|animation: hr-boot-slide/);
});

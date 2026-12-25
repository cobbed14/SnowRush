// 竞速成绩载荷的纯逻辑测试：node --test tests/race.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScorePayload, isPlausibleLapData } from '../src/race.js';

const circuit = { laps: 3 };
const sprint = { laps: 1 };

test('buildScorePayload：取三圈最快单圈并整理后端契约', () => {
  const payload = buildScorePayload('circuit', circuit, {
    finished: true,
    totalMs: 200012.4,
    lapTimesMs: [68001.2, 65000.6, 67010.6],
    bestLapMs: 999999,
    topSpeedKph: 945.7,
    boostCount: 4.4,
    collisions: 2.2,
  });
  assert.deepEqual(payload, {
    track: 'aurora', mode: 'circuit', laps: 3, totalMs: 200012, bestLapMs: 65001,
    topSpeedKph: 946, boostCount: 4, collisions: 2,
  });
});

test('buildScorePayload：v9.1 携带当前赛道 id（缺省 aurora），供后端按（赛道, 赛制）独立入库/评星/排行', () => {
  const r = { finished: true, totalMs: 103000, lapTimesMs: [103000] };
  assert.equal(buildScorePayload('sprint', sprint, r, 'neon').track, 'neon');
  assert.equal(buildScorePayload('sprint', sprint, r, ' NEON ').track, 'neon');
  assert.equal(buildScorePayload('sprint', sprint, r).track, 'aurora');
  assert.equal(buildScorePayload('sprint', sprint, r, '').track, 'aurora');
});

test('buildScorePayload：单圈的最快圈等于总用时；真实结果应通过后端圈速一致性', () => {
  const payload = buildScorePayload('sprint', sprint, { finished: true, totalMs: 58740, lapTimesMs: [58740], topSpeedKph: 712, boostCount: 1, collisions: 0 });
  assert.equal(payload.bestLapMs, 58740);
  assert.equal(isPlausibleLapData(payload.totalMs, payload.bestLapMs, payload.laps), true);
});

test('buildScorePayload：未完赛（护盾归零）不生成可上传成绩', () => {
  assert.equal(buildScorePayload('circuit', circuit, { finished: false, totalMs: 0, lapTimesMs: [] }), null);
  assert.equal(buildScorePayload('circuit', circuit, null), null);
});

test('buildScorePayload：缺失读数防御性归零，极速至少为 1 以进入合法遥测区间', () => {
  const payload = buildScorePayload('grandprix', circuit, { finished: true, totalMs: 190000, lapTimesMs: [], bestLapMs: 62000, topSpeedKph: 0, boostCount: -3, collisions: 'x' });
  assert.equal(payload.topSpeedKph, 1);
  assert.equal(payload.bestLapMs, 62000);
  assert.equal(payload.boostCount, 0);
  assert.equal(payload.collisions, 0);
});

test('isPlausibleLapData：最快圈 * 圈数不得大于总用时', () => {
  assert.equal(isPlausibleLapData(180000, 60000, 3), true);
  assert.equal(isPlausibleLapData(179999, 60000, 3), false);
  assert.equal(isPlausibleLapData(0, 0, 3), false);
  assert.equal(isPlausibleLapData(60000, 60000, 1), true);
});

// 竞速领域纯函数：把 HexGL 的完赛遥测整理成后端 ScoreSubmission 契约。
// 不依赖 DOM，可直接由 Node 测试。

// v9.1：成绩 payload 携带赛道 track（缺省 aurora），后端按 (track, mode) 写入并独立评星/排行。
export function buildScorePayload(modeKey, mode, result, trackId = 'aurora') {
  if (!result || result.finished === false) return null;
  const lapTimes = Array.isArray(result.lapTimesMs)
    ? result.lapTimesMs.map((v) => Math.max(0, Math.round(Number(v) || 0)))
    : [];
  const totalMs = Math.max(0, Math.round(Number(result.totalMs) || 0));
  const fastest = lapTimes.length ? Math.min(...lapTimes) : Number(result.bestLapMs) || 0;
  return {
    track: String(trackId || 'aurora').trim().toLowerCase() || 'aurora',
    mode: modeKey,
    laps: mode.laps,
    totalMs,
    bestLapMs: Math.max(0, Math.round(fastest)),
    topSpeedKph: Math.max(1, Math.round(Number(result.topSpeedKph) || 0)),
    boostCount: Math.max(0, Math.round(Number(result.boostCount) || 0)),
    collisions: Math.max(0, Math.round(Number(result.collisions) || 0)),
  };
}

/** 用总用时 / 最快单圈渲染计时，供结算数据校验。 */
export function isPlausibleLapData(totalMs, bestLapMs, laps) {
  if (![totalMs, bestLapMs, laps].every(Number.isFinite)) return false;
  if (laps < 1 || totalMs <= 0 || bestLapMs <= 0) return false;
  // 最快单圈必须不慢于平均圈速；总用时至少是最快圈速乘以圈数。
  return bestLapMs * laps <= totalMs;
}

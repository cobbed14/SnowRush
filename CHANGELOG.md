# Changelog

All notable changes to HexRush are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/) and the project uses Conventional Commits.

## [Desktop 0.4.0] - 2026-12-26

### Added
- **One installer, one entry, LAN multiplayer out of the box**: the Windows NSIS installer (`HexRush-Setup-0.4.0-win32-x64.exe`) bundles a jlink Java 17 runtime and the Spring Boot + Netty backend. Launching `HexRush` opens a self-contained unified hub with **单人竞速 / 创建局域网房间 / 发现的主机** instead of separate browser/server/desktop flows.
- **Embedded LAN host** (`desktop/lan-host.cjs`): each installed copy can host by spawning the bundled backend on ports `18443` (HTTPS REST) / `19443` (WSS gateway) / `18088` (phone cert bootstrap), auto-shifting all three if occupied. Per-host CA/server certificates are generated locally, exported to PKCS#12 via new `pair-certs.createPkcs12()`, and reused by Tomcat, Netty and phone onboarding. Host data lives in `%APPDATA%\hexrush-desktop\lan-server` (H2 file DB, persistent JWT secret, logs).
- **Zero-config LAN discovery** (`desktop/lan-discovery.cjs`): UDP 47821 beacons list `name / IP / version / active room code`, expire after 5 s and send a goodbye on stop. Joining verifies the SHA-256 fingerprint of the public CA fetched from the host's HTTP onboarding endpoint, then keeps strict TLS verification (`rejectUnauthorized:true`) through the extended `caPem` trust anchor in `online-proxy.cjs`.
- **Desktop LAN lobby**: the arena page detects desktop LAN mode, hides the unusable browser QR, explains same-Wi-Fi auto-discovery, copies a ready-to-send invite message, and reports the active room code to the host beacon so guests get it auto-filled. The offline desktop lobby now always shows a 「局域网联机」 button that returns to the hub.
- **Installer customization**: app icon derived from the Ship 03 key art; NSIS firewall rules for TCP host ports and UDP discovery; per-machine one-click install, desktop/start-menu shortcuts, old `%APPDATA%\hexrush-desktop` profiles preserved.

### Changed
- `desktop` version **0.4.0**; default startup goes to the hub with offline services + LAN discovery running. Legacy `--mode=offline|online --server=...` direct boot and public-server settings remain available for scripts/advanced use.
- `desktop/scripts/package.mjs` now ships `desktop/runtime` beside `app.asar`; new `npm run runtime` regenerates the bundled JRE/backend, new `npm run dist:win` builds the NSIS installer.
- No gameplay, track, ship or wire-protocol changes; product gameplay version remains **v10.0.1**. See `docs/v10.1-desktop-one-installer-lan.md`.

## [10.0.1] - 2026-12-26

### Changed
- **Phone controller v3.0.4**: moved the item button out of the top bar to the right side directly above the throttle/accelerate button. It now uses the same circular `.bigbtn` style and diameter (`--btn`) as the accelerator so it is easy to hit while tilting the phone; the right-side telemetry panel moved symmetrically to the top-left to keep the layout clear.
- Desktop package bumped to **0.3.1**, product version **v10.0.1**; controller cache keys bumped to `v=3.0.4`. No gameplay or network protocol changes beyond UI placement.

## [10.0.0] - 2026-12-26

### Added
- **Track item system shared by single-player and online Arena** (`client/public/hexgl/hexrush-items.js`): 10 rows × 3 lanes = 30 floating item boxes per lap, continuous segment pickup collision at 600–700 km/h, 3.2 s box respawn, rank-weighted random roulette, single-slot inventory and HUD item card + toast notifications.
- **Four original items**: Nitro (`+100 km/h` for ~3 s via existing over-boost), homing Missile (nearest racer ahead is slowed; AI pace ghosts lose 2.4 s of progress), electromagnetic Mine (dropped behind; AI ghosts lose 1.9 s when crossing it; server-managed in Arena with 45 s TTL / max 24), and Energy Shield (6 s bubble: blocks one missile/mine hit and wall shield damage, restores 12% shield).
- **Procedural item models** `tools/build-items.py` using the same pure-Python hard-surface + baked-vertex-colour → r53 JSON method as `build-ship03.py`: item-box (468 tris), nitro (564), missile (436), mine (668), shield (360); registered in both Cityscape quality manifests.
- **Online item arbitration** in `ArenaService`: `useItem` websocket action, nearest-ahead missile target by continuous progress, server-side mine placement and segment collision detection, `item_event` broadcasts (`missile-hit`, `missile-miss`, `trap-placed`, `mine-hit`), 650 ms cooldown, client actors marked actorSelf/targetSelf.
- **Phone controller v3.0.3** 「道具」 top-bar button + keyboard F in controller page emits whitelisted `use-item` event; desktop pairing hub, legacy gateway, arena controller relay and ArenaService all accept it. Desktop package version **0.3.0**; product version **v10.0.0**.

### Changed
- **AI pace ghosts weakened** in `race-bridge.js`: fixed 54/62/70 s laps removed. VEGA/LYRA/ORION now use active-track `lapEstimateSec` × 1.06 / 1.16 / 1.28 (e.g. Aurora 101.0 / 110.5 / 122.0 s). AO/HUD rivals speed and rankings follow the slower pace. Both offline standalone and online-leaderboard single-player use the same engine; Arena rooms remain human-only (no bots).
- `ShipControls` gained `itemSlowFrames/itemSlowFactor/itemShieldFrames` timers, applied in the physics frame; `race-bridge.js` syncs item HUD/debug telemetry, handles `use-item` and `item-event`, and lets AI ghosts accumulate `lostSeconds`; `hexrush-arena.js` builds/updates items; Arena `engine-host.js`/`app.js` relay item actions/events and HUD; single-player `InputManager`/`main.js`/`ui.js` add F key, item card and click-to-use.
- Controller docs updated for v3.0.3; new [docs/v10-items-ai.md](docs/v10-items-ai.md) documents parameters, AI tuning, model pipeline and online protocol.

### Tests
- New `client/tests/v10-items.test.mjs` (pure roulette/pickup geometry/procedural asset validation/runtime wiring), `ArenaServiceTest.v10ItemActionsMissileTargetsNearestAheadAndMineHitsTrailingRacer`, desktop pair-hub `use-item` forwarding and controller `buildUseItemEvent`. Suites: client 83, desktop 31, controller 59, backend 60.

## [9.1.0] - 2026-12-25

### Changed
- **Circuit 03 (`neon`) and Circuit 05 (`solar`) are restored to the original fully symmetric layouts** while `aurora`, `magma`, `cryo` stay untouched:
  - `neon` NEON METROPOLIS 霓虹都会: `shape: "grid"` chessboard eight-pass street grid (originally v8.5), `shapeParams {half:1480, dz:300, passes:8, bumps:[[1,340,220,130],[3,-200,220,130],[4,-520,220,130],[6,300,220,130]]}`, `generation {kind:"grid", seed:null, symmetric:true}`. 27 679.5 lap, 109.8 s estimate, halfWidth 43.95, 39 arrows, 4 jumps (arcs 110/118/112/110, chords 600.429/620.4434/600.4291/590.4219), 4 v8 bulwarks, 3 pulse gates, 0 dividers, elevation 90–488.1. Rotation + mirror symmetric.
  - `solar` DUNE EMPIRE 流金沙海: `shape: "rose"` six-petal dune rose (originally v8.5), `shapeParams {R0:1500, d:0.52, k:6, phase:0.2, swirl:0.35}`, `generation {kind:"rose", seed:null, symmetric:true}`. 22 049.5 lap, 85.3 s estimate, halfWidth 46.88, 31 arrows, 4 jumps (arcs 116/112/122/114, chords 605.6141/596.7055/625.328/599.9513), 4 v8 bulwarks, 6 sand pits, 0 dividers, elevation 90–454.5. Six-fold rotation symmetric (swirl only breaks mirror).
  - Both use `jumpPattern: "v8_bulwark"` / `obstaclePattern: "v8_bulwark"`; subtitles/taglines/lap km/lap sec/arrow counts in `client/src/config.js` restored to the symmetric originals. `magma` (random seed 13) and `cryo` (random seed 78) remain random; the legacy pattern sampler now resolves to **magma only** (`legacy_pattern_ids()` intersects the sampled pair with `shape=="random"` tracks).
- **Leaderboards are now independent per (track, mode).**
  - DB: `race_record.track VARCHAR(16) NOT NULL DEFAULT 'aurora'`; new indexes `idx_race_track_mode_total (track, mode, total_ms)`, `idx_race_track_mode_lap (track, mode, best_lap_ms)`, `idx_race_user_track_mode (user_id, track, mode)`; legacy rows backfilled to `aurora`. `SchemaUpgrader` (`ApplicationRunner`, idempotent) alters + indexes existing MySQL databases on boot; manual SQL and rollback documented in `docs/backend-api.md`.
  - Backend: new `TrackCatalog` (`aurora|magma|neon|cryo|solar`, invalid → 400, blank → `aurora`); `GameService.submitScore(track, mode, …)`, `leaderboard(track, mode, limit)`, `personalBest(userId, track, mode)`, `rankOf(userId, track, mode)`, `myRecords(userId, track, mode, limit)`; `RaceRecordRepository` writes/reads the 9-column row and adds track-scoped best/board/user queries.
  - REST: `GET /api/leaderboard?track=&mode=&limit=` (rows now include `track`), `GET /api/best?track=&mode=` (`{track, mode, best, bestLapMs, laps}`), `GET /api/me/records?track=&mode=&limit=` (blank = unfiltered), `POST /api/scores` accepts `track` and echoes `track`/`mode`. WebSocket `score` accepts `track`; `score_ack` adds `track`/`mode`.
  - Frontend: lobby fetches 5 tracks × 3 modes leaderboards/personal bests in parallel inside the existing 2.5 s boot budget; new map-first honour roll — five `.board-map` buttons (`#boardTabs`, English + Chinese names), `#boardCurrent`, `#boardsGrid` with three cards for the selected track. Each card shows the track's three star tiers, entrant count, and rows sorted ascending by total time with the current pilot highlighted (`YOU`); empty state text for no finishers.
- **Achievement stars moved from mode level to track level.**
  - Each of the 5 tracks owns three modes (`sprint` 1 lap, `circuit` 3 laps, `grandprix` 3 laps pro), each with 1★/2★/3★ thresholds on total time (inclusive bounds): 9★ per track, **45★ total** (fixed; `TRACK_COUNT` no longer scales anything).
  - `Progress` now returns `trackCount: 5`, `maxStarsPerTrack: 9`, `totalStars: 45`, `tracks[]` (`TrackProgress{track,name,nameZh,maxStars,earnedStars,modes[ModeProgress]}`) plus the flat 15-entry `modes[]` (each carrying `track`), and `skins[]`.
  - Frontend `_applyStarProgress` updates only the finished `(track, mode)` cell; mode cards show per-track stars, thresholds, and `${track} 个人最佳总用时`; ship dock note and rules modal explain the track-level star economy.
- **Ship prices recalculated for 45★ and kept strictly increasing:** `feisar 0★ (free)` → `overtone 4★` → `xstarfighter 8★` → `fighter 13★` → `ship03 19★` (paid total 44★, 1★ margin). Both the Java backend and the desktop offline store share the same table and error contract (free 400 / unknown 404 / owned 409 / insufficient 400 with remaining stars). Offline desktop no longer opens all ships by default: new profile defaults to Feisar, purchases are persisted in the local profile (`version 3`, `purchases[]`), and old v1/v2 profiles migrate (missing `track` → `aurora`, no purchases → Feisar only).

### Added
- `backend/src/main/java/com/snowrush/game/TrackCatalog.java`, `backend/src/main/java/com/snowrush/config/SchemaUpgrader.java`.
- `client/tests/track-packs.test.mjs` rewritten for v9.1: generator specs (`GRID_SPEC`, `ROSE_SPEC`, only-magma legacy pattern, random seeds 13/78), pack/index/manifest shape, symmetry metrics (rotation + mirror values and pairwise distance > 200 / corridor < 25%), ramp arcs/chords/tips, elevation and runtime wiring.
- `client/tests/v72-stars-shop.test.mjs` rewritten for track-level stars (5×3 rules, 45★, 0/4/8/13/19 prices, per-track leaderboards, board tab UI, offline store purchases). `desktop/tests/offline-store.test.mjs` + `server.test.mjs` extended with star-earning → unlock → deduction → rejection → persistence flows and profile migration. `.workbuddy/tools/e2e_desktop_v91.py` packaged-exe E2E.

### Verification
- `cd backend && mvn -B test`: 59/59 pass.
- `cd client && npm test`: 78/78 pass.
- `cd desktop && npm test`: 31/31 pass.
- `python tools/e2e_v85_tracks.py` (built `client/dist`): `BAD: []` for aurora (legacy, no v8 mechanics), magma (6 pads), neon (3 pulse gates, 39 arrows, 4 barriers), cryo (drift override 0.034/0.24), solar (6 hazards, 4 barriers).
- Packaged desktop exe E2E `.workbuddy/tools/e2e_desktop_v91.py`: `BAD: []` — new account owns only Feisar; lobby shows 5 map buttons/3 boards; API scores across tracks/modes give stars 3/1/2/2 → 8★/45★, neon+sprint leaderboard sorted (desk_v91 1:43.000, desk_v91b 1:50.000); switching map to aura/neon/solar isolates boards and thresholds; 8★ unlocks overtone (4★) → balance 4★, fighter(13★) blocked “还差 5★”, xstarfighter(8★) blocked “还差 4★” after purchase; clicking track 03 neon shows its per-track stars/personal bests; racing boots `race.html?track=neon` with the unlocked `overtone`; graceful relaunch persists purchase, 4★ balance, overtone, selected neon track and its board.
- New packaged exe SHA-256: `e83374756da6f632264fb9550cadf09d0a7f78e1f6dd3de595b0348397b7c97d` (`desktop/out/HexRush-0.2.0-win32-x64.sha256`). `app.asar` is 21.1 MB and contains `board-picker`, `board-map`, `boardTabs`, `45 STARS`, `track=` and the offline store prices 0/4/8/13/19.
- Docs updated: `README.md`, `docs/backend-api.md` (track params, Progress shape, full 15-row STAR_RULES table, fixed prices, `race_record.track` migration + rollback SQL), `docs/v8-five-circuits.md` (v9.1 spec), `docs/v7.2-drift-tracks-stars-shop.md` (superseded-model addendum).

## [9.0.1] - 2026-12-25

### Fixed
- **Desktop exe showed only the dark empty window (title + menu, no content) for about a minute after double-click.** Two causes:
  1. A user profile whose `settings.json` still has `mode: "online"` pointing at a stale LAN server (e.g. `https://10.43.226.174:8443`) plus a saved online login token. On boot the renderer called `_enterLobby()`, which awaited `GET /api/leaderboard` then `GET /api/best` for each of 3 modes sequentially (3 rounds) and then `GET /api/achievements` + `GET /api/shop` (round 4). The desktop online proxy only used `req.setTimeout()` (socket idle timeout), so a hanging TCP connect waited for the OS timeout (~21 s per round, ~63 s total) with an empty `body` → looked like a black screen.
  2. Secondary: `startLocalServer()` scanned 17861..17881 without excluding the phone-pairing ports 17862 (HTTPS) / 17863 (setup). When 17861 was busy (a second instance or another app), the game page was served from the TLS port 17862 and hung blank.

### Changed
- `desktop/main.cjs`: new `resolveOnlineState()` — before starting the local server (boot and `restartRuntime`) it calls `proxy.probe()` with `probeTimeoutMs: 2500`; if the online server is unreachable the runtime degrades to offline single-player (`runtime.mode = 'offline'`, `onlineError = "联机服务器不可达：…"`, offline phone pairing starts) instead of blocking the first screen. `settings.mode` is untouched, so online is retried on next launch / menu switch.
- `desktop/main.cjs` `startLocalServer()`: candidates exclude `DEFAULT_PAIR_HTTPS_PORT` (17862) and `DEFAULT_PAIR_SETUP_PORT` (17863).
- `desktop/online-proxy.cjs` `requestUpstream()`: hard total timeout (`setTimeout` + `req.destroy`) covering the TCP connect phase, clearing the timer on settle.
- `client/src/main.js`: with a saved token, `start()` (and the return-from-race path) first renders `ui.showBooting()`; `_enterLobby()` fetches leaderboard + personal best in parallel per mode, and each of the two read-only batches is bounded by `LOBBY_BOOT_TIMEOUT_MS = 2500` via `withinBootTimeout()` (falls back to empty data and renders the lobby, late responses never block the screen).
- `client/src/ui/ui.js` + `client/src/styles.css`: new `showBooting()` splash (`.boot-screen`, `.boot-card`, `.boot-bar`, `hr-boot-slide`).

### Added
- `client/tests/boot-resilience.test.mjs`, `desktop/tests/boot-resilience.test.mjs` (boot splash + parallel/timeout wiring; black-holed upstream probe returns `ETIMEDOUT` within the timeout window; healthy upstream still passes).

### Verification
- `cd client && npm test`: 76/76 pass. `cd desktop && npm test`: 29/29 pass.
- Packaged exe with the real default profile (`mode: online` → unreachable `10.43.226.174:8443`): log shows `联机服务器不可达，已降级为离线模式` at 2.76 s, `content 1280x720` at 3.0 s; screenshot at 8 s shows the logged-in offline lobby with all 5 circuit cards (previously ~63 s of empty dark window).
- With 17861 occupied: `server: http://127.0.0.1:17864 (mode: offline)` (17862/17863 skipped), login screen rendered normally.
- New exe SHA-256: `44ef8b564d9efae80ab0b05469ad2bdcce18dda7f2a10bd0b555d70b534d716f` (`desktop/out/HexRush-0.2.0-win32-x64.sha256`). Details: `docs/desktop-boot-fix.md`.

## [9.0.0] - 2026-12-25

### Changed
- **Circuit 01 (`aurora`) is once again the original v7 `AURORA VERTIGO`** (previously shown as `AURORA SECTOR`). The pack now carries `legacy.runtime = "legacy-v7-pipeline"`; `hexrush-trackpack.js` exits before publishing any v8 overrides, `hexrush-arena.js activePack()` and `Cityscape.applyTrackPack()` skip the v8 world for it. Runtime therefore uses the untouched v7 pipeline: original `collision-aurora.png` + `height-wide.png` (byte-identical to `design/legacy-v7/`, 0 repainted pixels), 268 route samples, original spawn, three original checkpoints, two amber capsule dividers (`divider-1/2`), four runtime MAGLEAP ramps (POLAR LEAP / AURORA LEAP / TITAN ASCENT / ZENITH SOAR) and the deep-space backdrop. No v8 arrows, boost pads, pulse gates or barriers. Lap 32.1 km, ~95 s.
- **Circuits 02–05 are now seeded random circuits** generated by `random_dense(seed)` in `tools/build-tracks.py` (sum of randomly chosen harmonics k∈3..14, random phase/amplitude, calm launch sector; `shape: "random"`, `generation: {kind:"random", seed, symmetric:false}`):
  - `magma` seed 13 — 21.5 km, 87.7 s, halfWidth 46.88, elevation 90–612.
  - `neon` seed 53 — 21.1 km, 86.4 s, halfWidth 43.95, elevation 90–393.
  - `cryo` seed 78 — 21.0 km, 94.4 s, halfWidth 43.95, elevation 90–385.
  - `solar` seed 104 — 20.9 km, 90.4 s, halfWidth 46.88, elevation 90–435.
  No rotation or mirror symmetry remains (minimum rotation mean-offset ≥ 222, reflection ≥ 190; radial CV 0.26–0.30); all ten track pairs stay spatially distinct (mean nearest ≥ 305, shared corridor ≤ 13.6%).
- **Two random circuits reuse the original v7 jump + obstacle pattern.** `LEGACY_PATTERN_SEED = 20261226` → `random.Random(seed).sample(ids, 2)` picks **magma** and **neon** (`legacyPattern.selectionSeed`). Both use the original four lip stations (0.075201 / 0.286716 / 0.45068 / 0.788839), arcs (160/140/125/100), ramp block (length 64, halfWidth 15, rise 12) and chord-to-lap ratio (chords 744/572/634/740 on magma, 731/562/623/726 on neon; flight 110–138 frames); their obstacles are two legacy capsule dividers (`inner 24, radius 11, topHeight 3.4, apron 7, outer = halfWidth − 1`, grid offsets 357.65 / 576.75, side −1 / +1) baked into the collision map and rendered by `hexrush-roadworks.js` through `buildV7Data().barriers = pack.dividers`. `buildJumpData()` uses halfWidth 15 for `jumps.pattern === "legacy"`, 17 otherwise.
- `cryo` and `solar` keep the v8 pattern: four optional energy bulwarks (`barriers`) + 17-wide prebaked ramps.
- Gameplay rules are unchanged on all four random circuits: magma `thermal_vents` 6 boost pads (0.9 / 70f / freePads 2); neon `checkpoint_pulse` 3 pulse gates (0.85 / 80f); cryo `drift_overcharge` (0.034 / 0.24); solar `sand_pits` 6 hazards (length 80, halfWidth 10, drag 1.6, minSpeed 0.35).
- `tools/build_legacy_aurora.py` exports `lapLength`, `gridDistance` and `obstacleProfile` into `LEGACY_PATTERN`; pack `name` is `AURORA VERTIGO`, `mechanics.type = "legacy"`, `jumps.pattern = "legacy"`, `physics = null`, `arrows/boosts/hazards/pulseGates = []`, `barriers = []`, `dividers = 2`. `generation: {kind:"legacy-v7-import", seed:null, symmetric:null}`.
- Manifests/indexes: `tracks-index.json`, `arena-tracks.json`, `track-*.json` now carry `shape`, `shapeParams`, `jumpPattern`, `obstaclePattern`, `dividerCount`, `obstacleCount`; `outputs.collision` adds `dividerPixels`; overview preview redrawn with divider caps.

### Added
- `client/tests/track-packs.test.mjs` rewritten for v9 (legacy verbatim maps, random geometry/non-symmetry/overlap metrics, seeded original-pattern selection, divider/ramp baked pixels, elevation and runtime wiring). `client/tests/v81-minimap-consistency.test.mjs` allows the original pattern's lip to sit just outside the road edge in the on-road projection check.
- `tools/e2e_v85_tracks.py` recognises the legacy runtime: aurora must not build v8 mechanics (`trackPack === null`, `HEXRUSH_ACTIVE_TRACK` present, spawn deck = `pack.spawn.y − 5`).

### Verification
- `cd client && npm test`: 74/74 pass.
- `cd desktop && npm test`: 26/26 pass.
- `tools/e2e_v85_tracks.py`: `BAD: []` for aurora/magma/neon/cryo/solar; screenshots confirm aurora renders the old AURORA VERTIGO start/finish and magma/neon draw the legacy capsule dividers while cryo/solar have none.

## [8.5.0] - 2026-12-24

### Changed
- **Track 01 restored from the v7.6 backup.** `aurora` is now imported verbatim from `design/legacy-v7/` (branch `backup/v7.6-pre-rebase`, commit `8e8ecc9472056b21f26d398170f9101494663ea5`): original `height-wide.png` terrain (52.8–862.2, max grade 47.5%), 268 route samples, original spawn, three original checkpoints and both split islands. `legacy` metadata records ref/commit/snapshot SHA-256 and the untouched-pixel count (1579 / 4194304).
- **Tracks 02–05 redesigned** with new topologies, art and one signature mechanic each (research notes in `docs/v8-five-circuits.md`):
  - `magma` CINDER CALDERA 赤焰火山 — eight-spoke caldera cog, basalt road / volcano sky / crater lava lake; mechanic `thermal_vents` (6 boost pads, 0.9 surge, 2 s cooldown).
  - `neon` NEON METROPOLIS 霓虹都会 — chessboard street grid, LED-panel road / rainy cyber sky / holograms; mechanic `checkpoint_pulse` (3 pulse gates, 0.85 surge).
  - `cryo` VERDANT MAW 幽林秘境 — eleven-bend vine wreath, moss road / dusk forest sky / ancient trees; mechanic `drift_overcharge` (drift charge 0.02→0.034, min release 0.30→0.24). The `cryo` id is kept for backend/storage compatibility.
  - `solar` DUNE EMPIRE 流金沙海 — six-petal dune rosette, sand road / noon desert sky / mesas; mechanic `sand_pits` (6 outside-corner pits, drag 1.6, floor speed 0.35).
- New art layers in `hexrush-trackpack.js`: road patterns `basalt/cyber/moss/sand`, backdrops `volcano/cyber/forest/desert`, matching ground textures and non-city scenery builders (`buildVolcanoScenery`, `buildForestScenery`, `buildDesertScenery`), plus mechanic meshes/textures and `buildMechanics` / `updateMechanics` (wired before `updateWorld` in `hexrush-arena.js`).
- **Minimap now always matches its circuit.** Single-player `loadTrackData(trackId)` reads `arena-tracks.json` by id (v7 snapshot only as fallback) and `showHUD(mode, ship, trackId)` is called with the active track; online `_loadTracks()` indexes by `id` (falling back to `trackId`). `map.js` additionally draws split islands, boost pads, sand pits, pulse gates and full jump ramps (foot→lip wedge + dashed landing path) and colours each map with its own `road`/`sky`/`accents`.

### Fixed
- Pulse gates carried no local frame (`tx/tz/rx/rz`), so the crossing test evaluated to `NaN` and the gate could never fire (and the ring rotation was `NaN`). `build_pulse_gates` now emits the checkpoint frame, and `ensureFrame()` in the runtime derives a tangent from the route for older packs.
- `arena-tracks.json` payloads only carried `trackId`, which left the online `tracksById` index empty and pinned the online minimap to track 01. Payloads now carry `id` (plus `halfWidth`, full `elevation`, mechanic parameters and gate frames).
- JSON output normalises `-0.0` so the JS payloads compare equal to the Python-side values.
- **Tracks 02 and 05 could not start at all** (engine init threw `… is not a constructor` / `Cannot read properties of undefined (reading 'set')`): the bundled three.js is r50, which exports no `CircleGeometry` / `ConeGeometry` and whose `Texture` has no `center` / `rotation`. The volcano crater discs and the desert dust devils now use hand-built `discGeometry` / `coneGeometry`, and the sand-pit swirl spins by rotating the quad's UVs instead of the texture.
- Track-specific physics (cryo's overcharged drift gauge) is applied as soon as the world is built, not only inside the per-frame update, so it holds before the first frame and in paused states.
- **Minimap boost pads and sand pits were drawn about five times too small** (`_quad` treated a minimum *pixel* size as world units and projected it again, leaving ~3 px marks). `patchQuad()` now converts the pixel minimums back to world units; both features are clearly visible again.
- Boost pads use a hot cream fill with a dark outline so they stay legible on magma's orange road.

### Added
- `client/tests/v81-minimap-consistency.test.mjs`: pack ↔ arena payload equality, every feature on the road and inside the canvas, pulse-gate frame validity, stub-canvas rendering of all five tracks, HUD/lobby track wiring, and metadata consistency across `config.js` / `tracks-index.json` / `arena-tracks.json`.
- HUD track pill (track name + mechanic), lobby/hero-map mechanic tags and per-track hero legend entries.

## [8.4.0] - 2026-12-24

### Added
- Standalone desktop `HexRush.exe` can now pair a phone as a real-time gyroscope controller with no Java backend, MySQL or internet connection. Click **连接手机手柄** in the single-player lobby, scan the QR with the phone's system browser on the same Wi‑Fi/hotspot, install the generated HexRush local root CA once, then open the HTTPS controller page.
- New `desktop/pair-hub.cjs` (4-digit codes 5000–9999, 10-minute sliding TTL, token/user checks, paired notification, input/event/race_state whitelist clamp forwarding, reconnect), `desktop/pair-certs.cjs` (pure-JS node-forge CA + IP-SAN server certificate in `userData/pairing/certs`, reuse and CA-preserving re-sign on IP change), and `desktop/pairing.cjs` (LAN HTTPS+WSS on 17862, HTTP certificate bootstrap on 17863, only `/controller*` and `/ws?role=controller` exposed; private Wi‑Fi/Ethernet IPv4 selection that skips proxy/VPN adapters).
- Desktop `POST /api/pair` now returns a real pairing code and bootstrap URL; the PC player WebSocket is served on the existing loopback game server (`/ws?role=player`) and the standalone client derives its `wsBase` from the same origin. Offline APIs and the game page remain loopback-only.

### Changed
- `desktop/scripts/sync-game.mjs` copies the zero-build `controller/` runtime pages into the packaged app; `desktop/main.cjs` starts the pairing service independently of the game so a LAN/port/certificate failure never blocks single-player, and reports the reason via `/api/pair`.
- Standalone pairing UI explains the one-time root-certificate install; `controller/setup.html` wording now covers both desktop single-player and backend arena flows.
- Tests: desktop suite grows to 21 tests (pair hub protocol/clamping/reconnect/expiry, real TLS + WSS end-to-end using the downloaded CA without skipping verification, interface scoring, CA/certificate rotation); client adds v8.4 endpoint/UI regression tests.

## [8.3.0] - 2026-12-24

### Changed
- Steeper, multi-crest elevation for all five circuits: `GRADE_MAX` 0.095 → 0.16, `ELEV_SPAN_MAX` 920, `ELEV_MIN_RANGE` 280; new per-track `elevation.terms` give `aurora` 90–732 (642 range, 3 crests), `magma` 90–610 (520, 4), `neon` 90–401 (311, 6), `cryo` 90–544 (454, 5), `solar` 90–399 (309, 7).
- Optional jumps: bulwark now spans only the kicker corridor (`BULWARK_HALF = 19.6`) instead of nearly the whole road; both side lanes keep `bypass = halfWidth - halfSpan` (24.3–27.3) fully drivable (`BYPASS_MIN = 24`, `barriers[].optional = true`). Jumping clears the gate; driving around is equally valid.
- Clarity: engine renders at `renderPixelRatio = max(2.0, min(2.5, dpr))` when quality >= 2; ship material now uses per-pixel lighting (`perPixel: true`, `normalScale 1.25`, `shininess 58`, `ambient 0x5a5a5a`) in `Cityscape.js`.
- Regenerated all height/collision maps, `track-packs.js`, manifests, `tracks-index.json`, `arena-tracks.json`, overview preview; updated `TRACKS` copy, docs (v8.3 section) and README.
- Tests updated: barrier `optional/halfSpan/bypass` geometry + both side lanes open at the bulwark and beside the ramp; elevation range/grade/crest-count assertions per new profiles; clarity test checks new supersampling formula and per-pixel ship material.

## [8.3.0] - 2026-12-24

### Changed
- Steeper, multi-crest elevation for all five circuits: `GRADE_MAX` 0.095 → 0.16, `ELEV_SPAN_MAX` 920, `ELEV_MIN_RANGE` 280; new per-track `elevation.terms` give `aurora` 90–732 (642 range, 3 crests), `magma` 90–610 (520, 4), `neon` 90–401 (311, 6), `cryo` 90–544 (454, 5), `solar` 90–399 (309, 7).
- Optional jumps: bulwark now spans only the kicker corridor (`BULWARK_HALF = 19.6`) instead of nearly the whole road; both side lanes keep `bypass = halfWidth - halfSpan` (24.3–27.3) fully drivable (`BYPASS_MIN = 24`, `barriers[].optional = true`). Jumping clears the gate; driving around is equally valid.
- Clarity: engine renders at `renderPixelRatio = max(2.0, min(2.5, dpr))` when quality >= 2; ship material now uses per-pixel lighting (`perPixel: true`, `normalScale 1.25`, `shininess 58`, `ambient 0x5a5a5a`) in `Cityscape.js`.
- Regenerated all height/collision maps, `track-packs.js`, manifests, `tracks-index.json`, `arena-tracks.json`, overview preview; updated `TRACKS` copy, docs (v8.3 section) and README.
- Tests updated: barrier `optional/halfSpan/bypass` geometry + both side lanes open at the bulwark and beside the ramp; elevation range/grade/crest-count assertions per new profiles; clarity test checks new supersampling formula and per-pixel ship material.

## [8.2.1] - 2026-12-24

### Changed
- Road and shoulder procedural textures rasterised at 2x resolution (`roadTexture` 1024x2048, `shoulderTexture` 256x1024) in `hexrush-trackpack.js`; texture anisotropy raised to 16 (and engine cap to 16 at quality >= 2) so the deck stays crisp in large/hi-dpi windows where the road fills the view.
- Rebuilt client bundle and resynced static assets under `backend/src/main/resources/static/game`.

## [8.2.0] - 2026-12-24

### Added
- 3D elevated viaduct elevation for all five circuits (`tools/build-tracks.py` `make_elevation`, `road_elevation_field`, `scipy.spatial.cKDTree`):
  - Each circuit carries its own periodic elevation profile (`elevation.terms`: tanh-shaped sine harmonics; terraced plateaus + ramps), auto-scaled so the steepest ramp is `GRADE_MAX = 0.095` (9.5%) and lifted to `ELEV_FLOOR = 90`.
  - Achieved deck heights: `aurora` 90–487 (397 range), `magma` 90–369 (279), `neon` 90–397 (307), `cryo` 90–415 (325), `solar` 90–378 (288); station-grade ≤ 0.097.
  - `height.png` now stores the absolute elevated deck height on every road/shoulder pixel (ramp wedges add `rise` on top of `footDeck/lipDeck`); jump descriptors (`footDeck`, `lipDeck`, `targetDeck`, `launchDeckY`), gates, spawn (`deck + 5`) and arrows follow the same profile.
  - Pack/manifest outputs: `routeY` (N+1 deck heights), `elevation {min,max,range,maxGrade,terms}`, `tracks-index.json` / `arena-tracks.json` elevation summary; preview PNG draws a per-track elevation sparkline.
- Runtime assembly in `hexrush-trackpack.js`: `DATA.route[i][2]` carries `routeY`; road/shoulder/skirt/edge-rail meshes follow deck height; `buildPiers()` adds concrete-style bents (cap beam + two legs + tall-pier glow collars) every 8 stations; `terrainHeight()` carves a canyon/embankment (`deck - 22 - 0.85·d`, floor 5) inside `halfWidth + 205`; denser ground mesh (`160×160`).
- Higher themed terrain ridges (amounts 150–210) and taller skyline towers (170–730) so the viaducts read against the landscape.
- Tests: `v8.2 立体盘旋高架…` verifies `routeY`/manifest consistency, per-station grade, distinct ranges/crest counts, baked height map vs profile, spawn and ramp heights; runtime/generator marker assertions extended.

### Changed
- Regenerated all five `height.png` maps, `data/track-packs.js`, `tracks-index.json`, `arena-tracks.json`, manifests, `tracks-v8-overview.png`.
- Updated single-player `TRACKS` subtitles/taglines, `docs/v8-five-circuits.md` (v8.2 section, elevation columns) and README v8 summary.

## [8.1.0] - 2026-12-24

### Added
- Spiral route upgrade for all five circuits:
  - `aurora` becomes a true double spiral vortex (`spiral_double_dense`: outward arm, outer hairpin, half-pitch interleaved inward arm, inner hairpin).
  - `magma`, `neon`, `cryo`, `solar` receive a vortex shear (`swirl_dense`, `phi += k * r / 1000`) on 7-blade star, city grid, 5-petal rose and 8-arm cog layouts; pairwise route `mean nearest` stays 210–587 with same-corridor ≤ 26.1%.
- Themed off-circuit 3D scenery in `hexrush-trackpack.js`: ~58 facade-textured skyline towers with roof beacons, 32 floating glow orbs, and per-theme landmarks — aurora ice spires + high aurora ribbons, magma volcano cones with crater rings/plumes + basalt pillars + embers, neon holo billboards + floating neon rings, cryo crystal clusters + translucent monoliths + floating gems, solar giant orbital rings + tracking solar collector towers + satellites. All placed clear of the driving corridor and animated in `updateWorld`.
- Tests cover scenery builders, swirl generators and straight-arrow top-up.

### Fixed
- Ramp height-map raster now pads one map pixel (2.5 world units) past lip/foot so rounded sample pixels are always inside the raised wedge.
- Circuits with only a few straight stretches top up straight direction arrows from their calmest stations to guarantee ≥ 8.

### Changed
- Regenerated `data/track-packs.js`, `tracks-index.json`, `arena-tracks.json`, `design/exports/*`, `tracks-v8-overview.png`, texture maps and single-player `TRACKS` metadata (lap lengths 20.8–27.5 km, estimates 80.9–99.5 s).
- Updated `docs/v8-five-circuits.md` with spiral specs and scenery inventory.

## [8.0.0] - 2026-12-24

### Added
- Five offline-baked 3D future circuits (`aurora`, `magma`, `neon`, `cryo`, `solar`) generated by `tools/build-tracks.py`:
  - 21–27 km closed layouts, estimated lap 91.5–104.4 s, minimum radius ≥ 123, minimum self-clearance ≥ 176.
  - Four pre-baked flyable kicker ramps + four energy bulwarks per circuit (collision `R=160`, bypass lanes beside them).
  - 24–39 ground direction arrows per circuit (4 `JUMP`, ≥ 2 left + ≥ 2 right turn arrows, straight chevrons).
  - Per-circuit theme: surface pattern, sky backdrop, palette, lights, ship Aero Kit and trail colours.
- `client/public/hexgl/hexrush-trackpack.js` runtime adapter (`?track=<id>`): maps pack data to legacy globals, publishes `HEXRUSH_PHYSICS_URLS`, builds 3D sky dome, themed terrain, road/shoulders/skirts, arrows, barriers and animations.
- Pre-baked jump path in `hexrush-jumps.js` (`preparePrebaked`) so ramp physics comes straight from the baked height/collision PNGs.
- Five-circuit picker in the arena home page (`arena-tracks.json` metadata, themed minimap with arrows/jumps/barriers) and in the single-player lobby; `trackId` carried through REST create-room, room view, `race_started`, engine iframe URL and bridge telemetry.
- Backend room `trackId` (default `aurora`, whitelist validation, legacy 3-arg `createRoom` kept).
- Tests: `client/tests/track-packs.test.mjs` (pack data, PNG physics decode + SHA-256, runtime wiring) and `ArenaServiceTest.v8TrackSelectionIsStoredAndBroadcastWithTheRoom`.
- Docs: `docs/v8-five-circuits.md`, README v8 summary, `design/previews/tracks-v8-overview.png`.

### Changed
- `Cityscape.js` loads pack physics maps via `packPhysics()` and hides legacy Cityscape meshes when a pack is active.
- `hexrush-arena.js` skips legacy Aurora curtains/planet/stars/arch/runway and terrain elevation edit when a pack is active; theme-driven lighting and ship colours.
- `hexrush-sectors.js` gantry titles follow the active circuit name.
- `race-bridge.js` reports `trackId` / `trackName` in `ready`, `started`, telemetry and debug snapshot; validates boot `trackId`.
- Single-player client loads `race.html?v=8&track=<id>` and exposes track selection in the lobby.

### Removed
- Temporary route-tuning scripts and prototype preview artefacts.

"""v8.5 track smoke test: boot the real race.html engine for each of the five circuits.

Checks per track:
  * engine reaches `ready` with the requested pack (no page errors);
  * mechanics were built and match the pack data (pads / hazards / gates);
  * every pulse gate has a finite local frame and a finite ring rotation;
  * ship spawns at the pack spawn point and physics maps loaded.
Exit code 0 only when every track passes.
"""
import os, sys, time, json, threading, functools, http.server
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
DIST = os.path.join(ROOT, 'client', 'dist')
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
TRACKS = ['aurora', 'magma', 'neon', 'cryo', 'solar']


class Quiet(http.server.SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True


PROBE_JS = r"""
() => {
  const g = window.hexGL;
  const pack = window.HEXRUSH_TRACK_PACKS[window.HEXRUSH_TRACK_ID];
  const out = { id: window.HEXRUSH_TRACK_ID, packKeys: pack ? Object.keys(pack).length : 0 };
  const arenaState = g && g.components && g.components.arena;
  const mech = arenaState && arenaState.trackPack && arenaState.trackPack.mechanics;
  out.mech = mech ? {
    pads: mech.pads.length, hazards: mech.hazards.length, gates: mech.gates.length,
    rings: mech.rings.length, physics: mech.physics || null,
    padFrames: mech.pads.every((p) => [p.data.tx, p.data.tz, p.data.rx, p.data.rz].every(Number.isFinite)),
    hazardFrames: mech.hazards.every((h) => [h.data.tx, h.data.tz, h.data.rx, h.data.rz].every(Number.isFinite)),
    gateFrames: mech.gates.every((x) => [x.data.tx, x.data.tz, x.data.rx, x.data.rz].every(Number.isFinite)),
    ringRotFinite: mech.gates.every((x) => Number.isFinite(x.ring.rotation.y)),
    padMeshes: mech.pads.filter((p) => p.mesh && p.mesh.geometry && p.mesh.geometry.vertices.length === 4).length,
    hazardMeshes: mech.hazards.filter((h) => h.mesh && h.mesh.geometry && h.mesh.geometry.vertices.length === 4).length,
    ringMeshes: mech.gates.filter((x) => x.ring && x.halo).length,
  } : null;
  out.packCounts = pack ? {
    boosts: (pack.boosts || []).length, hazards: (pack.hazards || []).length, pulseGates: (pack.pulseGates || []).length,
    dividers: (pack.dividers || []).length, arrows: (pack.arrows || []).length, barriers: (pack.barriers || []).length,
    jumps: pack.jumps && pack.jumps.ramps ? pack.jumps.ramps.length : 0,
    halfWidth: pack.halfWidth, lapLength: pack.lapLength,
  } : null;
  out.spawn = pack ? pack.spawn : null;
  out.legacyRuntime = pack && pack.legacy ? pack.legacy.runtime : null;
  out.trackPackNull = !(arenaState && arenaState.trackPack);
  out.activeTrackPresent = !!window.HEXRUSH_ACTIVE_TRACK;
  out.ship = (() => {
    const sc = g && g.components && g.components.shipControls;
    if (!sc) return null;
    return { present: true, driftChargeRate: sc.driftChargeRate, driftMinCharge: sc.driftMinCharge };
  })();
  out.maps = (() => {
    const lib = g && g.track && g.track.lib;
    const h = lib && lib.get('analysers', 'track.cityscape.height');
    const c = lib && lib.get('analysers', 'track.cityscape.collision');
    return { height: !!(h && h.pixels && h.pixels.width === 2048), collision: !!(c && c.pixels && c.pixels.width === 2048) };
  })();
  out.spawnOnMap = (() => {
    const lib = g && g.track && g.track.lib;
    const h = lib && lib.get('analysers', 'track.cityscape.height');
    if (!h || !pack) return null;
    const px = h.pixels, ratio = g.collisionPixelRatio || 2048 / 6000;
    const ix = Math.round(px.width / 2 + pack.spawn.x * ratio), iy = Math.round(px.height / 2 + pack.spawn.z * ratio);
    const i = (iy * px.width + ix) * 4, v = px.data[i] + px.data[i + 1] * 255 + px.data[i + 2] * 65025;
    return v < 16777 ? +(v / 10 - 1).toFixed(1) : null;
  })();
  return out;
}
"""


def main():
    httpd = Server(('127.0.0.1', 0), functools.partial(Quiet, directory=DIST))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{httpd.server_address[1]}'
    bad = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True,
            args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
                  '--autoplay-policy=no-user-gesture-required', '--mute-audio'])
        for tid in TRACKS:
            errors = []
            page = browser.new_page(viewport={'width': 1280, 'height': 720})
            page.on('pageerror', lambda e, errs=errors: errs.append('PAGEERROR: ' + str(e)))
            page.goto(f'{base}/hexgl/race.html?arena=1&track={tid}', wait_until='load')
            page.wait_for_timeout(400)
            page.evaluate(
                "window.postMessage({source:'hexrush-host', type:'boot', quality:1, width:1280, height:720, hud:false, shipId:'feisar', trackId:'%s'}, '*')" % tid)
            ready = False
            for _ in range(400):
                try:
                    if page.evaluate("window.__hexRushFrame && window.__hexRushFrame.snapshot().ready"):
                        ready = True
                        break
                except Exception:
                    pass
                time.sleep(0.3)
            if not ready:
                bad.append(f'{tid}: engine never became ready; errors={errors[:3]}')
                page.close()
                continue
            res = page.evaluate(PROBE_JS)
            page.close()
            print(f'--- {tid} ---')
            print(json.dumps(res, ensure_ascii=False))
            if errors:
                bad.append(f'{tid}: page errors {errors[:3]}')
            if res['id'] != tid:
                bad.append(f"{tid}: loaded pack {res['id']}")
            m, pc = res['mech'], res['packCounts']
            legacy = res.get('legacyRuntime') == 'legacy-v7-pipeline'
            if legacy:
                # v9: circuit 01 is the untouched v7 AURORA VERTIGO, running through the legacy pipeline.
                if tid != 'aurora':
                    bad.append(f'{tid}: unexpected legacy runtime')
                if m:
                    bad.append(f'{tid}: legacy circuit must not build v8 mechanics (trackPack={m})')
                if not res.get('trackPackNull'):
                    bad.append(f'{tid}: v8 trackPack should be inactive for legacy aurora')
                if not res.get('activeTrackPresent'):
                    bad.append(f'{tid}: HEXRUSH_ACTIVE_TRACK missing for legacy aurora')
                if res.get('spawnOnMap') is None:
                    bad.append(f'{tid}: legacy spawn point is not on valid deck pixels')
                elif abs(res['spawnOnMap'] - (res['spawn']['y'] - 5)) > 1.5:
                    bad.append(f"{tid}: legacy spawn deck {res['spawnOnMap']} != pack.spawn.y-5 {res['spawn']['y'] - 5}")
            elif not m:
                if tid == 'aurora':
                    bad.append(f'{tid}: legacy runtime marker missing (mechanics not built)')
                else:
                    bad.append(f'{tid}: mechanics not built')
            else:
                if tid == 'aurora':
                    bad.append(f'{tid}: aurora must run on the legacy pipeline')
                if m['pads'] != pc['boosts'] or m['hazards'] != pc['hazards'] or m['gates'] != pc['pulseGates']:
                    bad.append(f'{tid}: mechanic counts {m} vs pack {pc}')
                if not (m['padFrames'] and m['hazardFrames'] and m['gateFrames']):
                    bad.append(f'{tid}: non-finite mechanic frame')
                if not m['ringRotFinite']:
                    bad.append(f'{tid}: pulse gate ring rotation is NaN')
                if m['padMeshes'] != m['pads'] or m['hazardMeshes'] != m['hazards'] or m['ringMeshes'] != m['gates']:
                    bad.append(f'{tid}: mechanic meshes missing')
            if not res['maps']['height'] or not res['maps']['collision']:
                bad.append(f'{tid}: physics maps not loaded {res["maps"]}')
            if res['spawnOnMap'] is None:
                bad.append(f'{tid}: spawn point is not on valid deck pixels')
            s = res['ship']
            if not s or not s.get('present'):
                bad.append(f'{tid}: shipControls missing')
            pc_phys = (m or {}).get('physics')
            if pc_phys and s and s.get('driftChargeRate') != pc_phys.get('driftChargeRate'):
                bad.append(f"{tid}: drift physics override not applied ({s.get('driftChargeRate')} vs {pc_phys.get('driftChargeRate')})")
        browser.close()
    print()
    if bad:
        print('BAD:')
        for b in bad:
            print(' -', b)
        raise SystemExit(1)
    print('BAD: []')


if __name__ == '__main__':
    main()

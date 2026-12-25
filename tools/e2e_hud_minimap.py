"""HUD minimap E2E: the single-player HUD minimap must be the selected track's map.

Flow: mock API -> login -> pick a track in the lobby -> start a sprint -> wait for the
HUD -> read the HUD minimap canvas and compare it against reference renders of all five
tracks (same canvas size / options). The best match must be the selected track.
"""
import os, sys, time, json, threading, functools, http.server
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
DIST = os.path.join(ROOT, 'client', 'dist')
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'


class Quiet(http.server.SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True


MATCH_JS = r"""
async (selected) => {
  const mod = await import('/arena/js/map.js');
  const data = await (await fetch('/hexgl/data/arena-tracks.json', { cache: 'no-store' })).json();
  const hud = document.querySelector('#hud-map-canvas');
  if (!hud) return { error: 'no hud map canvas' };
  const rect = hud.getBoundingClientRect();
  const w = Math.round(rect.width) || hud.width, h = Math.round(rect.height) || hud.height;
  const grab = (canvas) => {
    const c = document.createElement('canvas');
    c.width = 48; c.height = 36;
    const g = c.getContext('2d');
    g.drawImage(canvas, 0, 0, 48, 36);
    return g.getImageData(0, 0, 48, 36).data;
  };
  const a = grab(hud);
  const scores = {};
  for (const id of data.order) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.style.width = w + 'px'; c.style.height = h + 'px';
    c.style.position = 'fixed'; c.style.left = '-9999px'; c.style.top = '0';
    document.body.appendChild(c);
    const map = new mod.TrackMap(c, data.tracks[id], { padding: 14, labels: false });
    map.resize();
    map.draw([], 0);
    const b = grab(c);
    c.remove();
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    scores[id] = Math.round(diff / (a.length / 4));
  }
  const best = Object.entries(scores).sort((x, y) => x[1] - y[1])[0][0];
  return {
    size: [w, h], best, selected, scores,
    pill: document.querySelector('#hud-track-name')?.textContent || null,
    mech: document.querySelector('#hud-track-mech')?.textContent || null,
    blank: a.every((v, i) => i % 4 === 3 || v < 12),
  };
}
"""


def main(track='neon'):
    httpd = Server(('127.0.0.1', 0), functools.partial(Quiet, directory=DIST))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{httpd.server_address[1]}'
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True,
            args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio'])
        page = browser.new_page(viewport={'width': 1280, 'height': 720})
        page.on('pageerror', lambda e: errors.append('PAGEERROR: ' + str(e)))

        def on_route(route):
            path = '/' + route.request.url.split('://', 1)[1].split('/', 1)[1]
            if path.startswith('/api/auth/'):
                body = json.dumps({'token': 'mock-token', 'user': {'id': 1, 'username': 'tester', 'nickname': 'Tester', 'points': 0}})
            elif path.startswith('/api/leaderboard'):
                body = json.dumps([])
            elif path.startswith('/api/best'):
                body = json.dumps({'mode': 'sprint', 'best': None, 'bestLapMs': None})
            else:
                route.fulfill(status=404, content_type='application/json', body='{}')
                return
            route.fulfill(status=200, content_type='application/json', body=body)
        page.route('**/api/**', on_route)

        page.goto(base + '/index.html', wait_until='load')
        page.wait_for_timeout(400)
        page.fill('#username', 'tester01')
        page.fill('#password', 'secret123')
        page.click('#submit-btn')
        page.wait_for_selector('.mode-card[data-mode="sprint"]', timeout=15000)
        opt = page.query_selector(f'.track-option[data-track="{track}"]')
        if not opt:
            raise SystemExit(f'lobby has no track option for {track}')
        opt.click()
        page.wait_for_timeout(200)
        page.click('.mode-card[data-mode="sprint"]')
        page.wait_for_selector('#hud-map-canvas', timeout=30000)
        # give the async track fetch + TrackMap a moment to paint
        page.wait_for_timeout(2500)
        res = page.evaluate(MATCH_JS, track)
        shot_dir = os.path.join(ROOT, '.workbuddy', 'tools', 'out')
        os.makedirs(shot_dir, exist_ok=True)
        page.screenshot(path=os.path.join(shot_dir, f'hud-{track}.png'))
        browser.close()
    print(json.dumps(res, ensure_ascii=False))
    print('page errors:', errors[:5])
    if res.get('error'):
        raise SystemExit(1)
    if res['blank']:
        raise SystemExit('HUD minimap is blank')
    if res['best'] != track:
        raise SystemExit(f"HUD minimap matches {res['best']}, expected {track}")
    print('OK: HUD minimap matches', track)


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'neon')

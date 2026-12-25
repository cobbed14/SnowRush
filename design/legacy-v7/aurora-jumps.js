/*
 * HexRush v5 · Aurora Vertigo — MAGLEAP flight-ramp definitions.
 *
 * The four former narrow sky-bridges (v3/v4) are retired. Their old
 * leave/merge anchors on the original Cityscape collision centreline are
 * reused as optional launch / landing sites across open sky:
 *
 *   launch lip  = old shortcut leave point, pushed out to the new wide-deck edge
 *   landing pad = old shortcut merge point + 28 world units inside the deck
 *   trajectory  = straight chord in plan + parabolic altitude arc (`arc`)
 *
 * No bridge is painted into the collision or height map any more: flight is
 * resolved by ShipControls' jumpSystem while airborne, and the landing zone
 * is ordinary widened roadway.
 */
window.HEXRUSH_JUMPS = {
  version: 5,
  name: 'MAGLEAP',
  subtitle: '磁跃飞坡 · 凌空近道',
  note: 'Decorative + flight gameplay data only; terrain elevation still comes from the live height map.',
  ramp: {
    length: 64,          // world units from ramp foot to launch lip
    halfWidth: 15,       // full ramp deck width = 30
    rise: 12,            // lip height above the local runway deck
    landingInset: 28,    // landing target distance inside deck from widened merge edge
    lipScan: 55,         // max world distance scanned from old leave point to the widened edge
    minLaunchSpeed: 1.15,// internal speed units/frame (115 km/h on HUD)
    cruiseSpeed: 5.4,    // preferred horizontal speed while flying (540)
    minFlightFrames: 110,
    maxFlightFrames: 230
  },
  jumps: [
    {
      id: 'aurora', name: 'AURORA LEAP', nameZh: '极光飞跃', tip: '高空飞跃 · 直达下层回环',
      short: 'AURORA', tLeave: 0.04722222222222222, tMerge: 0.9555555555555556, arc: 140
    },
    {
      id: 'titan', name: 'TITAN ASCENT', nameZh: '泰坦跃升', tip: '喷射爬升 · 登上泰坦高台',
      short: 'TITAN', tLeave: 0.05, tMerge: 0.9555555555555556, arc: 125
    },
    {
      id: 'polar', name: 'POLAR LEAP', nameZh: '极地飞跃', tip: '凌空切弯 · 落点下层直道',
      short: 'POLAR', tLeave: 0.03888888888888889, tMerge: 0.9638888888888889, arc: 160
    },
    {
      id: 'zenith', name: 'ZENITH SOAR', nameZh: '天顶跃升', tip: '爬升飞跃 · 直抵霜冠上层',
      short: 'ZENITH', tLeave: 0.03611111111111111, tMerge: 0.9611111111111111, arc: 100
    }
  ]
};

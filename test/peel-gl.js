// Peel stack, WebGL edition: the same pile of cover cards, physics and choreography as ../peel-stack.js,
// drawn on one WebGL canvas instead of hundreds of 3D-transformed page elements.
//
// Each cover is one mesh: a front and a back sheet that bend as a smooth curve (no visible strips), a thin
// edge band around the rounded outline, per-pixel light and gloss, and soft shadows drawn as blurred quads.
// The simulation (springs, flight, collisions, timing) is unchanged; only drawing and tapping differ.
//
//   if (await canUseWebGL(firstCoverUrl)) { const stack = createPeelStack({ stage, anchor, covers, params }); }
//
// stage   element that becomes a full-screen layer (created by the caller, empty)
// anchor  function returning the screen point { x, y } where the pile sits
// covers  front images (URLs), oldest first; the last one is on top. They must allow CORS (WebGL textures).

export const DEFAULTS = {
  size: 125, thick: 2, radius: 12, stackGap: 0, jitter: 7.5,
  hardness: 0.26, reflection: 0.4, shininess: 19, squash: 8,
  backBlur: 8,
  peel: 0.2, peelTilt: 38,
  power: 1400, spread: 75, zKick: 400,
  gravity: 650, drag: 0.006, flutter: 320, flutterHz: 1.2, sway: 38,
  spin: 500, spinDrag: 1.8, settleSpin: 90,
  bounce: 0.3, friction: 0.3,
  burstLength: 2.6, burstEase: 1.5, endPower: 0.4,
  startPause: 0.7, refillPause: 2,
  dropHeight: 200, dropFall: 0.45, dropGap: 0, dropMax: 2, dropTurn: 10, dropSettle: 0.7,
  dropShadow: 0.8, dropBlur: 0.5, dropTilt: 0, dropDrift: 15, dropImpact: 2.05,
  dropSpread: 1.5, dropEaseIn: 0, dropEaseOut: 0, dropBounce: 15,
  pileMax: 20,
  nudge: 0.5, nudgeLift: 40, nudgeTurn: 10, nudgeTime: 1.3, nudgeEvery: 7
};

const STRUCTURAL = ['size', 'thick', 'radius', 'jitter', 'backBlur'];
const DEG = Math.PI / 180;
const SEG = 6, HALF = SEG / 2;
const MAX_BEND = 28;
const STEP = 1 / 240;
// Rebuilding the pile: covers drop onto it from in front of the screen, as if from straight above with the
// camera overhead. One leaves every dropGap seconds (a long pile speeds up so the drop stays under dropMax),
// falls for dropFall, lands on the cover below, then turns into its resting angle over dropSettle.
const popGap = (P, n) => Math.min(P.dropGap, P.dropMax / Math.max(1, n));

// cubic-bezier(x1, 0, x2, 1) easing, like CSS: easeIn pulls x1 right (slow start), easeOut pulls x2 left (soft landing)
function bezierEase(easeIn, easeOut, v) {
  const x1 = easeIn, x2 = 1 - easeOut;
  const bx = t => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = t => 3 * (1 - t) * t * t + t * t * t;
  let lo = 0, hi = 1, t = v;
  for (let i = 0; i < 24; i++) { t = (lo + hi) / 2; if (bx(t) < v) lo = t; else hi = t; }
  return by(t);
}
const LIGHT = (() => { const l = [-0.35, -0.6, 0.72]; const m = Math.hypot(...l); return l.map(v => v / m); })();

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- small vector / rotation helpers ----------
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const col = (R, i) => [R[0][i], R[1][i], R[2][i]];
const mulMV = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
const mulMM = (A, B) => A.map(row => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
// rotation by angle (radians) around a unit axis (Rodrigues)
function axisMatrix([x, y, z], a) {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c]
  ];
}
const mulMtV = (R, v) => [R[0][0] * v[0] + R[1][0] * v[1] + R[2][0] * v[2], R[0][1] * v[0] + R[1][1] * v[1] + R[2][1] * v[2], R[0][2] * v[0] + R[1][2] * v[1] + R[2][2] * v[2]];

// CSS rotateX(a) rotateY(b) rotateZ(c), y pointing down
function eulerMatrix(rx, ry, rz) {
  const a = rx * DEG, b = ry * DEG, g = rz * DEG;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return [
    [cb * cg, -cb * sg, sb],
    [ca * sg + sa * sb * cg, ca * cg - sa * sb * sg, -sa * cb],
    [sa * sg - ca * sb * cg, sa * cg + ca * sb * sg, ca * cb]
  ];
}
function quatMatrix([w, x, y, z]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
  ];
}
function matrixQuat(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  let q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [s / 4, (R[2][1] - R[1][2]) / s, (R[0][2] - R[2][0]) / s, (R[1][0] - R[0][1]) / s];
  } else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) {
    const s = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2;
    q = [(R[2][1] - R[1][2]) / s, s / 4, (R[0][1] + R[1][0]) / s, (R[0][2] + R[2][0]) / s];
  } else if (R[1][1] > R[2][2]) {
    const s = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2;
    q = [(R[0][2] - R[2][0]) / s, (R[0][1] + R[1][0]) / s, s / 4, (R[1][2] + R[2][1]) / s];
  } else {
    const s = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2;
    q = [(R[1][0] - R[0][1]) / s, (R[0][2] + R[2][0]) / s, (R[1][2] + R[2][1]) / s, s / 4];
  }
  return q;
}
function integrateQuat(q, w, dt) {
  const [qw, qx, qy, qz] = q, [wx, wy, wz] = w, h = dt / 2;
  const n = [
    qw + h * (-wx * qx - wy * qy - wz * qz),
    qx + h * (wx * qw + wy * qz - wz * qy),
    qy + h * (wy * qw + wz * qx - wx * qz),
    qz + h * (wz * qw + wx * qy - wy * qx)
  ];
  const m = Math.hypot(...n);
  return n.map(v => v / m);
}

function spring(pos, vel, target, k, damp, dt) {
  vel += (-k * (pos - target) - damp * vel) * dt;
  return [pos + vel * dt, vel];
}

// ---------- collision: oriented boxes ----------
// Returns { n (A to B), depth } or null.
function satBoxes(A, B) {
  // 15 candidate axes: 3 face normals of each box and the 9 edge-edge cross products. Written without
  // temporary arrays because it runs for every close pair, 240 times a second.
  const RA = A.R, RB = B.R, hA = A.h, hB = B.h;
  const t0 = B.p[0] - A.p[0], t1 = B.p[1] - A.p[1], t2 = B.p[2] - A.p[2];
  let bestRank = Infinity, depth = 0, n0 = 0, n1 = 0, n2 = 0;
  for (let k = 0; k < 15; k++) {
    let l0, l1, l2;
    if (k < 3) { l0 = RA[0][k]; l1 = RA[1][k]; l2 = RA[2][k]; }
    else if (k < 6) { l0 = RB[0][k - 3]; l1 = RB[1][k - 3]; l2 = RB[2][k - 3]; }
    else {
      const i = ((k - 6) / 3) | 0, j = (k - 6) % 3;
      const a0 = RA[0][i], a1 = RA[1][i], a2 = RA[2][i], b0 = RB[0][j], b1 = RB[1][j], b2 = RB[2][j];
      l0 = a1 * b2 - a2 * b1; l1 = a2 * b0 - a0 * b2; l2 = a0 * b1 - a1 * b0;
      const m = Math.sqrt(l0 * l0 + l1 * l1 + l2 * l2);
      if (m < 1e-3) continue;
      l0 /= m; l1 /= m; l2 /= m;
    }
    const rA = hA[0] * Math.abs(RA[0][0] * l0 + RA[1][0] * l1 + RA[2][0] * l2) +
      hA[1] * Math.abs(RA[0][1] * l0 + RA[1][1] * l1 + RA[2][1] * l2) +
      hA[2] * Math.abs(RA[0][2] * l0 + RA[1][2] * l1 + RA[2][2] * l2);
    const rB = hB[0] * Math.abs(RB[0][0] * l0 + RB[1][0] * l1 + RB[2][0] * l2) +
      hB[1] * Math.abs(RB[0][1] * l0 + RB[1][1] * l1 + RB[2][1] * l2) +
      hB[2] * Math.abs(RB[0][2] * l0 + RB[1][2] * l1 + RB[2][2] * l2);
    const d = t0 * l0 + t1 * l1 + t2 * l2;
    const overlap = rA + rB - Math.abs(d);
    if (overlap <= 0) return null;
    const rank = k < 6 ? overlap : overlap * 1.05 + 0.1;  // prefer face contacts for stability
    if (rank < bestRank) {
      const sgn = d < 0 ? -1 : 1;
      bestRank = rank; depth = overlap; n0 = l0 * sgn; n1 = l1 * sgn; n2 = l2 * sgn;
    }
  }
  return { depth, n: [n0, n1, n2] };
}

function pileContact(A, pile) {
  const reachZ = A.h[0] * Math.abs(A.R[2][0]) + A.h[1] * Math.abs(A.R[2][1]) + A.h[2] * Math.abs(A.R[2][2]);
  const front = A.p[2] >= pile.p[2];
  const depth = front ? (pile.p[2] + pile.h[2]) - (A.p[2] - reachZ) : (A.p[2] + reachZ) - (pile.p[2] - pile.h[2]);
  if (depth <= 0) return null;
  const n = [0, 0, front ? -1 : 1];  // points from the cover into the pile
  return { depth, n, c: supportPoint(A, n) };
}

function supportPoint(body, dir) {
  const verts = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    verts.push(add(add(add(body.p, col(body.R, 0), sx * body.h[0]), col(body.R, 1), sy * body.h[1]), col(body.R, 2), sz * body.h[2]));
  }
  const proj = verts.map(v => dot(v, dir));
  const max = Math.max(...proj), eps = 0.02 * body.h[0];
  const pick = verts.filter((v, i) => proj[i] > max - eps);
  return scale(pick.reduce((s, v) => add(s, v), [0, 0, 0]), 1 / pick.length);
}

const invInertiaWorld = (b, v) => b.invMass === 0 ? [0, 0, 0] : mulMV(b.R, mulMtV(b.R, v).map((x, i) => x * b.invI[i]));

function applyImpulse(b, J, r) {
  if (b.invMass === 0) return;
  b.v = add(b.v, J, b.invMass);
  b.w = add(b.w, invInertiaWorld(b, cross(r, J)));
}

function resolve(A, B, hit, P, onHit) {
  const n = hit.n;
  const c = hit.c || scale(add(supportPoint(A, n), supportPoint(B, scale(n, -1))), 0.5);
  const rA = sub(c, A.p), rB = sub(c, B.p);
  const totalInv = A.invMass + B.invMass;
  // ease overlapping boxes apart instead of teleporting them
  // against something immovable (the pile, a peeling cover) the moving one has to give way faster
  const solid = A.invMass === 0 || B.invMass === 0;
  const corr = Math.min(Math.max(hit.depth - 0.3, 0) * (solid ? 0.6 : 0.35), solid ? 6 : 2.5) / totalInv;
  A.p = add(A.p, n, -corr * A.invMass);
  B.p = add(B.p, n, corr * B.invMass);

  const vel = (b, r) => add(b.v, cross(b.w, r));
  const vrel = sub(vel(B, rB), vel(A, rA));
  const vn = dot(vrel, n);
  if (vn >= 0) return;
  const k = (dir) => totalInv +
    dot(dir, cross(invInertiaWorld(A, cross(rA, dir)), rA)) +
    dot(dir, cross(invInertiaWorld(B, cross(rB, dir)), rB));
  const j = -(1 + P.bounce) * vn / k(n);
  applyImpulse(A, scale(n, -j), rA);
  applyImpulse(B, scale(n, j), rB);

  const vt = sub(vrel, scale(n, vn)), vtl = Math.hypot(...vt);
  if (vtl > 1e-3) {
    const t = scale(vt, 1 / vtl);
    const jt = clamp(-vtl / k(t), -P.friction * j, P.friction * j);
    applyImpulse(A, scale(t, -jt), rA);
    applyImpulse(B, scale(t, jt), rB);
  }
  onHit(A, B, j);
}

// ---------- images ----------
// Covers are drawn as WebGL textures, which needs images served with CORS. Each URL is loaded once with
// crossOrigin set (on a separate URL, so a copy fetched without CORS for the plain <img> is not reused),
// scaled to a 256px square for crisp mipmapped drawing, plus a small blurred copy for the back and edges.
const SHARP = 256, SOFT = 64;
const imageCache = new Map();
function loadCover(url) {
  if (!imageCache.has(url)) {
    imageCache.set(url, new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const sharp = document.createElement('canvas'); sharp.width = sharp.height = SHARP;
          const gs = sharp.getContext('2d'); gs.imageSmoothingQuality = 'high'; gs.drawImage(img, 0, 0, SHARP, SHARP);
          gs.getImageData(0, 0, 1, 1);  // throws if the image is not CORS-clean
          // blur by shrinking and re-enlarging, twice, which reads as a soft frosted copy
          const tiny = document.createElement('canvas'); tiny.width = tiny.height = 12;
          const gt = tiny.getContext('2d'); gt.imageSmoothingQuality = 'high'; gt.drawImage(img, 0, 0, 12, 12);
          const soft = document.createElement('canvas'); soft.width = soft.height = SOFT;
          const gf = soft.getContext('2d'); gf.imageSmoothingQuality = 'high'; gf.drawImage(tiny, 0, 0, SOFT, SOFT);
          resolve({ sharp, soft });
        } catch (e) { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = url.startsWith('data:') ? url : url + (url.includes('?') ? '&' : '?') + 'gl';
    }));
  }
  return imageCache.get(url);
}

// Whether this browser can draw the stack with WebGL, and the given cover is usable as a texture.
export async function canUseWebGL(sampleUrl) {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl || !gl.getExtension('OES_standard_derivatives')) return false;
  } catch (e) { return false; }
  return !sampleUrl || !!(await loadCover(sampleUrl));
}

// ---------- the stack ----------
export function createPeelStack({ stage, anchor, covers = [], params = {}, autoRestack = false, autoplay = false, tappable = true, onTopTap = null }) {
  let P = { ...DEFAULTS, ...params };
  let images = covers.slice();
  let cards = [], flying = [];
  // older covers waiting below the visible pile (oldest first); they join the pile as covers fly off
  let reserve = [];
  let timeScale = 1, onePerTap = false, seq = null, charge = 0, charging = false, pileShift = 0, restackIn = -1, playIn = -1, autoplayNext = autoplay, nextNudge = 3, alive = true, acc = 0;
  let stackBody = null;
  let maxDepth = 0;  // deepest overlap seen since the last restack, for debugging

  Object.assign(stage.style, { position: 'fixed', inset: '0', overflow: 'hidden', pointerEvents: 'none', zIndex: stage.style.zIndex || '50' });
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', touchAction: 'none' });
  stage.appendChild(canvas);
  // An invisible button over the pile takes the taps and keyboard presses that start the burst, so the
  // canvas itself can let taps through to the page while nothing is flying.
  const pileButton = document.createElement('button');
  pileButton.type = 'button';
  pileButton.setAttribute('aria-label', 'Throw the streak covers');
  Object.assign(pileButton.style, { position: 'absolute', left: '0', top: '0', padding: '0', border: '0', background: 'transparent', cursor: 'pointer', pointerEvents: 'auto', outline: 'none', WebkitTapHighlightColor: 'transparent' });
  stage.appendChild(pileButton);
  pileButton.addEventListener('pointerdown', e => { if (!tappable || !cards.length) return; e.preventDefault(); tap(); });
  pileButton.addEventListener('keydown', e => { if (tappable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tap(); } });
  const gfx = createRenderer(canvas);

  // ----- building -----
  function buildCard(i) {
    const c = {
      i, img: images[i], hidden: false, focus: 0, topShadow: 0, dropShadow: null,
      x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: rand(-P.jitter, P.jitter),
      sy: 0, svy: 0, sz: 0, svz: 0, s: 1, sv: 0, srx: 0, svrx: 0,
      bt: 0, btv: 0, bb: 0, bbv: 0,  // bend (deg per sixth of the cover) of the top and bottom halves
      state: 'stack', pop: null
    };
    c.R = eulerMatrix(0, 0, c.rz);
    gfx.prepare(c.img);
    return c;
  }

  const stackY = d => d * P.stackGap;
  // While a burst runs, the top few covers of the pile spread out in depth like a spring loading,
  // so each cover leaves with clear space behind it. pileShift keeps the pile back as covers leave, then it slides forward.
  const SPREAD = 4;
  const chargedGap = () => 2 * boxHalf()[2] + 1;
  const topGap = () => P.thick + 0.5 + charge * (chargedGap() - P.thick - 0.5);
  const stackZ = d => -(Math.min(d, SPREAD) * topGap() + Math.max(0, d - SPREAD) * (P.thick + 0.5)) - pileShift;

  function markTop() {
    updateStackBody();
  }

  // the resting pile is one immovable box, so falling covers bump off it instead of passing through
  function updateStackBody(dt = 0) {
    const prev = stackBody;
    if (!cards.length) { stackBody = null; return; }
    // measured from where the covers are now, not where they are heading
    const n = cards.length, w = P.size;
    const zs = cards.map(c => c.sz);
    const zTop = Math.max(...zs) + P.thick / 2, zBot = Math.min(...zs) - P.thick / 2;
    stackBody = {
      p: [0, stackY(n - 1) / 2, (zTop + zBot) / 2], v: [0, 0, 0], w: [0, 0, 0],
      R: eulerMatrix(0, 0, 0), h: [w / 2, w / 2 + stackY(n - 1) / 2, (zTop - zBot) / 2],
      invMass: 0, invI: [0, 0, 0], card: null
    };
    stackBody.rad = Math.hypot(...stackBody.h);
    // the pile moves as it settles; collisions need that motion to knock covers out of its way
    stackBody.front = zTop;
    if (prev && dt > 0) stackBody.v = [0, 0, (zTop - prev.front) / dt];
  }

  // keepFlying rebuilds the pile while covers already in the air keep falling
  function restack(keepFlying = false) {
    seq = null; charging = false; charge = 0; pileShift = 0; restackIn = -1;
    if (!keepFlying) { flying = []; maxDepth = 0; }
    // The pile shows only the newest pileMax covers, which keeps the refill smooth; older ones wait in
    // reserve and slide in under the pile during the burst, so every cover still gets thrown.
    const first = Math.max(0, images.length - P.pileMax);
    reserve = images.slice(0, first).map((_, i) => i);
    cards = images.slice(first).map((_, i) => buildCard(first + i));
    const n = cards.length;
    cards.forEach((c, k) => {  // pop-in cascade from the bottom up
      const depth = n - 1 - k;
      // hidden until its turn, then it starts close to the viewer, with a slight extra turn to settle out of
      c.dropFrom = P.dropHeight + k * P.dropSpread;  // spread: higher covers start further up, closing up on landing
      c.restRz = c.rz; c.landRz = c.rz + rand(0.6, 1) * P.dropTurn * (Math.random() < 0.5 ? -1 : 1);
      const da = rand(0, Math.PI * 2);
      c.dropDrift = [Math.cos(da) * P.dropDrift, Math.sin(da) * P.dropDrift];
      c.dropPhase = rand(0, Math.PI * 2); c.landed = false;
      c.sy = c.y = stackY(depth); c.sz = c.z = stackZ(depth) + P.dropHeight; c.x = 0; c.rz = c.landRz;
      c.hidden = true;
      c.R = eulerMatrix(0, 0, c.rz);
      c.s = 1; c.sv = 0; c.delay = k * popGap(P, n); c.pop = 0;
    });
    markTop();
    nextNudge = 2.5;
    playIn = -1;  // a rebuild cancels an autoplay that has not started yet
    // on first load the pile lands, rests a moment, then plays by itself
    if (autoplayNext && cards.length) { playIn = cards.length * popGap(P, cards.length) + P.dropFall + P.dropSettle + P.startPause; autoplayNext = false; }
  }

  // ----- interaction -----
  // While the pile is emptying, and while any cover that was tapped is still on screen, the stage
  // catches every tap so playing with the covers cannot press the page's buttons underneath.
  // Covers in the air stay tappable.
  const shielded = () => !!seq || flying.some(c => c.bumped);

  function tap() {
    if (onTopTap) onTopTap();
    if (seq) return;
    if (!cards.length) { restack(); return; }
    if (onePerTap) { if (launchClear()) launchTop(); return; }
    // the top cover peels as the wind-up, then the rest follow in one run that starts as a bang and slows to a trickle.
    // Every cover leaves, so nothing older sits under the newest cover when the pile builds back up.
    const rest = cards.length + reserve.length - 1;
    launchTop();
    const times = Array.from({ length: rest }, (_, i) => P.burstLength * Math.pow(rest > 1 ? i / (rest - 1) : 0, P.burstEase));
    seq = { t: -P.peel, times, next: 0 };
    charging = rest > 0;
    if (autoRestack) restackIn = P.refillPause;  // counts down once the last cover has left the pile
  }

  function stepSequence(dt) {
    if (!seq) return;
    seq.t += dt;
    const last = Math.max(1, seq.times.length - 1);
    while (seq.next < seq.times.length && seq.t >= seq.times[seq.next]) { releaseNext(seq.next / last); seq.next++; }
    if (seq.next >= seq.times.length) { seq = null; charging = false; }
  }

  // Covers after the first leave straight from the pile without peeling, softer the later they go.
  // The next older cover appears under the pile, at once (no fall), turning softly into its resting angle.
  function addFromReserve() {
    if (!reserve.length) return;
    const c = buildCard(reserve.pop());
    cards.unshift(c);
    const depth = cards.length - 1;
    c.restRz = c.rz; c.landRz = c.rz + rand(0.6, 1) * P.dropTurn * (Math.random() < 0.5 ? -1 : 1); c.rz = c.landRz;
    c.dropFrom = 0; c.dropDrift = [0, 0]; c.dropPhase = 0;
    c.landed = true; c.impact = 1;     // skips the fall and the landing squash
    c.pop = P.dropFall;                // straight into the settle turn
    c.x = 0; c.sy = c.y = stackY(depth); c.sz = c.z = stackZ(depth); c.s = 1;
    c.R = eulerMatrix(0, 0, c.rz);
  }

  function releaseNext(progress) {
    const c = cards.pop();
    if (!c) return;
    const ang = (-90 + rand(-P.spread / 2, P.spread / 2)) * DEG;
    Object.assign(c, {
      state: 'fly', t: 0, dirX: Math.cos(ang), dirY: Math.sin(ang),
      v0: P.power * (1 + (P.endPower - 1) * progress) * rand(0.9, 1.2),
      phase: rand(0, Math.PI * 2), hz: P.flutterHz * rand(0.75, 1.3)
    });
    c.x = 0; c.y = c.sy; c.z = c.sz;
    holdBody(c);
    releaseBody(c, Math.max(150, P.zKick * (1.3 - 0.8 * progress) * rand(0.8, 1.1)));
    c.sv += P.squash;
    flying.push(c);
    pileShift += topGap();
    addFromReserve();
    markTop();
    const top = cards[cards.length - 1];
    if (top) { top.sv -= P.squash * 0.4; top.svz -= 60; }
  }

  // The next cover can only peel once the space it lifts into is empty.
  function launchClear() {
    const [hx, , hz] = boxHalf(), lift = P.size * 0.35;
    const space = { p: [0, 0, lift / 2 + hz], R: eulerMatrix(0, 0, 0), h: [hx, hx, lift / 2 + hz] };
    return flying.every(f => f.state === 'fly' && !satBoxes(f.body, space));
  }

  // A cover finishes peeling before the next one starts, so two peeling covers never pass through each other.
  function launchTop(maxPeel = Infinity, powerScale = 1) {
    if (cards.length) cards[cards.length - 1].lift = null;
    for (const f of flying) if (f.state === 'peel') f.peelDur = Math.min(f.peelDur, f.t);
    const c = cards.pop();
    if (!c) return;
    const ang = (-90 + rand(-P.spread / 2, P.spread / 2)) * DEG;
    Object.assign(c, {
      state: 'peel', t: 0, peelDur: Math.max(0.02, Math.min(P.peel, maxPeel)),
      dirX: Math.cos(ang), dirY: Math.sin(ang), v0: P.power * powerScale * rand(0.8, 1.2),
      baseY: c.sy, baseZ: c.sz, baseRx: c.srx, baseBt: c.bt,
      phase: rand(0, Math.PI * 2), hz: P.flutterHz * rand(0.75, 1.3)
    });
    holdBody(c);
    flying.push(c);
    addFromReserve();
    markTop();
    const top = cards[cards.length - 1];  // the newly exposed cover wobbles like jelly
    if (top) { top.sv -= P.squash * (cards.length === 1 ? 0.9 : 0.6); top.svz += cards.length === 1 ? 220 : 120; }
  }

  // collision box: slightly larger than the drawn card, and thicker for bendy cards so curled edges stay clear
  function boxHalf() {
    const t = Math.max(P.thick, 6) + (1 - P.hardness) * 8;
    return [P.size * 0.515, P.size * 0.515, t / 2];
  }

  // while it peels, the card follows its scripted lift as a solid that cannot be pushed,
  // so covers still in the way get shoved aside instead of overlapping it
  function holdBody(c) {
    const h = boxHalf();
    c.body = { p: [c.x, c.y, c.z], v: [0, 0, 0], w: [0, 0, 0], R: c.R, h, rad: Math.hypot(...h), invMass: 0, invI: [0, 0, 0], card: c };
  }

  function releaseBody(c, vz = P.zKick * rand(0.15, 1)) {
    const b = c.body, m = 1, [hx, , hz] = b.h;
    Object.assign(b, {
      v: [c.dirX * c.v0, c.dirY * c.v0, vz],  // off the pile, so always toward you
      q: matrixQuat(c.R),
      w: [rand(-1, 1) * P.spin * DEG, rand(-1, 1) * P.spin * DEG, rand(-0.5, 0.5) * P.spin * DEG],
      invMass: 1 / m,
      invI: [12 / (m * (4 * hx * hx + 4 * hz * hz)), 12 / (m * (4 * hx * hx + 4 * hz * hz)), 12 / (m * 8 * hx * hx)],
      drift: [rand(-1, 1), rand(-1, 1), rand(-1, 1)].map(v => v * P.settleSpin * DEG),
      swayW: [0, 0, 0]
    });
    b.R = quatMatrix(b.q);
  }

  // A tap on a falling cover knocks it up and away from the finger, spinning around the spot that was hit.
  function bump(c, e) {  // e: { clientX, clientY }
    const b = c.body;
    if (!b || b.invMass === 0) return;
    const { x: ax, y: ay } = anchor();
    const sc = 1000 / Math.max(200, 1000 - c.z);  // stage perspective is 1000px
    const lx = (e.clientX - ax) / sc - c.x, ly = (e.clientY - ay) / sc - c.y;
    // cancel the fall first, so even a fast cover pops back up a little
    // never pushed further away (which would shrink it): a cover moving away from you just stops receding
    const J = [-lx * 2 + rand(-60, 60), -(Math.max(0, b.v[1]) + rand(250, 380)), Math.max(0, -b.v[2])];
    applyImpulse(b, J, [lx, ly, 0]);
    c.sv -= P.squash * 0.6;
    c.btv += (1 - P.hardness) * rand(-250, 250);
    c.bumped = true;
  }

  // The attention nudge is a feedforward: the top cover stays flat, facing you, rises a little toward you
  // and swings around a pinned point halfway between its centre and one corner, showing a sliver of the
  // cover below, then eases back into place. The corner and the swing direction change at random each time.
  const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  let lastCorner = -1;
  function nudgeTop() {
    const c = cards[cards.length - 1];
    if (!c || c.delay > 0 || c.pop !== null || c.lift) return;
    let k;
    do { k = Math.floor(Math.random() * 4); } while (k === lastCorner);
    lastCorner = k;
    c.lift = { t: 0, dur: P.nudgeTime * rand(0.9, 1.1), corner: CORNERS[k], sign: Math.random() < 0.5 ? -1 : 1 };
  }

  // How far into the peel the nudge is (0..1): it rises smoothly, then settles back down,
  // quick at first and slowing as it lands (ease-out).
  function liftAmount(c, dt) {
    const L = c.lift;
    L.t += dt;
    const u = L.t / L.dur;
    if (u >= 1) { c.lift = null; return 0; }
    if (u < 0.45) { const v = u / 0.45; return v * v * (3 - 2 * v); }
    const v = (u - 0.45) / 0.55;
    return Math.pow(1 - v, 3);
  }

  // ----- simulation -----
  const bendK = () => 25 + 600 * P.hardness * P.hardness;
  function stepBend(c, tTop, tBot, dt) {
    if (P.hardness >= 0.999) { c.bt = c.bb = c.btv = c.bbv = 0; return; }
    const k = bendK(), d = 2 * Math.sqrt(k) * 0.3;
    [c.bt, c.btv] = spring(c.bt, c.btv, tTop, k, d, dt);
    [c.bb, c.bbv] = spring(c.bb, c.bbv, tBot, k, d, dt);
    c.bt = clamp(c.bt, -40, 40); c.bb = clamp(c.bb, -40, 40);
  }

  function stepStack(dt) {
    const n = cards.length;
    cards.forEach((c, k) => {
      if (c.delay > 0) { c.delay -= dt; return; }
      const depth = n - 1 - k;
      if (c.pop !== null) {
        // drops onto the pile from in front of the screen, so it shrinks to size as it falls, speeding up,
        // then turns softly into its resting angle
        if (c.pop === 0) { c.hidden = false; if (P.dropShadow > 0) c.dropShadow = { x: 0, y: 0, z: 0, scale: 1, opacity: 0 }; }
        c.pop += dt;
        const target = stackZ(depth);
        c.sy = stackY(depth);
        let rx = 0, ry = 0, ox = 0, oy = 0;
        if (c.pop < P.dropFall) {
          const v = c.pop / P.dropFall, h = 1 - bezierEase(P.dropEaseIn, P.dropEaseOut, v);  // h: share of the height still to fall
          c.sz = target + c.dropFrom * h;
          // paper meeting air: a little sway and drift that dies out, flat by the time it lands
          rx = P.dropTilt * Math.sin(c.dropPhase + v * 5) * (1 - v);
          ry = P.dropTilt * Math.cos(c.dropPhase * 1.3 + v * 4) * (1 - v);
          ox = c.dropDrift[0] * h; oy = c.dropDrift[1] * h;
          c.focus = P.dropBlur * Math.pow(1 - v, 1.5);
          if (c.dropShadow) {
            // the shadow falls on the cover below, lit from the upper left: offset and soft while the cover is
            // high, sliding in under it and darkening as it lands
            const off = h * P.size * 0.3, sh = c.dropShadow;
            sh.x = off; sh.y = stackY(depth) + off; sh.z = stackZ(depth + 1) + P.thick / 2 + 0.3; sh.scale = 1 + 0.3 * h;
            // a shadow only shows on something at rest: the cover below once it has landed, or the ground under the pile
            const surface = k === 0 || cards[k - 1].pop === null;
            sh.opacity = surface ? P.dropShadow * (0.15 + 0.75 * (1 - h)) : 0;
          }
        } else {
          if (!c.landed) {
            // impact: the shadow goes, the focus is sharp, and the covers below give a little under the weight
            c.landed = true; c.impact = 0;
            c.dropShadow = null;
            c.focus = 0;
            for (let j = 0; j < k; j++) if (cards[j].pop === null) cards[j].svz -= P.dropImpact * 90 / (1 + (k - 1 - j));
          }
          c.impact += dt;
          const v = Math.min(1, (c.pop - P.dropFall) / P.dropSettle);
          // an optional small hop back up after the hit
          c.sz = target + P.dropBounce * Math.max(0, Math.sin(Math.PI * Math.min(1, c.impact / 0.28)));
          c.s = 1 - 0.035 * P.dropImpact * Math.sin(Math.PI * Math.min(1, c.impact / 0.18));
          c.rz = c.landRz + (c.restRz - c.landRz) * (1 - Math.pow(1 - v, 3));
          if (v >= 1) { c.pop = null; c.rz = c.restRz; c.s = 1; c.svy = c.svz = 0; }
        }
        c.x = ox; c.y = c.sy + oy; c.z = c.sz;
        c.R = eulerMatrix(rx, ry, c.rz);
        return;
      }
      [c.sy, c.svy] = spring(c.sy, c.svy, stackY(depth), 260, 16, dt);
      [c.sz, c.svz] = spring(c.sz, c.svz, stackZ(depth), 260, 14, dt);
      [c.s, c.sv] = spring(c.s, c.sv, 1, 420, 13, dt);
      [c.srx, c.svrx] = spring(c.srx, c.svrx, 0, 220, 9, dt);
      stepBend(c, 0, 0, dt);
      c.x = 0; c.y = c.sy; c.z = c.sz; c.rx = c.srx; c.ry = 0;
      c.R = eulerMatrix(c.rx, c.ry, c.rz);
      if (c.lift) {
        const [kx, ky] = c.lift.corner, sign = c.lift.sign, f = liftAmount(c, dt);
        // the pinned point, halfway from the cover's centre to the chosen corner, as the cover lies on the pile
        const g = c.rz * DEG, half = P.size / 4;
        const px = (kx * Math.cos(g) - ky * Math.sin(g)) * half, py = (kx * Math.sin(g) + ky * Math.cos(g)) * half;
        // swing the centre around that corner, flat on screen, and rise toward the viewer
        const turn = f * P.nudge * P.nudgeTurn * sign, a = turn * DEG;
        c.x += px + (-px * Math.cos(a) + py * Math.sin(a));
        c.y += py + (-px * Math.sin(a) - py * Math.cos(a));
        c.z += f * P.nudge * P.nudgeLift;
        c.R = eulerMatrix(0, 0, c.rz + turn);
      }
    });
  }

  function stepPeel(c, dt) {
    const soft = 1 - P.hardness;
    c.t += dt;
    const u = clamp(c.t / c.peelDur, 0, 1), e = u * u;
    // the leading edge lifts toward you; a soft cover curls instead of tilting as a whole
    const rigid = 0.35 + 0.65 * P.hardness;
    c.rx = c.baseRx + c.dirY * P.peelTilt * e * rigid;
    c.ry = -c.dirX * P.peelTilt * e * rigid;
    c.bt = c.baseBt + soft * P.peelTilt * 0.55 * e; c.btv = 0;
    if (P.hardness < 0.999) { const k = bendK(); [c.bb, c.bbv] = spring(c.bb, c.bbv, 0, k, 2 * Math.sqrt(k) * 0.3, dt); }
    c.R = eulerMatrix(c.rx, c.ry, c.rz);
    // hinge on the trailing edge: the lowest point of the tilted card rises clear of the cover underneath
    const h = c.body.h, R = c.R;
    const reach = h[0] * Math.abs(R[2][0]) + h[1] * Math.abs(R[2][1]) + h[2] * Math.abs(R[2][2]);
    c.x = -c.dirX * 6 * e;
    c.y = c.baseY - c.dirY * 6 * e;
    c.z = Math.max(c.baseZ + 30 * e, e * (reach + h[2] + 1));
    [c.s, c.sv] = spring(c.s, c.sv, 1 - 0.012 * P.squash, 600, 20, dt);
    const np = [c.x, c.y, c.z];
    c.body.v = dt > 0 ? scale(sub(np, c.body.p), 1 / dt) : [0, 0, 0];
    c.body.p = np; c.body.R = c.R;
    if (u >= 1) {
      c.state = 'fly'; c.t = 0;
      releaseBody(c);
      c.sv += P.squash;
      c.btv = -soft * 300;  // the curled edge whips back when it lets go
    }
  }

  // one fixed physics step for everything in the air
  function physicsStep(dt) {
    const bodies = flying.filter(c => c.state === 'fly').map(c => c.body);
    for (const b of bodies) {
      const c = b.card;
      c.t += dt;
      const sp = Math.hypot(b.v[0], b.v[1]);
      // calm goes from 0 (just fired) to 1 (floating): flutter only takes over once the shot dies down
      const calm = clamp(1 - sp / (0.35 * c.v0), 0, 1);
      const calmE = calm * calm * (3 - 2 * calm);
      const wave = c.phase + c.t * c.hz * Math.PI * 2;
      b.v[0] += (-P.drag * sp * b.v[0] + P.flutter * calmE * Math.sin(wave)) * dt;
      b.v[1] += (P.gravity - P.drag * sp * b.v[1]) * dt;
      b.v[2] -= P.drag * 0.8 * Math.abs(b.v[2]) * b.v[2] * dt;
      // tumbling relaxes toward a lazy drift; the sway rocking rides on top of it
      const k = Math.exp(-P.spinDrag * dt);
      const base = sub(b.w, b.swayW).map((v, i) => b.drift[i] + (v - b.drift[i]) * k);
      const rate = c.hz * Math.PI * 2 * P.sway * DEG * calmE;
      b.swayW = mulMV(b.R, [0, rate * Math.cos(wave), -0.5 * rate * Math.sin(wave)]);
      b.w = add(base, b.swayW);
      b.p = add(b.p, b.v, dt);
      if (b.p[2] > 650) { b.p[2] = 650; b.v[2] = Math.min(b.v[2], 0); }
      b.q = integrateQuat(b.q, b.w, dt);
      b.R = quatMatrix(b.q);
    }
    const held = flying.filter(c => c.state === 'peel').map(c => c.body);
    const all = [...bodies, ...held, ...(stackBody ? [stackBody] : [])];
    for (let a = 0; a < all.length; a++) {
      for (let bI = a + 1; bI < all.length; bI++) {
        const A = all[a], B = all[bI];
        if (A.invMass === 0 && B.invMass === 0) continue;
        const reach = A.rad + B.rad;
        const d = sub(B.p, A.p);
        if (dot(d, d) > reach * reach) continue;
        let hit = satBoxes(A, B);
        // a cover that just left the pile is pushed out through its front face, so it cannot snag on the edges
        if (hit && B === stackBody && A.card.state === 'fly' && A.card.t < 0.3) hit = pileContact(A, B);
        if (hit) { maxDepth = Math.max(maxDepth, hit.depth); resolve(A, B, hit, P, onHit); }
      }
    }
  }

  function onHit(A, B, j) {
    const soft = 1 - P.hardness;
    for (const [b, s] of [[A, 1], [B, -1]]) {
      const c = b.card;
      if (!c) continue;
      c.sv -= Math.min(j * 0.003, 1.2) * P.squash;
      c.btv += s * j * soft * 0.25; c.bbv -= s * j * soft * 0.2;
    }
  }

  function syncFlying(dt, H, ay) {
    const soft = 1 - P.hardness;
    for (const c of flying) {
      if (c.state !== 'fly') continue;
      const b = c.body;
      c.x = b.p[0]; c.y = b.p[1]; c.z = b.p[2]; c.R = b.R;
      // air pushes on the face: the edges bend away from the direction of travel, and ripple while floating
      const nrm = col(b.R, 2);
      const vn = dot(b.v, nrm) / 600;
      const push = -clamp(vn, -1, 1) * MAX_BEND * soft;
      const calm = clamp(1 - Math.hypot(b.v[0], b.v[1]) / (0.35 * c.v0), 0, 1);
      const wave = c.phase + c.t * c.hz * Math.PI * 2;
      const ripple = MAX_BEND * 0.45 * soft * calm * calm * (3 - 2 * calm);
      stepBend(c, push + ripple * Math.sin(wave), push + ripple * Math.sin(wave + 1.9), dt);
      [c.s, c.sv] = spring(c.s, c.sv, 1, 380, 9, dt);
      // gone once the whole cover is below the bottom of the screen, as drawn with perspective
      const sc = 1000 / Math.max(200, 1000 - c.z);
      if (ay + (c.y - P.size * 0.75) * sc > H || c.t > 14) c.dead = true;
    }
    flying = flying.filter(c => !c.dead);
  }

  // ----- render -----
  function draw(ax, ay) {
    const top = cards[cards.length - 1];
    // the top cover's resting shadow fades in when it becomes the top one, and out when it leaves
    for (const c of cards) c.topShadow += ((c === top && !c.hidden && c.pop === null ? 1 : 0) - c.topShadow) * 0.2;
    gfx.draw({ P, ax, ay, pile: cards, flying });
  }

  let last = performance.now();
  function frame(now) {
    if (!alive) return;
    const dt = Math.min(0.033, (now - last) / 1000) * timeScale;
    last = now;
    const { x: ax, y: ay } = anchor();
    stepStack(dt);
    charge += ((charging ? 1 : 0) - charge) * (1 - Math.exp(-dt * (charging ? 14 : 5)));
    pileShift *= Math.exp(-dt * 5);
    updateStackBody(dt);
    for (const c of flying) if (c.state === 'peel') stepPeel(c, dt);
    stepSequence(dt);
    acc += dt;
    let steps = 0;
    while (acc >= STEP && steps < 10) { physicsStep(STEP); acc -= STEP; steps++; }
    if (steps === 10) acc = 0;
    syncFlying(dt, window.innerHeight, ay);
    if (playIn >= 0) { playIn -= dt; if (playIn < 0) tap(); }
    // the canvas only takes taps while covers are in the air (to knock them) or while the page is shielded
    const airborne = flying.some(c => c.state === 'fly');
    canvas.style.pointerEvents = shielded() || (tappable && airborne) ? 'auto' : 'none';
    placePileButton(ax, ay);
    // the pile builds back up once refillPause has passed and the last cover has left the screen
    if (restackIn >= 0 && !seq && flying.every(c => c.state === 'fly')) {
      restackIn = Math.max(0, restackIn - dt);
      if (restackIn === 0 && flying.length === 0) restack(true);
    }
    if (P.nudge > 0 && !seq && flying.length === 0) {
      nextNudge -= dt;
      if (nextNudge <= 0) { nudgeTop(); nextNudge = P.nudgeEvery * rand(0.7, 1.3); }
    } else nextNudge = Math.max(nextNudge, 2);
    draw(ax, ay);
    requestAnimationFrame(frame);
  }

  function placePileButton(ax, ay) {
    const show = tappable && cards.length > 0 && !seq;
    const w = P.size;
    pileButton.style.display = show ? 'block' : 'none';
    pileButton.style.transform = `translate(${Math.round(ax - w / 2)}px,${Math.round(ay - w / 2)}px)`;
    pileButton.style.width = pileButton.style.height = `${w}px`;
  }

  // A tap on the canvas knocks the cover under the finger; anywhere else it is passed on to the page,
  // unless the page is shielded while the pile empties.
  canvas.addEventListener('pointerdown', e => {
    const hit = gfx.pick(flying.filter(c => c.state === 'fly'), e.clientX, e.clientY, anchor(), P);
    if (hit) { e.preventDefault(); bump(hit, e); return; }
    if (shielded()) { e.preventDefault(); return; }
    canvas.style.pointerEvents = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    if (under && under !== canvas) under.click();
  });

  restack();
  requestAnimationFrame(frame);

  return {
    fire: tap,
    nudge: () => nudgeTop(),
    restack: () => restack(),
    setCovers(next) { images = next.slice(); restack(); },
    setParams(next) {
      const rebuild = STRUCTURAL.some(k => next[k] !== undefined && next[k] !== P[k]);
      P = { ...P, ...next };
      if (rebuild) restack(); else updateStackBody();
    },
    setTimeScale(s) { timeScale = s; },
    setOnePerTap(on) { onePerTap = on; },
    get maxOverlap() { return maxDepth; },
    get remaining() { return cards.length; },
    get busy() { return !!seq || flying.length > 0; },
    destroy() { alive = false; gfx.destroy(); stage.innerHTML = ''; stage.style.pointerEvents = 'none'; }
  };
}

// ---------- WebGL renderer ----------
// One canvas, a perspective camera matching the CSS version (1000px, centred on the pile), and per cover:
// a front and a back sheet that bend along their height as a smooth curve, a thin edge band around the
// rounded outline, and soft shadows. Everything is drawn back to front with a depth buffer.
const PERSPECTIVE = 1000;

const VS_COVER = `
attribute vec2 a_pos;      // px from the cover's centre, before bending
attribute float a_side;    // +1 front sheet, -1 back sheet
attribute vec2 a_edgeN;    // outward direction for edge-band vertices, zero on the sheets
uniform mat3 u_R;
uniform vec3 u_T;
uniform vec2 u_scale;      // squash and stretch
uniform vec2 u_bend;       // curvature (radians per px) of the top and bottom halves
uniform float u_half;      // half the thickness
uniform float u_vsize;
uniform vec2 u_anchor, u_view;
varying vec2 v_local, v_tex;
varying vec3 v_n;
varying float v_side, v_edge;
void main() {
  float y = a_pos.y;
  bool top = y < 0.0;
  float a = top ? u_bend.x : u_bend.y;
  float s = abs(y), th = a * s, c = cos(th), sn = sin(th);
  // a constant-curvature arc: the sheet rolls toward the viewer for positive bend
  float Y = abs(a) < 1e-5 ? y : (top ? -1.0 : 1.0) * sn / a;
  float Z = abs(a) < 1e-5 ? 0.5 * a * s * s : (1.0 - c) / a;
  vec3 N = vec3(0.0, top ? sn : -sn, c);           // sheet normal at this height
  vec3 Ty = vec3(0.0, c, top ? -sn : sn);          // where the sheet's own +y direction now points
  vec3 p = vec3(a_pos.x, Y, Z) + a_side * u_half * N;
  p.xy *= u_scale;
  vec3 w = u_R * p + u_T;
  bool edge = dot(a_edgeN, a_edgeN) > 0.0;
  v_n = u_R * (edge ? vec3(a_edgeN.x, 0.0, 0.0) + a_edgeN.y * Ty : a_side * N);
  v_local = a_pos;
  v_tex = (a_pos - a_edgeN * 2.0) / u_vsize + 0.5;  // edges take the colour just inside the outline
  v_side = a_side;
  v_edge = edge ? 1.0 : 0.0;
  float k = (${PERSPECTIVE}.0 - w.z) / ${PERSPECTIVE}.0;
  gl_Position = vec4(2.0 * (u_anchor.x * k + w.x) / u_view.x - k, -(2.0 * (u_anchor.y * k + w.y) / u_view.y - k), -w.z / 4000.0 * k, k);
}`;

const FS_COVER = `
#extension GL_OES_standard_derivatives : enable
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_sharp, u_soft;
uniform float u_has, u_size, u_radius, u_reflection, u_shininess, u_focus, u_gloss;
uniform vec3 u_light;
varying vec2 v_local, v_tex;
varying vec3 v_n;
varying float v_side, v_edge;
void main() {
  vec3 n = normalize(v_n);
  float lit = dot(n, u_light);
  if (v_edge > 0.5) {
    // the thickness shows the blurred colours of the picture next to it, a touch darker, so it reads as a side
    vec3 base = u_has > 0.5 ? texture2D(u_soft, v_tex).rgb : vec3(0.15);
    float dark = 0.18 + 0.2 * clamp(0.5 - lit, 0.0, 1.0);
    gl_FragColor = vec4(base * (1.0 - dark), 1.0);
    return;
  }
  // rounded corners, anti-aliased over one screen pixel
  vec2 q = abs(v_local) - vec2(u_size * 0.5 - u_radius);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
  float alpha = clamp(0.5 - d / max(fwidth(d), 1e-4), 0.0, 1.0);
  if (alpha <= 0.0) discard;
  bool front = v_side > 0.0;
  vec2 uv = v_local / u_size + 0.5;
  // the back is the picture seen through the cover: mirrored by the turn, frosted
  vec3 base = u_has > 0.5 ? (front ? mix(texture2D(u_sharp, uv).rgb, texture2D(u_soft, uv).rgb, u_focus) : texture2D(u_soft, uv).rgb) : vec3(0.15);
  float spec = pow(max(0.0, 2.0 * lit * n.z - u_light.z), u_shininess);
  float dark = clamp((front ? 0.7 : 0.8) - lit * 0.75 - (front ? spec * 0.3 : 0.0), 0.0, 0.7);
  vec3 col = base * (1.0 - dark);
  if (front) {
    // the gloss: a soft white stripe at 115 degrees that slides across as the cover turns
    float along = dot(v_local - vec2(u_gloss, 0.0), vec2(0.906, 0.423));
    float band = clamp(1.0 - abs(along) / (0.21 * u_size), 0.0, 1.0);
    col = mix(col, vec3(1.0), 0.95 * band * u_reflection * (0.25 + 0.75 * spec));
  }
  gl_FragColor = vec4(col * alpha, alpha);
}`;

const VS_SHADOW = `
attribute vec2 a_pos;      // corners of a unit square, -1..1
uniform mat3 u_R;
uniform vec3 u_T;
uniform vec2 u_half;       // half extent of the quad, px (the shape plus its blur)
uniform vec2 u_anchor, u_view;
varying vec2 v_local;
void main() {
  vec2 p = a_pos * u_half;
  vec3 w = u_R * vec3(p, 0.0) + u_T;
  v_local = p;
  float k = (${PERSPECTIVE}.0 - w.z) / ${PERSPECTIVE}.0;
  gl_Position = vec4(2.0 * (u_anchor.x * k + w.x) / u_view.x - k, -(2.0 * (u_anchor.y * k + w.y) / u_view.y - k), -w.z / 4000.0 * k, k);
}`;

const FS_SHADOW = `
precision mediump float;
uniform float u_box, u_radius, u_blur, u_opacity;
varying vec2 v_local;
void main() {
  vec2 q = abs(v_local) - vec2(u_box - u_radius);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
  float a = u_opacity * (1.0 - smoothstep(-u_blur, u_blur, d));
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}`;

function createRenderer(canvas) {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true });
  gl.getExtension('OES_standard_derivatives');
  let dead = false;

  function program(vs, fs) {
    const make = (type, src) => {
      const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    const p = gl.createProgram();
    gl.attachShader(p, make(gl.VERTEX_SHADER, vs)); gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, a = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i++) { const n = gl.getActiveAttrib(p, i).name; a[n] = gl.getAttribLocation(p, n); }
    return { p, u, a };
  }
  const cover = program(VS_COVER, FS_COVER), shadow = program(VS_SHADOW, FS_SHADOW);

  // ----- geometry, rebuilt when size, corner radius or thickness change -----
  const ROWS = 24;  // rows down the cover's height: enough for a smooth bend
  let geo = null;
  function buildGeometry(P) {
    const key = `${P.size}|${P.radius}|${P.thick}`;
    if (geo && geo.key === key) return geo;
    const w = P.size, h = w / 2, r = Math.min(P.radius, w * 0.45);
    const verts = [], idx = [];
    // the two sheets: a grid of 3 columns by ROWS rows, once per side
    for (const side of [1, -1]) {
      const base = verts.length / 5;
      for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= 2; i++) verts.push(-h + i * h, -h + (j / ROWS) * w, side, 0, 0);
      for (let j = 0; j < ROWS; j++) for (let i = 0; i < 2; i++) {
        const a = base + j * 3 + i, b = a + 1, c = a + 3, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const sheetCount = idx.length;
    // the edge band: walk the rounded outline (sides split into rows so they bend with the sheets)
    const outline = [];
    const arc = (cx, cy, a0) => { for (let k = 0; k <= 6; k++) { const t = a0 + (k / 6) * Math.PI / 2; outline.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r, Math.cos(t), Math.sin(t)]); } };
    const sideRows = (x, nx, y0, y1) => { for (let j = 1; j < ROWS; j++) { const y = y0 + (y1 - y0) * j / ROWS; outline.push([x, y, nx, 0]); } };
    arc(h - r, -h + r, -Math.PI / 2);            // top right
    sideRows(h, 1, -h + r, h - r);               // right side, going down
    arc(h - r, h - r, 0);                        // bottom right
    arc(-h + r, h - r, Math.PI / 2);             // bottom left
    sideRows(-h, -1, h - r, -h + r);             // left side, going up
    arc(-h + r, -h + r, Math.PI);                // top left
    const eBase = verts.length / 5;
    for (const [x, y, nx, ny] of outline) { verts.push(x, y, 1, nx, ny); verts.push(x, y, -1, nx, ny); }
    for (let k = 0; k < outline.length; k++) {
      const a = eBase + k * 2, b = eBase + ((k + 1) % outline.length) * 2;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
    if (geo) { gl.deleteBuffer(geo.vbo); gl.deleteBuffer(geo.ibo); }
    const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    const ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    geo = { key, vbo, ibo, sheetCount, edgeCount: idx.length - sheetCount, radius: r };
    return geo;
  }
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  // ----- textures -----
  const textures = new Map();  // url -> { sharp, soft } once loaded
  const upload = (src, mip) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mip) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return t;
  };
  function prepare(url) {
    if (textures.has(url)) return;
    textures.set(url, null);
    loadCover(url).then(src => { if (src && !dead) textures.set(url, { sharp: upload(src.sharp, true), soft: upload(src.soft, false) }); });
  }

  // ----- drawing -----
  const Rcols = R => [R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2]];
  const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    gl.viewport(0, 0, pw, ph);
    return [W, H];
  }

  function drawCover(c, P, g) {
    const tex = textures.get(c.img);
    const u = cover.u;
    const popping = c.s < 0.8;
    const sx = popping ? c.s : Math.min(c.s, 1.03), sy = popping ? c.s : Math.min(2 - c.s, 1.03);
    const rate = (DEG * SEG / P.size) * (2.5 / 3);  // the strip version's bend, spread evenly over the height
    gl.uniformMatrix3fv(u.u_R, false, Rcols(c.R));
    gl.uniform3f(u.u_T, c.x, c.y, c.z);
    gl.uniform2f(u.u_scale, sx, sy);
    gl.uniform2f(u.u_bend, c.bt * rate, c.bb * rate);
    gl.uniform1f(u.u_focus, c.focus || 0);
    gl.uniform1f(u.u_gloss, (-c.R[0][2] * 0.7 + c.R[1][2] * 0.35) * P.size);
    gl.uniform1f(u.u_has, tex ? 1 : 0);
    if (tex) {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex.sharp);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex.soft);
    }
    gl.drawElements(gl.TRIANGLES, g.sheetCount, gl.UNSIGNED_SHORT, 0);
    if (P.thick > 0) gl.drawElements(gl.TRIANGLES, g.edgeCount, gl.UNSIGNED_SHORT, g.sheetCount * 2);
  }

  function draw({ P, ax, ay, pile, flying }) {
    if (dead) return;
    const [W, H] = resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // covers, back to front
    const g = buildGeometry(P);
    gl.useProgram(cover.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ibo);
    const A = cover.a;
    gl.enableVertexAttribArray(A.a_pos); gl.vertexAttribPointer(A.a_pos, 2, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(A.a_side); gl.vertexAttribPointer(A.a_side, 1, gl.FLOAT, false, 20, 8);
    gl.enableVertexAttribArray(A.a_edgeN); gl.vertexAttribPointer(A.a_edgeN, 2, gl.FLOAT, false, 20, 12);
    const u = cover.u;
    gl.uniform1i(u.u_sharp, 0); gl.uniform1i(u.u_soft, 1);
    gl.uniform1f(u.u_half, P.thick / 2); gl.uniform1f(u.u_vsize, P.size); gl.uniform1f(u.u_size, P.size); gl.uniform1f(u.u_radius, g.radius);
    gl.uniform1f(u.u_reflection, P.reflection); gl.uniform1f(u.u_shininess, P.shininess);
    gl.uniform3f(u.u_light, LIGHT[0], LIGHT[1], LIGHT[2]);
    gl.uniform2f(u.u_anchor, ax, ay); gl.uniform2f(u.u_view, W, H);
    const visible = pile.filter(c => !c.hidden);
    const order = [...visible, ...flying.slice().sort((a, b) => a.z - b.z)];
    for (const c of order) drawCover(c, P, g);
    gl.disableVertexAttribArray(A.a_side); gl.disableVertexAttribArray(A.a_edgeN);

    // shadows: on top of what they fall on, hidden behind anything nearer
    gl.depthMask(false);
    gl.useProgram(shadow.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(shadow.a.a_pos); gl.vertexAttribPointer(shadow.a.a_pos, 2, gl.FLOAT, false, 8, 0);
    const su = shadow.u;
    gl.uniform2f(su.u_anchor, ax, ay); gl.uniform2f(su.u_view, W, H);
    const softShadow = (R, T, box, radius, blur, opacity) => {
      if (opacity < 0.005) return;
      gl.uniformMatrix3fv(su.u_R, false, R);
      gl.uniform3f(su.u_T, T[0], T[1], T[2]);
      gl.uniform2f(su.u_half, box + blur, box + blur);
      gl.uniform1f(su.u_box, box); gl.uniform1f(su.u_radius, radius);
      gl.uniform1f(su.u_blur, blur); gl.uniform1f(su.u_opacity, opacity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    for (const c of visible) {
      // the top cover's own resting shadow, just behind it (CSS: 0 3px 7px at 32%)
      if (c.topShadow > 0.01) {
        const R = c.R, off = [0, 3, -P.thick / 2 - 0.3];
        const T = [c.x + R[0][1] * off[1] + R[0][2] * off[2], c.y + R[1][1] * off[1] + R[1][2] * off[2], c.z + R[2][1] * off[1] + R[2][2] * off[2]];
        softShadow(Rcols(R), T, P.size / 2 - 2, g.radius, 7, 0.32 * c.topShadow);
      }
      // the shadow a dropping cover casts on whatever is at rest under it
      const sh = c.dropShadow;
      if (sh) softShadow(IDENTITY, [sh.x, sh.y, sh.z], (P.size / 2 + 10) * sh.scale, Math.min(P.radius, P.size / 12), 22 * sh.scale, 0.42 * sh.opacity);
    }
    gl.depthMask(true);
  }

  // Which flying cover is under a screen point, front-most first (outline only, ignoring the bend).
  function pick(covers, px, py, { x: ax, y: ay }, P) {
    let best = null;
    for (const c of covers) {
      const R = c.R, h = P.size / 2;
      const pts = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => {
        const X = R[0][0] * x + R[0][1] * y + c.x, Y = R[1][0] * x + R[1][1] * y + c.y, Z = R[2][0] * x + R[2][1] * y + c.z;
        const k = PERSPECTIVE / Math.max(1, PERSPECTIVE - Z);
        return [ax + X * k, ay + Y * k];
      });
      let pos = 0, neg = 0;
      for (let i = 0; i < 4; i++) {
        const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % 4];
        const cr = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
        if (cr > 0) pos++; else if (cr < 0) neg++;
      }
      if ((pos === 0 || neg === 0) && (!best || c.z > best.z)) best = c;
    }
    return best;
  }

  return { prepare, draw, pick, destroy() { dead = true; } };
}

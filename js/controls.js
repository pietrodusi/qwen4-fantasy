// Orbit controls (task 6) — pointer events only, so mouse / touch / pen all
// take one code path. The canvas carries `touch-action: none` (task 1 CSS),
// so the browser never steals drag or pinch gestures.
//
//   one pointer + drag  → orbit (theta -= dx·k, phi -= dy·k, k = 0.005)
//   two pointers        → pinch zoom (dist *= prevSpread / spread)
//   wheel               → zoom (dist *= exp(deltaY · 0.001))
//   released drag       → momentum, decaying ~0.92 per frame
//   idle ≥ idleResumeSec→ slow auto-orbit (any input stops it at once)
//
// Spherical convention matches main.js / THREE: phi is the polar angle from
// +Y, theta the azimuth from +Z toward +X; state is seeded from the camera's
// current position, so a ?cam=… seed in main.js is respected.
export function createOrbitControls(THREE, camera, domElement, opts = {}) {
  const o = {
    minDist: 6,
    maxDist: 60,
    minPhi: 0.05,
    maxPhi: Math.PI - 0.05,
    autoOrbitSpeed: 0.03,
    idleResumeSec: 4,
    ...opts,
  };

  const sph = new THREE.Spherical().setFromVector3(camera.position);
  const state = { theta: sph.theta, phi: sph.phi, dist: sph.radius };

  const pointers = new Map(); // pointerId → { x, y } (client coords)
  let prevSpread = 0;
  let momTheta = 0; // per-frame momentum from the last drag delta
  let momPhi = 0;
  let idle = 0; // seconds since last input

  const clampPhi = (p) => Math.min(o.maxPhi, Math.max(o.minPhi, p));
  const clampDist = (d) => Math.min(o.maxDist, Math.max(o.minDist, d));

  function onPointerDown(e) {
    // Right/middle button opens the context menu and must not orbit; touch
    // and pen report button 0 on contact, so this only gates mouse pointers.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Capture keeps moves flowing when the finger leaves the canvas; if the
    // pointer is already gone (synthetic events, released-between-frames
    // races) the capture is an optimization, not a requirement — never let it
    // kill the gesture.
    try {
      domElement.setPointerCapture(e.pointerId);
    } catch {
      /* pointer not capturable; gesture proceeds uncaptured */
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      prevSpread = Math.hypot(a.x - b.x, a.y - b.y);
    }
    idle = 0;
    momTheta = 0;
    momPhi = 0;
  }

  function onPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    idle = 0;
    if (pointers.size === 1) {
      const k = 0.005;
      state.theta -= dx * k;
      state.phi = clampPhi(state.phi - dy * k);
      // Latest drag delta doubles as the release momentum estimate.
      momTheta = -dx * k;
      momPhi = -dy * k;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const spread = Math.hypot(a.x - b.x, a.y - b.y);
      if (prevSpread > 0 && spread > 0) {
        state.dist = clampDist(state.dist * (prevSpread / spread));
      }
      prevSpread = spread;
      momTheta = 0;
      momPhi = 0;
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) prevSpread = 0;
    if (pointers.size === 1) {
      // Pinch → drag transition: the remaining pointer keeps its tracked
      // position (no jump); drop momentum so a pinch never flings the view.
      momTheta = 0;
      momPhi = 0;
    }
    // pointers.size === 0: the last drag's momentum persists and decays in
    // update() — that is the intended inertia.
  }

  function onWheel(e) {
    e.preventDefault();
    state.dist = clampDist(state.dist * Math.exp(e.deltaY * 0.001));
    idle = 0;
    momTheta = 0;
    momPhi = 0;
  }

  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('pointercancel', onPointerUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });

  function update(dt) {
    if (
      pointers.size === 0 &&
      (Math.abs(momTheta) > 1e-6 || Math.abs(momPhi) > 1e-6)
    ) {
      state.theta += momTheta;
      state.phi = clampPhi(state.phi + momPhi);
      momTheta *= 0.92;
      momPhi *= 0.92;
    }
    idle += dt;
    if (idle >= o.idleResumeSec && o.autoOrbitSpeed !== 0) {
      state.theta += o.autoOrbitSpeed * dt;
    }
    camera.position.setFromSphericalCoords(state.dist, state.phi, state.theta);
    camera.lookAt(0, 0, 0);
  }

  return { update, state };
}
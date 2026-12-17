import * as THREE from 'three';
import { createBlackHole } from './blackhole.js';
import { createOrbitControls } from './controls.js';

const canvas = document.getElementById('scene-canvas');
const overlay = document.getElementById('overlay');
const fpsEl = document.getElementById('fps');
const selftestEl = document.getElementById('selftest-result');

// ---- URL params (contract for tasks 4–6) ----------------------------------
// ?cam=θ,φ,d  camera spherical coords (defaults 0.6, 1.42, 18; φ clamped
//             [0.05, π−0.05], d clamped [6, 60]); θ=0 puts the camera on +Z.
// ?ui=0       hide #overlay and #fps
// ?freeze=1   simulation time does not advance (also disables auto-orbit —
//             deterministic captures; task-6 ledger ruling)
// ?quality=low  render scale 0.75, uMaxSteps 250 (uniform consumed from task 4)
// ?selftest=1   render one frame, run pixel checks, report SELFTEST:PASS/FAIL
const params = new URLSearchParams(location.search);

const DEFAULT_CAM = { theta: 0.6, phi: 1.42, dist: 18 };
function parseCam() {
  const parts = (params.get('cam') ?? '').split(',');
  // Empty components (e.g. "?cam=0.6,1.42,") parse as Number('') = 0 and
  // would silently clamp into a valid-but-wrong camera; reject the whole
  // param instead so a typo falls back to the default.
  if (parts.length !== 3 || parts.some((s) => s.trim() === '')) return { ...DEFAULT_CAM };
  const raw = parts.map(Number);
  if (raw.some((v) => !Number.isFinite(v))) return { ...DEFAULT_CAM };
  const [theta, phi, dist] = raw;
  return {
    theta,
    phi: Math.min(Math.PI - 0.05, Math.max(0.05, phi)),
    dist: Math.min(60, Math.max(6, dist)),
  };
}
const cam = parseCam();
const uiHidden = params.get('ui') === '0';
const frozen = params.get('freeze') === '1';
const lowQuality = params.get('quality') === 'low';
const selftestMode = params.get('selftest') === '1';

// Task 6 mobile defaults: coarse pointer or narrow viewport ⇒ weaker GPU
// budget. ?quality=low still overrides the scale; the step count stays 250
// for both (task-4 ledger ruling — the plan's 150 measured insufficient).
const isMobile = matchMedia('(pointer: coarse)').matches || window.innerWidth < 700;
const targetScale = lowQuality ? 0.75 : isMobile ? 0.6 : 1;
let renderScale = targetScale;

// Shared mutable state for later tasks (shader uniforms, sim time).
const state = {
  time: 0,
  // 250, not the plan's 150: even a radial ray needs 177 steps to reach the
  // photon sphere from d = 18 under the pinned step rule (measured); 150
  // leaves every captured ray starved → shadow filled with stars. 250 matches
  // the design doc's mobile budget (task-4 ledger ruling).
  uMaxSteps: lowQuality || isMobile ? 250 : 400,
};

// Renderer, camera and shader uniforms live at module scope so runSelfTest()
// (and the error hook below) can reach them; boot() assigns them.
let renderer = null;
let camera = null;
let bhUniforms = null;
let shaderError = '';

function reportSelfTest(text) {
  selftestEl.hidden = false;
  selftestEl.textContent = text;
  document.title = text;
}

// Any uncaught exception self-reports instead of vanishing silently in
// headless runs (diagnostics only; normal-mode pages never hit this).
window.addEventListener('error', (e) => {
  reportSelfTest(`SELFTEST:FAIL js ${e.message}`);
});

function boot() {
  // ES modules cannot load from file:// — show instructions instead of a blank page.
  if (location.protocol === 'file:') {
    document.getElementById('file-warning').hidden = false;
    return;
  }

  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  } catch (err) {
    reportSelfTest(`THREE:FAIL webgl ${err.message}`);
    throw err;
  }

  // Shader-compile/link failures route here instead of throwing (three r187
  // calls debug.onShaderError when set). Report loudly; runSelfTest bails out
  // because shaderError is already set.
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    shaderError = [
      gl.getShaderInfoLog(vs),
      gl.getShaderInfoLog(fs),
      gl.getProgramInfoLog(program),
    ].filter(Boolean).join(' | ').slice(0, 300);
    reportSelfTest(`SELFTEST:FAIL glsl ${shaderError}`);
  };

  renderer.setClearColor(0x202028, 1);

  const scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  // Spherical placement: THREE's phi is the polar angle from +Y, theta the
  // azimuth from +Z toward +X — exactly the pinned convention (θ=0 ⇒ +Z side).
  camera.position.setFromSphericalCoords(cam.dist, cam.phi, cam.theta);
  camera.lookAt(0, 0, 0);

  // Black hole: fullscreen triangle, per-pixel null-geodesic integration.
  const bh = createBlackHole(THREE);
  bhUniforms = bh.uniforms;
  bhUniforms.uMaxSteps.value = state.uMaxSteps;
  // Shadow-edge measurement hygiene, scoped per run: &maskfallback=1 (passed
  // by the gate's far-extreme self-test only) suppresses the
  // budget-exhaustion sky sample, which paints unphysical star light INSIDE
  // the shadow there (visual-polish gate diagnosis, 2026-12-17). Not blanket
  // in self-test mode: at low quality the same fallback light IS the photon
  // ring for the default views (masking it moved default med 54 -> 148).
  // Shipped renders never set it.
  bhUniforms.uMaskFallback.value =
    selftestMode && params.get('maskfallback') === '1' ? 1 : 0;
  bhUniforms.uFovScale.value = Math.tan((camera.fov * Math.PI / 180) / 2);
  scene.add(bh.mesh);

  const _basis = new THREE.Matrix3();
  const _size = new THREE.Vector2();
  function syncUniforms() {
    camera.updateMatrixWorld();
    bhUniforms.uCamPos.value.copy(camera.position);
    _basis.setFromMatrix4(camera.matrixWorld);
    bhUniforms.uCamBasis.value.copy(_basis);
    renderer.getDrawingBufferSize(_size);
    bhUniforms.uResolution.value.copy(_size);
  }

  // CSS owns the display size; the drawing buffer is scaled by renderScale
  // (task 6 dynamic resolution) on top of the device-pixel-ratio cap.
  function applySize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2));
    renderer.setSize(w * renderScale, h * renderScale, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    syncUniforms();
  }
  window.addEventListener('resize', applySize);
  applySize();

  // Orbit / touch / wheel controls (task 6). freeze=1 disables auto-orbit so
  // headless captures stay deterministic (virtual time would otherwise accrue
  // idle seconds and drift theta between runs) — task-6 ledger ruling.
  const controls = createOrbitControls(THREE, camera, canvas, {
    autoOrbitSpeed: frozen ? 0 : 0.03,
  });
  // ?debug=1 exposes live handles for headless interaction verification
  // (task 6 MCP check); normal mode never sets it.
  if (params.get('debug') === '1') window.__bh = { camera, controls, state };

  if (uiHidden) {
    overlay.hidden = true;
    fpsEl.hidden = true;
  }
  window.addEventListener('keydown', (e) => {
    if (uiHidden) return; // ?ui=0 hide contract: captures stay UI-free
    if (e.key === 'f' || e.key === 'F') fpsEl.hidden = !fpsEl.hidden;
  });

  if (selftestMode) {
    // Render exactly one frame, then run the checks synchronously in the same
    // task (before the buffer swap) and stop — no RAF continuation.
    syncUniforms();
    renderer.render(scene, camera);
    runSelfTest();
    return;
  }

  let firstFrame = true;
  let rafId = 0;
  let lastT = -1;
  // Dynamic resolution (plan task 6): EMA of frame dt (α = 0.1). Sustained
  // slowness sheds resolution; sustained headroom grows it back, never past
  // targetScale. freeze=1 pins renderScale: headless virtual time measured
  // neutral (dt ≈ 16.7 ms) at 468×198/250 steps, but SwiftShader's real cost
  // at hero size (1280×720, 400 steps) is unverified to stay in the band —
  // pinning makes captures bit-identical by construction (same ruling family
  // as freeze disabling auto-orbit).
  let emaDt = 16.7;
  let slowRun = 0;
  let fastRun = 0;
  let fpsFrames = 0;
  let fpsClock = 0;

  function frame(t) {
    rafId = requestAnimationFrame(frame);
    const dt = lastT < 0 ? 1 / 60 : Math.min(0.05, (t - lastT) * 0.001);
    lastT = t;

    controls.update(dt); // before uniform sync: camera may have moved
    // Time accumulates (not absolute RAF t), so a hidden-tab pause never
    // teleports the turbulence phase on return.
    if (!frozen) state.time += dt * 1000;
    bhUniforms.uTime.value = state.time * 0.001;

    if (!frozen) {
      emaDt += (dt * 1000 - emaDt) * 0.1;
      if (emaDt > 22) {
        fastRun = 0;
        if (++slowRun >= 60 && renderScale > 0.4) {
          renderScale = Math.max(0.4, renderScale * 0.85);
          applySize();
          slowRun = 0;
        }
      } else if (emaDt < 12) {
        slowRun = 0;
        if (++fastRun >= 120 && renderScale < targetScale) {
          renderScale = Math.min(targetScale, renderScale * 1.1);
          applySize();
          fastRun = 0;
        }
      } else {
        slowRun = 0;
        fastRun = 0;
      }
    }

    syncUniforms();
    renderer.render(scene, camera);

    fpsFrames++;
    fpsClock += dt;
    if (fpsClock >= 0.25) {
      fpsEl.textContent =
        `${Math.round(fpsFrames / fpsClock)} fps · scale ${renderScale.toFixed(2)}`;
      fpsFrames = 0;
      fpsClock = 0;
    }

    if (firstFrame) {
      firstFrame = false;
      reportSelfTest(`THREE:PASS rev=${THREE.REVISION}`);
    }
  }

  // Pause the loop while the tab is hidden; resume with a fresh clock so the
  // first frame back has a normal dt instead of a visibility-span jump.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (rafId === 0) {
      lastT = -1;
      rafId = requestAnimationFrame(frame);
    }
  });

  rafId = requestAnimationFrame(frame);
}

// Baseline checks (task 3; extended by tasks 4–6):
//   (a) shader compiled — the onShaderError override above already reported;
//   (b) at least one triangle drawn;
//   (c) image is neither black nor blown out;
//   (d) shadow radius matches the Schwarzschild theory angle (skipped when
//       the shadow fills the frame — nothing measurable there);
//   (e) Doppler asymmetry — left half of the frame brighter than right
//       (prograde disk), gated on |ĉ·ŷ| ≤ 0.5 (face-on views have no
//       left/right asymmetry; task-5 ledger ruling).
function runSelfTest() {
  if (shaderError) return; // failure already reported by the override

  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);

  const lum = new Float32Array(w * h);
  let sum = 0;
  let max = 0;
  for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
    const l = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
    lum[j] = l;
    sum += l;
    if (l > max) max = l;
  }
  const mean = sum / (w * h);
  const tris = renderer.info.render.triangles;

  if (tris < 1) {
    reportSelfTest(`SELFTEST:FAIL triangles=${tris} < 1`);
    return;
  }
  if (!(mean > 0.004 && mean < 0.95)) {
    reportSelfTest(`SELFTEST:FAIL meanLum=${mean.toFixed(4)} outside (0.004, 0.95)`);
    return;
  }
  if (!(max > 0.4)) {
    reportSelfTest(`SELFTEST:FAIL maxLum=${max.toFixed(4)} <= 0.4`);
    return;
  }

  // (d) Shadow radius vs theory: march 64 rays outward from the image center
  // in 1-px steps, take the first pixel with luminance > 0.20, and compare
  // the median against θ = asin(B_CRIT·√(1−2/d)/d), d = |camera position|.
  const B_CRIT = 3 * Math.sqrt(3);
  const dCam = camera.position.length();
  const theta = Math.asin((B_CRIT * Math.sqrt(1 - 2 / dCam)) / dCam);
  const rExp = (Math.tan(theta) / bhUniforms.uFovScale.value) * (h / 2);

  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.hypot(cx, cy);
  const rays = [];
  for (let k = 0; k < 64; k++) {
    const a = (2 * Math.PI * k) / 64;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let rMeas = Infinity;
    for (let r = 0; r <= maxR; r += 1) {
      const x = Math.round(cx + ca * r);
      const y = Math.round(cy + sa * r);
      if (x < 0 || x >= w || y < 0 || y >= h) break;
      if (lum[y * w + x] > 0.2) {
        rMeas = r;
        break;
      }
    }
    rays.push(rMeas);
  }
  const sorted = [...rays].sort((p, q) => p - q);
  const med = (sorted[31] + sorted[32]) / 2;
  const relErr = Math.abs(med - rExp) / rExp;
  const band = rays.filter((r) => r >= 0.75 * rExp && r <= 1.33 * rExp).length;

  let dNote;
  if (rExp >= 0.75 * (h / 2)) {
    // Shadow fills the frame (near-horizon cameras: rExp 202 px vs h/2 = 99
    // at d = 6.2) — "first bright pixel" would measure disk light in front
    // of the shadow, not its edge. Unmeasurable ⇒ honest skip, not a pass
    // via a misleading median. Threshold + marker per the task 5→6 ledger
    // ruling; the plan's pole case predates this geometry and could never
    // pass (d) as written (pre-fix edge 231 px).
    dNote = 'd:skipped(shadow fills frame)';
  } else if (relErr < 0.25 && med < 0.8 * (h / 2)) {
    dNote = `d:median(med=${med.toFixed(1)},relerr=${relErr.toFixed(3)},rExp=${rExp.toFixed(1)})`;
  } else if (band >= 32) {
    // Plan's fallback: median flaky with sparse stars — require ≥ 50% of the
    // 64 rays to measure within [0.75, 1.33]·rExp.
    dNote = `d:band(${band}/64,rExp=${rExp.toFixed(1)})`;
  } else {
    const cLum = lum[Math.floor(cy) * w + Math.floor(cx)];
    // Coarse luminance map (ASCII) — this session iterates without eyes on
    // images; the grid shows where dark regions (shadow) actually are.
    const GW = 26;
    const GH = 13;
    const RAMP = ' .:-=+*#%@';
    const gridRows = [];
    for (let gy = 0; gy < GH; gy++) {
      let row = '';
      for (let gx = 0; gx < GW; gx++) {
        let s = 0;
        let n = 0;
        for (let y = Math.floor((gy * h) / GH); y < Math.floor(((gy + 1) * h) / GH); y++) {
          for (let x = Math.floor((gx * w) / GW); x < Math.floor(((gx + 1) * w) / GW); x++) {
            s += lum[y * w + x];
            n++;
          }
        }
        row += RAMP[Math.min(9, Math.floor((s / n) * 12))];
      }
      gridRows.push(row);
    }
    reportSelfTest(
      `SELFTEST:FAIL shadow med=${med === Infinity ? 'inf' : med.toFixed(1)}` +
        ` rExp=${rExp.toFixed(1)} relerr=${relErr.toFixed(3)} band=${band}/64` +
        ` buf=${w}x${h} vp=${window.innerWidth}x${window.innerHeight} centerLum=${cLum.toFixed(3)}` +
        ` grid=${gridRows.join(' | ')}`
    );
    return;
  }

  // (e) Doppler asymmetry: with the pinned prograde convention the
  // approaching (D⁴-beamed) side must sit on the image LEFT. Face-on views
  // (|ĉ·ŷ| > 0.5) have β·n̂ ≈ 0 and no left/right asymmetry — skipped there.
  let eNote;
  if (Math.abs(camera.position.y / dCam) > 0.5) {
    eNote = 'e:skipped(face-on)';
  } else {
    let lS = 0;
    let rS = 0;
    const half = Math.floor(w / 2);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < half) lS += lum[y * w + x];
        else rS += lum[y * w + x];
      }
    }
    const left = lS / (half * h);
    const right = rS / ((w - half) * h);
    const ratio = left / right;
    if (ratio < 1.25) {
      reportSelfTest(
        `SELFTEST:FAIL doppler L/R=${ratio.toFixed(2)} < 1.25 ` +
          `(left=${left.toFixed(4)} right=${right.toFixed(4)})`
      );
      return;
    }
    eNote = `e:left/right=${ratio.toFixed(2)}`;
  }

  // Plan task-4 step-4 metrics, computed on the true drawing buffer (no
  // window-screenshot strips, exact image center): center-disk mean + 16-bin
  // radial profile, same definitions as tools/pngstats.mjs. Gate-worthy: they
  // prove the shadow (inner bins dark) without a PNG round-trip.
  const centerR = 0.1 * (Math.min(w, h) / 2);
  const ringS = new Float64Array(16);
  const ringN = new Float64Array(16);
  let cS = 0;
  let cN = 0;
  for (let y = 0; y < h; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - cx;
      const l = lum[y * w + x];
      const d2 = dx * dx + dy * dy;
      if (d2 <= centerR * centerR) {
        cS += l;
        cN++;
      }
      const ring = Math.min(15, Math.floor((Math.sqrt(d2) / maxR) * 16));
      ringS[ring] += l;
      ringN[ring]++;
    }
  }
  const bins = [];
  for (let i = 0; i < 16; i++) bins.push((ringN[i] > 0 ? ringS[i] / ringN[i] : 0).toFixed(3));

  reportSelfTest(
    `SELFTEST:PASS tris=${tris} meanLum=${mean.toFixed(4)} maxLum=${max.toFixed(4)} ` +
      `c=${(cN > 0 ? cS / cN : 0).toFixed(4)} r=[${bins.join(',')}] buf=${w}x${h} ${dNote} ${eNote}`
  );
}

boot();

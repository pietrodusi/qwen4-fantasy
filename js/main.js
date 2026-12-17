import * as THREE from 'three';

const canvas = document.getElementById('scene-canvas');
const overlay = document.getElementById('overlay');
const fpsEl = document.getElementById('fps');
const selftestEl = document.getElementById('selftest-result');

// ---- URL params (contract for tasks 4–6) ----------------------------------
// ?cam=θ,φ,d  camera spherical coords (defaults 0.6, 1.42, 18; φ clamped
//             [0.05, π−0.05], d clamped [6, 60]); θ=0 puts the camera on +Z.
// ?ui=0       hide #overlay and #fps
// ?freeze=1   simulation time does not advance
// ?quality=low  render scale 0.75, uMaxSteps 150 (uniform consumed from task 4)
// ?selftest=1   render one frame, run pixel checks, report SELFTEST:PASS/FAIL
const params = new URLSearchParams(location.search);

const DEFAULT_CAM = { theta: 0.6, phi: 1.42, dist: 18 };
function parseCam() {
  const raw = (params.get('cam') ?? '').split(',').map(Number);
  if (raw.length !== 3 || raw.some((v) => !Number.isFinite(v))) return { ...DEFAULT_CAM };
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
const renderScale = lowQuality ? 0.75 : 1;

// Shared mutable state for later tasks (shader uniforms, sim time).
const state = {
  time: 0,
  uMaxSteps: lowQuality ? 150 : 400, // consumed by the black hole shader (task 4)
};

// Renderer + shader-error diagnostics live at module scope so runSelfTest()
// (and the error hook below) can reach them.
let renderer = null;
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
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  // Spherical placement: THREE's phi is the polar angle from +Y, theta the
  // azimuth from +Z toward +X — exactly the pinned convention (θ=0 ⇒ +Z side).
  camera.position.setFromSphericalCoords(cam.dist, cam.phi, cam.theta);
  camera.lookAt(0, 0, 0);

  // Placeholder: a bright cube proving the 3D pipeline works.
  // Replaced by the black hole shader in task 4.
  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xff8040 })
  );
  scene.add(cube);

  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * renderScale);
    renderer.setSize(w, h, false); // CSS owns the display size
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  if (uiHidden) {
    overlay.hidden = true;
    fpsEl.hidden = true;
  }

  if (selftestMode) {
    // Render exactly one frame, then run the checks synchronously in the same
    // task (before the buffer swap) and stop — no RAF continuation.
    renderer.render(scene, camera);
    runSelfTest();
    return;
  }

  let firstFrame = true;
  function frame(t) {
    requestAnimationFrame(frame);
    if (!frozen) state.time = t;
    cube.rotation.x = state.time * 0.0004;
    cube.rotation.y = state.time * 0.0006;
    renderer.render(scene, camera);
    if (firstFrame) {
      firstFrame = false;
      reportSelfTest(`THREE:PASS rev=${THREE.REVISION}`);
    }
  }
  requestAnimationFrame(frame);
}

// Baseline checks (task 3; extended by tasks 4–6):
//   (a) shader compiled — the onShaderError override above already reported;
//   (b) at least one triangle drawn;
//   (c) image is neither black nor blown out.
function runSelfTest() {
  if (shaderError) return; // failure already reported by the override

  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);

  let sum = 0;
  let max = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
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
  reportSelfTest(
    `SELFTEST:PASS tris=${tris} meanLum=${mean.toFixed(4)} maxLum=${max.toFixed(4)}`
  );
}

boot();

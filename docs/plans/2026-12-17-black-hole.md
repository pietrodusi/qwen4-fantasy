# Real-Time Black Hole Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A single-page three.js experience that per-pixel ray-traces null geodesics in Schwarzschild spacetime, rendering a lensed starfield, a physically-correct black hole shadow, and a Doppler-beamed accretion disk — mobile friendly, no build step.

**Architecture:** A fullscreen triangle drawn with a custom GLSL ES 3.00 shader does all rendering: per-pixel photon geodesic integration (velocity-Verlet, adaptive step), disk emission with relativistic Doppler beaming, procedural starfield. Vendored three.js 0.187.0 (ESM via import map) is the renderer; `js/main.js` owns the loop, camera, URL params, and an in-page self-test. `js/geodesic.js` is a Node-testable JS mirror of the shader math. Headless Chrome (SwiftShader WebGL2 — verified working on this machine) runs the page and reports pixel-level assertions via `--dump-dom`.

**Tech Stack:** three.js 0.187.0 (vendored ESM), vanilla ES modules, GLSL ES 3.00 (WebGL2), Node 22 (`node:test`, `node:zlib`), headless Chrome.

**Spec:** `docs/designs/2026-12-17-black-hole-design.md`

## Global Constraints

- Geometric units: **M = 1** everywhere in simulation and tests.
- three.js vendored at `vendor/three.module.js` (0.187.0 from jsdelivr). **No runtime CDN fetches, no bundler, zero npm dependencies** (no `node_modules` at all).
- ES modules require HTTP: every test/shot run goes through `tools/serve.mjs`. `main.js` detects `location.protocol === 'file:'` and shows instructions instead of a blank canvas.
- GLSL ES 3.00 via `glslVersion: THREE.GLSL3`; `precision highp float;` is mandatory in the fragment shader.
- **Mobile friendly (hard requirement):** works from 320 px wide on touch devices: viewport meta `width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no`; `touch-action: none` on canvas; one-finger orbit, pinch zoom; overlay text via `clamp()` + safe-area insets; coarse-pointer/narrow defaults: render scale 0.6, `uMaxSteps` 250, devicePixelRatio cap 1.5.
- Windows PowerShell 5.1: chain commands with `;`, never `&&` / `||`.
- Node ≥ 22 (`node --test`).
- Commit after every task (repo git-inits in task 1). Messages: `"task N: <summary>"`.

**Pinned constants (do not re-derive):** horizon `r_h = 2`; photon sphere `r = 3`; critical impact parameter `B_CRIT = 3√3 ≈ 5.196152`; disk `R_IN = 3.2`, `R_OUT = 20`; escape radius `R_ESC = 45`; camera distance clamp `[6, 60]`, φ clamp `[0.05, π − 0.05]`; default camera θ = 0.6, φ = 1.42, d = 18. Adaptive step rule: `h(r) = clamp(0.02 · (min(r, 45)/3)^1.5, 0.002, 0.9)`.

**Pinned disk rotation convention:** prograde, orbital tangent `= normalize(cross(vec3(0,1,0), p))`; material at +X moves toward −Z. Default camera sits on the +Z side ⇒ the Doppler-bright side appears on the image **left**.

## File Structure

```
index.html              page shell, overlay, import map, mobile CSS
js/main.js              boot, render loop, URL params, self-test, perf scaling
js/controls.js          pointer/touch/wheel orbit + pinch zoom + auto-orbit
js/blackhole.js         fullscreen-triangle ShaderMaterial + all GLSL
js/geodesic.js          JS reference integrator (Node-testable mirror of GLSL math)
vendor/three.module.js  three.js 0.187.0 ESM
tools/serve.mjs         zero-dependency static server
tools/shot.mjs          headless render harness (screenshot or self-test)
tools/pngstats.mjs      minimal PNG decoder + image stats
tests/geodesic.test.mjs physics unit tests (node:test)
README.md               what it is, how to run, physics notes
```

## Review Focus

1. **Shader fails to compile on some driver** (precision, dynamic loop bounds) → blank/error page. Pinned: task 3 self-test overrides `renderer.debug.onShaderError` and reports FAIL; every later task runs that self-test headless.
2. **User double-clicks `index.html`** → ES-module CORS → blank page. Pinned: task 1 `file://` detection shows instructions; harness always serves over HTTP.
3. **Integrator NaN/blowup** (r⁵ singularity, oversized steps) → all-white or all-black screen. Pinned: task 2 conservation tests; task 3 self-test asserts mean luminance ∈ (0.004, 0.95) and max > 0.4.
4. **Perf cliff on weak GPU / HiDPI / mobile** → slideshow. Pinned: task 6 pixelRatio cap + dynamic resolution + mobile defaults; headless shots run `quality=low`.
5. **Camera degenerates** (inside horizon, pole flip, NaN from gestures) → empty render. Pinned: task 6 clamps; task 6 extreme `?cam=` shots pass self-test.
6. **Mobile gestures/layout**: page scrolls or double-tap-zooms instead of orbiting; overlay overflows at 320 px. Pinned: task 6 `touch-action` + pointer/pinch handling; task 7 runs self-test + shot at 390×844 and a 320 px layout check.

---

### Task 1: Scaffold, vendored three.js, static server

**Files:**
- Create: `.gitignore`, `vendor/three.module.js`, `tools/serve.mjs`, `index.html`, `js/main.js`, `README.md` (stub)

**Interfaces:**
- Consumes: nothing (first task).
- Produces:
  - `tools/serve.mjs` exports `startServer({ port = 0, root = process.cwd() }) -> Promise<{ port, url, close() }>`; CLI mode `node tools/serve.mjs [port]` serves repo root on 8123 (env `PORT` overrides). MIME map: `.html`→text/html, `.js`/`.mjs`→text/javascript, `.css`→text/css, `.png`→image/png, `.json`→application/json, `.md`→text/markdown. Path-traversal safe (resolved path must stay inside root); 404 otherwise.
  - `index.html` DOM contract (stable across tasks): viewport meta `width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no`; import map `{"imports":{"three":"./vendor/three.module.js"}}`; `<canvas id="scene-canvas">` with `touch-action:none`, sized `100dvw × 100dvh`; `#overlay` containing `#title` ("Schwarzschild") and `#hint`; `#fps` (hidden); `#file-warning` (hidden); `<pre id="selftest-result" hidden>`. Mobile CSS: overlay font sizes via `clamp()`, `padding: env(safe-area-inset-*)`, `overscroll-behavior: none`, `position: fixed` body, no scrollbars.
  - `js/main.js` (task-1 version): `boot()` → if `location.protocol === 'file:'`, unhide `#file-warning` ("Run `node tools/serve.mjs`, then open http://localhost:8123") and stop; else create `THREE.WebGLRenderer({ canvas, antialias: false })`, a scene with clear color `#202028` and one `MeshBasicMaterial` `#ff8040` cube covering ~15% of the viewport (placeholder proving the 3D pipeline), resize handler from `canvas.clientWidth/Height`, RAF loop. After the first frame set `#selftest-result`.textContent = ``THREE:PASS rev=${THREE.REVISION}``.
  - `.gitignore`: `tools/shots/*`, `!tools/shots/hero.png`, `node_modules/`, `*.log`.
  - `README.md` stub: one paragraph + run instructions (`node tools/serve.mjs` → http://localhost:8123).

**Steps:**
- [ ] **Step 1:** `git init`; write `.gitignore` as above.
- [ ] **Step 2:** `Invoke-WebRequest -Uri "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js" -OutFile vendor/three.module.js`; verify `(Get-Item vendor/three.module.js).Length -gt 1000000`.
- [ ] **Step 3:** Write `tools/serve.mjs` per the interface above.
- [ ] **Step 4:** Write `index.html` per the DOM contract, including the mobile CSS.
- [ ] **Step 5:** Write task-1 `js/main.js` per the interface.
- [ ] **Step 6:** Write `README.md` stub.
- [ ] **Step 7: Verify headless boot.** Start server in background, then:
  `& 'C:\Program Files\Google\Chrome\Application\chrome.exe' --headless --disable-gpu --enable-unsafe-swiftshader --no-sandbox --virtual-time-budget=4000 --dump-dom http://127.0.0.1:8123/index.html 2>$null | Select-String 'THREE:PASS'`
  Expected: a match. Stop the server.
- [ ] **Step 8: Commit** — `git add -A; git commit -m "task 1: scaffold, vendored three.js, static server, mobile viewport"`.

---

### Task 2: Geodesic physics reference + unit tests (TDD)

**Files:**
- Create: `tests/geodesic.test.mjs`, `js/geodesic.js`

**Interfaces:**
- Consumes: nothing (pure JS; mirrors the math task 4 puts in GLSL).
- Produces `js/geodesic.js` (ESM, zero deps):
  - `export const M = 1; export const HORIZON = 2 * M; export const B_CRIT = 3 * Math.sqrt(3) * M;`
  - `export function accel(p, L2)` → `[ax, ay, az] = −3·M·L2·p / r⁵` with `r = max(|p|, 0.75)` (singularity guard).
  - `export function integratePhoton({ p0, v0, maxSteps = 40000, h0 = 0.02 })` → `{ fate, asymptotic, minR, steps, lErr, planeErr }` where:
    - `fate`: `'captured'` (r < HORIZON) | `'escaped'` (r > 45·M && dot(p, v) > 0) | `'stepped'` (maxSteps hit).
    - `asymptotic`: `normalize(v)` at escape, else `null`.
    - `minR`: minimum radius reached; `steps`: iterations used.
    - `lErr`: max over trajectory of `|‖p×v‖ − ‖p0×v0‖| / ‖p0×v0‖`.
    - `planeErr`: max over trajectory of `|p·n̂| / |p0|` with `n̂ = normalize(cross(p0, v0))`.
    - Integration: velocity-Verlet with the pinned adaptive rule `h(r) = clamp(h0·(min(r,45)/3)^1.5, 0.002, 0.9)`.

**Steps:**
- [ ] **Step 1: Write the failing test** `tests/geodesic.test.mjs` (`node:test` + `node:assert/strict`):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { accel, integratePhoton, M, B_CRIT } from '../js/geodesic.js';

const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const angleBetween = (a, b) => Math.acos(Math.min(1, Math.max(-1, a[0]*b[0] + a[1]*b[1] + a[2]*b[2])));

test('accel matches -3*M*L^2*p/r^5', () => {
  const [ax, ay, az] = accel([3, 0, 0], 9); // -> (-1/3, 0, 0)
  assert.ok(Math.abs(ax + 1 / 3) < 1e-12);
  assert.equal(ay, 0);
  assert.equal(az, 0);
});

test('weak-field deflection matches 4M/b + (15pi/4)(M/b)^2 within 2%', () => {
  const b = 200;
  const v0 = unit([1, 0, 0]);
  const r = integratePhoton({ p0: [-400, b, 0], v0 });
  assert.equal(r.fate, 'escaped');
  const delta = angleBetween(r.asymptotic, v0);
  const expected = 4 * M / b + (15 * Math.PI / 4) * (M / b) ** 2;
  assert.ok(Math.abs(delta - expected) / expected < 0.02, `delta=${delta} expected=${expected}`);
});

test('capture cross-section at b_c = 3*sqrt(3)*M', () => {
  const shoot = (b) => integratePhoton({ p0: [-60, b, 0], v0: unit([1, 0, 0]), maxSteps: 40000 });
  assert.equal(shoot(B_CRIT * 0.99).fate, 'captured');
  assert.equal(shoot(B_CRIT * 1.01).fate, 'escaped');
});

test('integrator conserves angular momentum (<1%) and planarity (<0.5%)', () => {
  const r = integratePhoton({ p0: [-60, 40, 0], v0: unit([1, 0.02, 0]) });
  assert.equal(r.fate, 'escaped');
  assert.ok(r.lErr < 0.01, `lErr=${r.lErr}`);
  assert.ok(r.planeErr < 0.005, `planeErr=${r.planeErr}`);
});
```

- [ ] **Step 2: Run test to verify it fails** — `node --test tests/` → FAIL (module not found).
- [ ] **Step 3:** Implement `js/geodesic.js` per the interface. One note for the implementer: near-critical escaping photons wind around the photon sphere many times; `maxSteps: 40000` with the pinned step rule is sized for that — do not lower it.
- [ ] **Step 4: Run test to verify it passes** — `node --test tests/` → all PASS. If capture-boundary or conservation assertions fail, tune the step rule's constants *within the pinned shape* (`h0`, clamp bounds) — never relax the asserted tolerances.
- [ ] **Step 5: Commit** — `git add tests js/geodesic.js; git commit -m "task 2: JS geodesic reference + physics tests (deflection, capture, conservation)"`.

---

### Task 3: Visual QA harness (headless shots, PNG stats, self-test hook)

**Files:**
- Create: `tools/shot.mjs`, `tools/pngstats.mjs`
- Modify: `js/main.js` (URL params + self-test mode; placeholder scene stays)

**Interfaces:**
- Consumes: `startServer` from `tools/serve.mjs`; task-1 DOM ids.
- Produces:
  - `tools/pngstats.mjs`:
    - `export function decodePNG(buffer) -> { width, height, channels, data }` — 8-bit PNG, color types 2 (RGB) and 6 (RGBA), non-interlaced only; throws on anything else; reverses per-scanline filters (None/Sub/Up/Average/Paeth).
    - `export function imageStats(img)` → `{ width, height, meanLum, maxLum, centerMeanLum, quadrants: { tl, tr, bl, br }, radialProfile: number[16] }` — luminance = Rec.709 (0.2126R + 0.7152G + 0.0722B) normalized 0..1; `centerMeanLum` = mean inside 10% of `min(w,h)/2` from center; `radialProfile[i]` = mean luminance of the i-th of 16 equal-width annuli (outermost reaches the corner radius).
  - `tools/shot.mjs` CLI: `node tools/shot.mjs [--mode=shot|selftest] [--query=<params, no ?>] [--out=<png>] [--size=WxH] [--budget=<virtual ms>] [--killafter=<real ms>] [--chrome=<path>]`. Defaults: `mode=shot`, `size=640x360`, `budget=8000`, `killafter=180000`, chrome = `C:\Program Files\Google\Chrome\Application\chrome.exe` (fallback: the Edge path). Flow: `startServer({ port: 0 })` → spawn Chrome `--headless --disable-gpu --enable-unsafe-swiftshader --no-sandbox --window-size=WxH --virtual-time-budget=BUDGET` + `--screenshot=OUT` (shot) or `--dump-dom` (selftest), URL `http://127.0.0.1:PORT/index.html?QUERY`; kill Chrome after `killafter` if it hasn't exited; close server. Shot mode: print `imageStats` as JSON, exit 0. Selftest mode: extract `/SELFTEST:(PASS|FAIL)[^\n]*/` from DOM output, print it, exit 0 on PASS else 1. Creates `tools/shots/` if missing.
  - `js/main.js` additions (contract for tasks 4–6):
    - URL params: `cam=θ,φ,d` (defaults 0.6, 1.42, 18), `ui=0` hides `#overlay`+`#fps`, `freeze=1` (time does not advance), `quality=low` (render scale 0.75, `uMaxSteps` 150 — uniform exists from task 4; until then, no-op), `selftest=1`.
    - `selftest=1` behavior: render **exactly one frame** at the current size (no RAF continuation), then `runSelfTest()` synchronously in the same task (before buffer swap): read the full canvas via `renderer.getContext().readPixels`, compute luminance stats in JS, evaluate checks, write `SELFTEST:PASS <checks>` or `SELFTEST:FAIL <reason>` into `#selftest-result` **and** `document.title`.
    - Baseline checks (task 3): (a) shader compile — `renderer.debug.onShaderError` overridden at renderer creation to report `SELFTEST:FAIL glsl`; (b) `renderer.info.render.triangles >= 1`; (c) `meanLum ∈ (0.004, 0.95)` && `maxLum > 0.4`.
    - The task-1 placeholder (dark clear color + bright cube) must satisfy (c).

**Steps:**
- [ ] **Step 1:** Implement `tools/pngstats.mjs` per the interface.
- [ ] **Step 2:** Implement `tools/shot.mjs` per the interface.
- [ ] **Step 3:** Extend `js/main.js`: param parsing, one-frame selftest mode, `onShaderError` override, baseline checks (a)–(c).
- [ ] **Step 4: Verify the harness** —
  `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0" --budget=4000`
  Expected: prints `SELFTEST:PASS`, exit 0. Then
  `node tools/shot.mjs --out=tools/shots/task3-placeholder.png`
  Expected: stats JSON with `meanLum` in (0.05, 0.5) and a sane `width`/`height` (proves the PNG decoder against Chrome's real output).
- [ ] **Step 5: Commit** — `git add tools js/main.js; git commit -m "task 3: headless visual QA harness (shot.mjs, pngstats, self-test hook)"`.

---

### Task 4: Lensing shader — geodesics, starfield, shadow

**Files:**
- Create: `js/blackhole.js`
- Modify: `js/main.js` (replace placeholder with the black hole mesh; keep self-test)

**Interfaces:**
- Consumes: THREE; the task-3 self-test hook; task-2 physics (mirrored in GLSL).
- Produces `js/blackhole.js`:
  - `export function createBlackHole(THREE) -> { mesh, uniforms }` — `mesh` is a fullscreen triangle (`BufferGeometry`, positions `[-1,-1,0], [3,-1,0], [-1,3,0]`, unindexed) with `ShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false })`.
  - `uniforms`: `uCamPos: Vector3`, `uCamBasis: Matrix3` (rotation part of `camera.matrixWorld`; columns = camera right/up/back axes), `uTime: number`, `uResolution: Vector2`, `uFovScale: number` (= `tan(fov/2)`), `uMaxSteps: int` (default 400).
  - main.js per frame: copy camera world position → `uCamPos`; `new Matrix3().setFromMatrix4(camera.matrixWorld)` → `uCamBasis`; `uTime += dt` unless frozen; `renderer.setPixelRatio(min(devicePixelRatio, 2) * renderScale)`; update `uResolution`/`uFovScale` on resize.
  - GLSL fragment shader (all inside `js/blackhole.js` as template strings), structure:
    - Ray: `vec2 p = (2.0*gl_FragCoord.xy - uResolution) / uResolution.y; vec3 dir = normalize(uCamBasis * vec3(p * uFovScale, -1.0));` start `pos = uCamPos`, `vel = dir`, `L2 = dot(cross(pos, vel), cross(pos, vel))`.
    - `vec3 gravAccel(vec3 p, float L2)`: `float r = max(length(p), 0.75); return -3.0 * L2 * p / (r*r*r*r*r);` — mirrors `js/geodesic.js` exactly.
    - Velocity-Verlet loop: `for (int i = 0; i < 1024; i++) { if (i >= uMaxSteps) break; ... }` with `h = clamp(0.02 * pow(min(r, 45.0)/3.0, 1.5), 0.002, 0.9)`; capture check `r < 2.0 → color = black, break`; escape check `r > 45.0 && dot(pos, vel) > 0.0 → color = starfield(normalize(vel)), break`; step limit → best-effort `starfield(normalize(vel))`.
    - `vec3 starfield(vec3 dir)`: 3 star layers at cell scales 60/130/280 — per-cell hash decides presence (~18% of cells), sub-cell offset, power-law brightness (many faint, a few bright), temperature tint (blue-white ↔ orange); point intensity via smooth falloff in cell units (tune sizes so stars survive at 640×360). Faint nebula: 4-octave 3D value-noise fbm over `dir*2.5`, modulated by a galactic band `exp(-(dot(dir, bandNormal)*5.0)^2)` with `bandNormal = normalize(vec3(0.3, 0.85, -0.4))`; total nebula contribution to mean luminance < 0.02.
    - `vec3 blackbody(float T)`: any reasonable analytic Planck-locus → linear-RGB approximation valid ~1000–40000 K, normalized (task 5 reuses it for the disk).
    - Tonemap: ACES filmic (Narkowicz fit) + gamma 1/2.2.
  - Self-test additions in `main.js` (keep baseline checks a–c): **(d) shadow radius vs theory** — read the full frame into a luminance array once; for 64 angles `α = 2πk/64`, march outward from image center in 1-px steps and find the first radius with luminance > 0.20; take the **median** `r_meas`. Expected: `θ = asin(B_CRIT·sqrt(1 − 2/d)/d)`, `r_exp = tan(θ)/uFovScale · (H/2)` with `d = |uCamPos|`. Assert `|r_meas − r_exp|/r_exp < 0.25` and `r_meas < 0.8·(H/2)`. Fallback if the median proves flaky with sparse stars: assert ≥ 50% of the 64 rays measure within `[0.75·r_exp, 1.33·r_exp]` — note which one was used in the PASS output.

**Steps:**
- [ ] **Step 1:** Write `js/blackhole.js` (geometry + material + GLSL: ray setup, geodesic loop, starfield, blackbody, tonemap). No disk yet — captured photons render black.
- [ ] **Step 2:** Wire into `js/main.js` (uniform updates per frame; remove the placeholder cube).
- [ ] **Step 3: Verify self-test** — `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low" --budget=8000 --killafter=300000` → `SELFTEST:PASS` including the shadow-radius check. Iterate on star brightness/size and step-rule constants until it passes robustly (run it twice to check for flakiness).
- [ ] **Step 4: Verify the image numerically** — `node tools/shot.mjs --query="ui=0&freeze=1" --out=tools/shots/task4-lensing.png` → stats must show `centerMeanLum < 0.1`, `maxLum > 0.4`, and `radialProfile` inner bins clearly darker than outer bins (the shadow).
- [ ] **Step 5: Commit** — `git add js/blackhole.js js/main.js; git commit -m "task 4: geodesic lensing shader - starfield, shadow, Einstein ring"`.

---

### Task 5: Accretion disk + Doppler beaming

**Files:**
- Modify: `js/blackhole.js` (GLSL disk model), `js/main.js` (self-test: Doppler asymmetry check)

**Interfaces:**
- Consumes: task-4 shader skeleton (`gravAccel`, loop, `blackbody`, tonemap).
- Produces (GLSL additions, same file):
  - Disk constants `R_IN = 3.2`, `R_OUT = 20.0`; disk lies in the `y = 0` plane.
  - Crossing detection inside the integration loop: keep `pPrev`, `vPrev`; when `pPrev.y * p.y < 0.0`, interpolate `s = pPrev.y / (pPrev.y - p.y)`, `pc = mix(pPrev, p, s)`, `vc = mix(vPrev, v, s)`, `rc = length(pc.xz)`; if `R_IN <= rc <= R_OUT`: `color += transmittance * diskEmission(pc, vc, rc); transmittance *= 0.18;` — at most **2** crossings, then break (near-opaque disk).
  - `vec3 diskEmission(vec3 pc, vec3 vdir, float rc)`:
    - Temperature: `g(r) = pow(r, -0.75) * pow(1.0 - sqrt(R_IN/r), 0.25)` (Shakura–Sunyaev shape); `T = T_PEAK * g(rc)/g(R_PEAK)` with `R_PEAK = 1.35*R_IN`, `T_PEAK ≈ 9000 K` (tune 6000–15000 for looks; the self-test pins asymmetry, not absolute color).
    - Turbulence: `phi = atan(pc.z, pc.x)`; `omega = pow(rc, -1.5)` (Keplerian); sample 4-octave fbm at `vec3(log(rc)*4.0, (phi - uTime*omega*6.0)*2.5, uTime*0.02)`; contrast `n = pow(n, 1.6)`; brightness `bm = 0.55 + 0.9*n` (tune).
    - Edge fade: `fade = smoothstep(R_IN, R_IN*1.15, rc) * smoothstep(R_OUT, R_OUT*0.8, rc)`.
    - Base emission: `em = bm * fade * pow(T/T_PEAK, 4.0) * DISK_GAIN` (`DISK_GAIN ≈ 2.0`, tune).
    - Doppler: `betaV = sqrt(1.0/rc) * normalize(cross(vec3(0,1,0), pc))` (pinned prograde convention); `gam = 1.0/sqrt(1.0 - dot(betaV, betaV))`; `nhat = normalize(-vdir)` (emitter→observer); `dop = 1.0/(gam * (1.0 - dot(betaV, nhat)))`.
    - Gravitational shift: `grav = sqrt((1.0 - 2.0/rc) / (1.0 - 2.0/max(length(uCamPos), 2.01)))`.
    - Total: `gf = dop * grav`; return `blackbody(T * gf) * em * pow(clamp(gf, 0.15, 6.0), 4.0)` (D⁴ beaming, clamped; tune `DISK_GAIN` so the bright side stays inside the tonemap without washing out).
  - Self-test addition in `main.js`: **(e) Doppler asymmetry** — from the frame luminance array, mean luminance of left half vs right half (excluding nothing — keep it simple): assert `max(left, right) >= 1.25 * min(left, right)`; with the pinned convention the **left** side must be the brighter one. Keep checks (a)–(d).

**Steps:**
- [ ] **Step 1:** Add crossing detection + `diskEmission` + beaming to the GLSL in `js/blackhole.js`.
- [ ] **Step 2:** Add self-test check (e) in `js/main.js`.
- [ ] **Step 3: Verify self-test** — `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low" --budget=8000 --killafter=300000` → PASS including (d) and (e). Run twice for flakiness.
- [ ] **Step 4: Verify numerically** — `node tools/shot.mjs --query="ui=0&freeze=1" --out=tools/shots/task5-disk.png` → `quadrants` show the left/right ratio ≥ 1.25; `meanLum` still ≤ 0.95 (no blowout). Tune `DISK_GAIN`/`T_PEAK`/turbulence until the numbers land and the radial profile shows the disk band.
- [ ] **Step 5: Commit** — `git add js/blackhole.js js/main.js; git commit -m "task 5: accretion disk with Shakura-Sunyaev profile and Doppler beaming"`.

---

### Task 6: Camera controls, touch support, performance, UI

**Files:**
- Create: `js/controls.js`
- Modify: `js/main.js`, `index.html` (hint text), `js/blackhole.js` (mobile `uMaxSteps` default via main.js only — no GLSL change expected)

**Interfaces:**
- Consumes: camera object from main.js; `uniforms.uMaxSteps`; DOM ids `#overlay`, `#hint`, `#fps`.
- Produces `js/controls.js`:
  - `export function createOrbitControls(THREE, camera, domElement, opts) -> { update(dt), state: { theta, phi, dist } }` where `opts = { minDist: 6, maxDist: 60, minPhi: 0.05, maxPhi: Math.PI - 0.05, autoOrbitSpeed: 0.03, idleResumeSec: 4 }`.
  - Behavior: pointer events only (unifies mouse/touch/pen). One active pointer + drag → `theta -= dx * k`, `phi -= dy * k` (k ≈ 0.005, clamped); two pointers → pinch: `dist *= prevSpread/currentSpread` clamped to `[minDist, maxDist]`; wheel → `dist *= exp(deltaY * 0.001)` clamped. Velocity damping: released drag keeps momentum decaying ~0.92/frame. Auto-orbit: after `idleResumeSec` without input, `theta += autoOrbitSpeed * dt`; any input stops it immediately. `domElement` has `touch-action: none` (task 1 CSS) so the browser never steals gestures. `update(dt)` applies damping + auto-orbit and writes `camera.position` from spherical `(dist, theta, phi)` around the origin, then `camera.lookAt(0, 0, 0)`.
  - main.js integration: create controls after camera; `controls.update(dt)` each frame before uniform sync; `dt` clamped to ≤ 0.05 (tab-visibility jumps). main.js also pauses the RAF loop on `document.hidden` and resumes on visibility with a fresh clock (no time jump on return).
  - Mobile defaults in main.js: `const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 700;` → `renderScale = isMobile ? 0.6 : 1.0`, `uMaxSteps = isMobile ? 250 : 400`, pixelRatio cap `isMobile ? 1.5 : 2`. `?quality=low` still overrides (scale 0.75, steps 150).
  - Dynamic resolution in main.js: EMA of frame dt (α = 0.1); if EMA > 22 ms for 60 consecutive frames → `renderScale *= 0.85` (floor 0.4); if EMA < 12 ms for 120 frames → `renderScale = min(renderScale * 1.1, target)`; apply via `renderer.setSize(w * renderScale, h * renderScale, false)` (CSS size untouched).
  - UI: `#fps` shows `NN fps · scale 0.XX`, updated 4×/s, **visible by default**, toggled with the `F` key; `#hint` text becomes `drag to orbit · scroll or pinch to zoom · F for fps`; `?ui=0` hides both (task 3 contract).

**Steps:**
- [ ] **Step 1:** Write `js/controls.js` per the interface (pointer/pinch/wheel/damping/auto-orbit).
- [ ] **Step 2:** Wire controls + mobile defaults + dynamic resolution + FPS counter into `js/main.js`; update `#hint` in `index.html`.
- [ ] **Step 3: Verify camera clamps + degenerates** — self-test at extremes (all must print `SELFTEST:PASS`):
  - `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low&cam=0.6,0.06,6.2"` (near-horizon, low angle)
  - `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low&cam=0.6,3.08,59"` (far, near-pole)
  - `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&cam=2.1,1.42,18"` (default quality, rotated)
- [ ] **Step 4: Verify mobile size** — `node tools/shot.mjs --mode=selftest --size=390x844 --query="selftest=1&ui=0&freeze=1&quality=low"` → PASS; and `node tools/shot.mjs --size=390x844 --query="freeze=1" --out=tools/shots/task6-mobile.png` → sane stats. (Touch gestures and overlay layout at 320 px are manual-check items for task 7.)
- [ ] **Step 5: Commit** — `git add js tools index.html; git commit -m "task 6: orbit/touch controls, mobile defaults, dynamic resolution, fps counter"`.

---

### Task 7: README, hero screenshot, final verification

**Files:**
- Modify: `README.md` (full content)
- Create: `tools/shots/hero.png` (committed; the only non-ignored shot)

**Interfaces:**
- Consumes: everything from tasks 1–6.
- Produces: final repo state; `README.md` sections: what-it-is (one paragraph + hero image), **Run** (`node tools/serve.mjs` → http://localhost:8123; works on mobile on the same network), **Controls** (drag/orbit, scroll/pinch zoom, F fps), **The physics** (geodesic equation `a = −3ML²x/r⁵` and why it's exact for null geodesics; shadow radius `3√3 M`; Doppler beaming `D = 1/(γ(1−β·n̂))` with `I ∝ D⁴`; Shakura–Sunyaev temperature; M = 1 units), **Files** (the structure block from the plan), **Verification** (the exact commands below and what each proves), **Credits** (three.js; physics references: Schwarzschild geodesics, EHT-style raytracing literature).

**Steps:**
- [ ] **Step 1: Full automated verification run** — all must pass:
  1. `node --test tests/` (task-2 physics)
  2. `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low"` (desktop, all checks a–e)
  3. `node tools/shot.mjs --mode=selftest --size=390x844 --query="selftest=1&ui=0&freeze=1&quality=low"` (mobile size)
  4. Extreme-camera self-tests from task 6 step 3 (re-run once at the end)
- [ ] **Step 2: Hero shot** — `node tools/shot.mjs --size=1280x720 --query="ui=0&freeze=1&cam=0.6,1.42,18" --out=tools/shots/hero.png --killafter=600000` (SwiftShader is slow at full size; one frame is enough). Sanity: stats JSON shows shadow-dark center + bright disk, `meanLum` in (0.02, 0.9).
- [ ] **Step 3:** Write the full `README.md` per the interface, embedding `tools/shots/hero.png`.
- [ ] **Step 4: Manual checklist for the human partner** (report, don't auto-check): open http://localhost:8123 (and the LAN URL on a phone) — drag/pinch feel right; photon ring visible when zoomed in; one disk side clearly brighter; fps counter acceptable; no console errors; at 320 px width the overlay doesn't overflow.
- [ ] **Step 5: Commit** — `git add -A; git commit -m "task 7: README, hero shot, final verification"`.
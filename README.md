# Schwarzschild — a real-time black hole

![A Schwarzschild black hole: lensed starfield wrapping a black shadow, with a Doppler-beamed accretion disk — the approaching side (left) blue-white and bright, the receding side deep orange, and the disk's far side lensed into an arch above the shadow.](tools/shots/hero.png)

An interactive black hole simulation for the browser: every pixel is a light
ray, integrated through Schwarzschild spacetime one adaptive step at a time.
The starfield is genuinely lensed around a physically correct shadow, and a
turbulent accretion disk glows with relativistic Doppler beaming — one side
blue-white and bright, the other deep orange and dim. Built with three.js and
a single custom GLSL ES 3.00 shader; zero build step, zero npm dependencies
(three.js is vendored), works offline, runs on a phone.

## Run

Requires Node ≥ 22 (for the dev server and tests; the page itself needs only
a WebGL2 browser). ES modules cannot load from `file://`, so serve the folder
instead of double-clicking `index.html`:

```
node tools/serve.mjs
```

Then open <http://localhost:8123> (or pick a port: `node tools/serve.mjs 3000`).

**On a phone:** with the server running, open `http://<your-computer's-LAN-IP>:8123`
(find it with `ipconfig` on Windows / `ipconfig getifaddr en0` on macOS). No
other setup — touch orbit and pinch zoom work out of the box, and the page
automatically drops to a weaker GPU budget (fewer raymarch steps, 0.6× render
scale) on coarse-pointer devices.

## Controls

| Input | Action |
| --- | --- |
| drag (mouse or touch) | orbit — with momentum when released |
| scroll wheel / pinch | zoom (clamped to 6–60 M) |
| `F` | toggle the fps / render-scale counter |
| idle for 4 s | slow auto-orbit resumes; any input stops it |

URL parameters: `?cam=θ,φ,d` seeds the camera (e.g. `?cam=0.6,1.42,18`),
`?quality=low` forces the weak-GPU profile, `?freeze=1` pauses animation
(deterministic frames), `?ui=0` hides the overlay, `?selftest=1` runs the
in-page pixel assertions and prints `SELFTEST:PASS/FAIL`.

## The physics

Everything is in geometrized units — `G = c = 1` and black hole mass `M = 1` —
so the event horizon sits at `r = 2`, the photon sphere at `r = 3`, and all
distances are in Schwarzschild radii.

**Light rays.** Each pixel's photon is integrated in Cartesian form. For null
geodesics in Schwarzschild spacetime this rewriting is *exact*: with
`L = |x × ẋ|` the conserved angular momentum,

```
d²x/dλ² = −3 M L² x / r⁵        (r = |x|)
```

— the orbit equation `u″ + u = 3Mu²` in disguise. The extra `1/r²` over
Newtonian gravity is what bends light twice as much as a fast massive
particle and creates the photon sphere. Integration is velocity-Verlet with
an adaptive step; rays crossing `r = 3` while ingoing are captured (the
shadow), rays reaching `r = 45` escape to the starfield, and a per-pixel step
budget (400 desktop / 250 mobile) keeps it real-time.

**Shadow.** Capture happens below the critical impact parameter
`b_crit = 3√3 M ≈ 5.196 M`, set by the unstable photon sphere. The in-page
self-test measures the shadow's on-screen edge against the exact finite-distance
angle `θ = asin(b_crit · √(1 − 2/d) / d)` and asserts it matches.

**Accretion disk.** A Shakura–Sunyaev-style disk (equatorial plane,
`r = 3.2 M … 20 M`) with temperature `T(r) ∝ r^(−3/4) · (1 − √(r_in/r))^(1/4)`,
normalized to ~7500 K at its peak, radiating as a blackbody (Planck spectrum →
RGB). Turbulent filaments co-rotate at the Keplerian angular rate `ω = r^(−3/2)`.
Each element's light is frequency-shifted by both effects before it reaches you:

```
D     = 1 / (γ (1 − β·n̂))                      (Doppler, β = √(M/r) orbital speed)
g_grav = √( (1 − 2/r_emit) / (1 − 2/r_cam) )   (gravitational redshift)
I_obs ∝ (D · g_grav)⁴ · B_ν(T · D · g_grav)
```

so the side rotating toward you is boosted blue-white and the receding side
dims to deep orange — the same effect the Event Horizon Telescope's images of
M87\* show. Because the very rays that light the disk are the ones being
lensed, you also see the disk's far side arcing above and below the shadow.

## Files

```
index.html              page shell, overlay, import map, mobile CSS
js/main.js              boot, render loop, URL params, self-test, perf scaling
js/controls.js          pointer/touch/wheel orbit + pinch zoom + auto-orbit
js/blackhole.js         fullscreen-triangle ShaderMaterial + all GLSL
js/geodesic.js          JS reference integrator (Node-testable mirror of GLSL math)
vendor/three.module.js  three.js 0.187.0 ESM (imports three.core.js below)
vendor/three.core.js    three.js 0.187.0 core (required runtime file)
tools/serve.mjs         zero-dependency static server
tools/shot.mjs          headless render harness (screenshot or self-test)
tools/pngstats.mjs      minimal PNG decoder + image stats
tests/geodesic.test.mjs physics unit tests (node:test)
README.md               what it is, how to run, physics notes
```

`js/geodesic.js` mirrors the shader's math in plain JS so the physics is
testable in Node without a browser; `tools/shot.mjs` drives headless Chrome
(SwiftShader WebGL2) to render the real page and assert on its pixels.

## Verification

All commands run from the repo root; every one must pass.

```
node --test "tests/*.test.mjs"
```
Physics core in plain Node: weak-field deflection within 2% of
`4M/b + (15π/4)(M/b)²` at `b = 200 M`; capture/escape boundary pinned at
`b_crit × 0.99 / × 1.01`;
angular momentum conserved to < 1%; orbit stays planar to < 0.5%.

```
node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low"
node tools/shot.mjs --mode=selftest --size=390x844 --query="selftest=1&ui=0&freeze=1&quality=low"
```
The real page in a real browser, desktop and phone-portrait: shader compiles,
frame renders, shadow center is dark, radial luminance profile matches a disk,
the shadow edge lands within 25% of the Schwarzschild prediction, and the
Doppler-bright side is ≥ 1.25× the dim side.

```
node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low&cam=0.6,0.06,6.2"
node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&quality=low&cam=0.6,3.08,59"
node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1&cam=2.1,1.42,18"
```
Extreme cameras: near-horizon pole (shadow fills the frame), far edge-on
(shadow radius measured to < 5% — this pins the local→coordinate ray
initialization), and a rotated azimuth (Doppler asymmetry is azimuth-
invariant). With `freeze=1`, repeated runs are byte-identical.

## Credits

- [three.js](https://three.dev) (r187, vendored) — renderer only; all imagery
  comes from one fragment shader.
- Schwarzschild geometry and null geodesics: Misner, Thorne & Wheeler,
  *Gravitation* (1973); any standard GR text's orbit-equation treatment.
- Disk temperature profile: Shakura & Sunyaev, *A&A* 24, 337 (1973).
- Relativistic ray-traced black hole imagery: the Event Horizon Telescope
  collaboration's M87\* image papers (ApJL 875, L1–L5, 2019) and the
  raytracing literature behind them.
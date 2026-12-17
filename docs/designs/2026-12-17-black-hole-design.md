# Real-Time Black Hole — Design (2026-12-17)

## Intent

A showcase page: a realistic, interactive simulation of a black hole, rendered
in the browser with three.js. The goal is "wow" — the iconic lensed look
(Einstein ring, photon ring, Doppler-beamed accretion disk) achieved by
actually simulating physics, not faking it with textures.

## Goals

- Photoreal-ish accretion disk + gravitational lensing of a starfield.
- Real physics where it's cheap: null geodesics in Schwarzschild spacetime,
  Keplerian disk rotation, Doppler beaming, Shakura–Sunyaev temperature
  profile, blackbody coloring.
- Smooth on a typical laptop GPU; degrades gracefully on weak ones.
- Mobile friendly: one-finger orbit + pinch zoom on touch devices, layout
  that works from 320 px wide, reduced default quality and dynamic
  resolution for weaker mobile GPUs.
- Zero build step, works offline, served by a tiny zero-dependency static
  server (`node tools/serve.mjs`); ES modules cannot load from `file://`, so
  the page detects that case and shows instructions instead of a blank canvas.

## Non-goals

- Kerr (spinning) black hole, relativistic beaming of jets, gravitational
  waves, interactive "fly into the hole" camera paths beyond a safe radius.
- No backend, no accounts, no analytics.

## Constraints

- three.js vendored locally (no CDN at runtime), no bundler.
- Single fullscreen shader does the heavy lifting; three.js is the renderer.
- M = 1 (geometric units) inside the simulation; all displayed quantities are
  in units of M.

## Approach

Chosen: **geodesic raymarching** — for every pixel, integrate the photon's
spatial path through the Schwarzschild metric and terminate on one of three
fates: captured (black), hits the disk (emit), escapes (sample starfield).

The integration uses the exact Cartesian form of the null geodesic equation
derived from the orbit equation u'' + u = 3Mu²:

    a = -3 M L² x / r⁵        (L = |x × v| conserved angular momentum)

which reproduces the correct 4M/b light deflection and the photon-sphere
capture cross-section (shadow radius b_c = 3√3 M ≈ 5.196 M).

Rejected alternatives:
- Screen-space lensing distortion of a rendered scene — cheap but wrong
  physics, no photon ring, no higher-order images.
- Precomputed raytraced stills — not a simulation, not interactive.

## Key design decisions (builder's calls)

1. **Integrator**: velocity-Verlet (symplectic, stable over thousands of
   steps) with adaptive step size — small near the hole, large far away, so
   most pixels finish in a few dozen steps while the few near the shadow get
   the resolution they need. Escape radius ~40 M with straight-line
   extrapolation of the asymptotic direction to bound step count.
2. **Disk**: thin, equatorial, opaque-ish at first crossing (emissive, with a
   touch of transmittance for softness), spanning r ≈ 3 M … 20 M (inner edge
   inside ISCO for looks; physical ISCO is 6 M). Temperature from the
   Shakura–Sunyaev profile T ∝ r^(-3/4)(1 − √(r_in/r))^(1/4), mapped to RGB
   via a blackbody approximation. Turbulent filament structure from fbm noise
   advected with Keplerian shear (inner filaments orbit faster).
3. **Doppler**: disk material on Keplerian circular orbits; photon direction
   taken from the integrator state at the crossing point; relativistic Doppler
   factor D, beaming intensity ∝ D⁴ (clamped), plus gravitational redshift
   factor √(1 − 2M/r_emit). One side of the disk blazes — the signature look.
4. **Starfield**: procedural (hash-based star layers + faint fbm nebula band),
   sampled with the photon's asymptotic direction. No external textures —
   keeps the repo self-contained and offline-friendly.
5. **Camera**: custom orbit controls (drag to orbit, wheel/pinch to zoom,
   damped), slow cinematic auto-orbit when idle; input takes over instantly.
   Camera clamped to r > 6 M so we never render "inside" the hole.
6. **Performance**: cap devicePixelRatio at 2; dynamic resolution scaling if
   frame time stays above ~22 ms; pause when the tab is hidden.
7. **UI**: fullscreen canvas, minimal overlay (title, one-line hint, FPS
   counter in a corner, toggleable). No panels, no sliders — it's a showcase,
   not an app.
8. **Mobile**: viewport meta with `viewport-fit=cover` and
   `user-scalable=no` (the canvas *is* the app, double-tap zoom would fight
   the controls); `touch-action: none` on the canvas; pointer-event controls
   (one finger orbits, two-finger pinch zooms, wheel also zooms); overlay
   text sized with `clamp()` and safe-area insets; coarse-pointer or
   narrow-screen defaults: render scale 0.6, 250 max steps, devicePixelRatio
   capped at 1.5.

## Page structure

    index.html              page shell + overlay + import map
    js/main.js              three.js setup, render loop, URL params, self-test
    js/blackhole.js         fullscreen-quad material, GLSL source, uniforms
    js/geodesic.js          JS reference integrator (Node-testable mirror of the GLSL math)
    vendor/three.module.js  vendored three.js 0.187.0 (ESM)
    tools/serve.mjs         zero-dependency static server
    tools/shot.mjs          headless render harness (screenshot or self-test)
    tools/pngstats.mjs      minimal PNG decoder + image stats
    tests/geodesic.test.mjs physics unit tests (node:test)
    README.md               what it is, how to run, physics notes

## Verification

- Physics spot-checks (Node, `node --test`): weak-field deflection matches
  the 4M/b expansion within tolerance; capture cross-section at b_c = 3√3 M;
  angular-momentum conservation and planarity of the integrator.
- Headless visual smoke test: the page runs in headless Chrome (SwiftShader
  WebGL2 — verified working on this machine), performs in-page pixel checks
  via `readPixels`, and reports PASS/FAIL plus stats through `--dump-dom`.
  Checks: shader compiles; frame renders; central shadow is dark with a
  radius matching theory; disk shows the expected left/right Doppler
  asymmetry; no blown-out or fully-black frames.
- Screenshot harness (`tools/shot.mjs` + `tools/pngstats.mjs`): renders at a
  small size and prints numeric image stats (means, quadrants, radial
  profile) so rendering can be iterated on without eyeballing.
- Manual checklist (human): orbit/zoom feel right; photon ring visible with
  zoom; fps acceptable; no console errors.
- Mobile pass: self-test + screenshot at 390×844 and a layout sanity check
  at 320 px width (overlay must not overflow or clip the canvas).
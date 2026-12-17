# Visual polish pass — design (2026-12-17)

Status: approved approach (shader tuning pass), pending human approval of this doc.
Companion open item: "strange shadow at the ring border" — user screenshot pending;
its fix is scoped separately once identified (see Ring border, below).

## Intent and why

User report after the shipped build: (1) stars look too low-res, (2) a strange shadow
at the ring border, (3) a request to improve the overall visuals. Reproduced at
desktop full-quality (headless 960×540 dpr1) and live mobile emulation (390×844 dpr3,
renderScale 0.6): the shadow edge is smooth in both, so (2) depends on the user's
viewing conditions and is held for their screenshot. (1) reproduces and has two
measurable causes, addressed below. (3) is served by the same pass.

## Goals

- Stars render as crisp ~1–2 px cores at any renderScale (0.4–1.0) and DPR (1–3),
  with no shimmer when the camera moves.
- No grain speckle from sub-pixel faint stars (the "sensor noise" look at low res).
- Sky reads slightly richer: a few genuinely bright stars, a touch more nebula depth.
- Mobile perf floor preserved: no per-pixel work beyond cheap uniform-driven kernel
  widths; step budgets and geodesic math untouched.
- Self-test bounds still pass (meanLum within 0.02–0.9, dark center, Doppler ratio).

## Non-goals

- No supersampling, no new asset files, no physics changes (geodesics, disk model,
  shadow geometry, capture/escape rules all stay pinned).
- The lensing shear streaks near the shadow stay: they are physical (strong-field
  shear), not an artifact.

## Approaches considered

- **A. Shader tuning pass (picked):** pixel-aware star kernels driven by
  `uResolution`, per-layer resolution gating, brightness rebalance, small nebula
  lift. Cheap, resolution-independent, no assets.
- **B. 2×2 in-shader supersampling:** cleanest stars and edges, but ~4× the
  per-pixel geodesic cost — breaks the mobile perf floor and the dynamic-resolution
  contract. Rejected.
- **C. Baked equirectangular star texture:** cheap and sharp at native res, but adds
  a binary asset and goes soft/aliased when zoomed; loses procedural crispness.
  Rejected.

## Design

All changes in `js/blackhole.js` GLSL unless noted.

1. **Pixel footprint uniform.** `pixAng = 2·uFovScale / uResolution.y` (rad per
   buffer pixel) computed in `main()` and passed to star layers via a uniform-free
   route: stars are called from `starfield()`, which is called from `main()`; give
   `starfield`/`starLayer` an extra `float pixAng` argument.
2. **Per-layer resolution gating.** A layer is useful only while its cell spans
   enough pixels: `cellPx = (1/scale) / pixAng`. Weight each layer by
   `smoothstep(2.5, 5.0, cellPx)` — at dpr1 960×540 the scale-280 layer (≈2 px
   cells) fades out instead of contributing random grain dots; at dpr2 every layer
   stays on. This removes the low-res speckle without a separate brightness cutoff.
3. **Pixel-aware kernels.** Per layer, with `s = cellPx`: core sigma
   `max(0.105, 1.1/s)` cells (never sub-pixel), halo sigma `min(0.236, 2.5/s)`
   cells and halo amplitude `0.28 / (1 + 0.6·max(0, bright − 1))` so bright stars
   stop blooming into wide soft blobs at low res while staying bright at high res.
   Expressed as `exp(-k·d²)` with `k = 1/(2·sigma²)`.
4. **Bright-star character.** Keep the power-law tail (`0.12 + 2·r^5`) but raise the
   top end slightly (`3.0`) so a handful of stars per sky read as anchor points;
   their temperature tint stays as-is (blue-white ↔ orange).
5. **Nebula lift.** Gain `0.03 → 0.04`; band-averaged mean rises ≈0.003→0.004,
   far inside the plan's 0.02 nebula budget and the self-test meanLum bound.
6. **Ring border (pending).** Not designed yet: held for the user screenshot.
   Leading candidates once identified: smoothing the step-budget-exhausted fallback
   (js/blackhole.js `if (!resolved)` sky sample) and softening the double-crossing
   absorption wedge near the rim. Will be added as an amendment to this doc.

## Verification

- Headless shots, full quality and `quality=low`, 960×540: star cores crisp, no
  grain, sky not washed out; compare against `tools/shots/diag-stars-*.png`
  (before) captured 2026-12-17.
- Live MCP mobile emulation 390×844×3: crisp stars at renderScale 0.6.
- Gate re-run (`task-6-controls-check.sh`): all self-tests PASS, determinism intact.
- `node --test "tests/*.test.mjs"` 4/4 (physics untouched, regression check).
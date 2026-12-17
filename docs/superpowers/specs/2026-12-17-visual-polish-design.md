# Visual polish pass — design (2026-12-17)

Status: approved and implemented (shader tuning pass; tasks 1–3 of
docs/superpowers/plans/2026-12-17-visual-polish.md, branch `visual-polish`).
Companion open item "strange shadow at the ring border": resolved — user
screenshot received 2026-12-17, cause identified (the hard 82% absorption
step at every disk-plane crossing projects the rc=R_OUT circle as a seam
band when zoomed out), fix shipped per §6 below (edge-faded opacity profile).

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
6. **Ring-border seam: disk-edge absorption fade (amendment 2026-12-17, user
   screenshot + code read).** The disk's emission fades smoothly at R_IN/R_OUT, but
   transmittance is a hard step: any ray crossing the y=0 plane with
   `R_IN ≤ rc ≤ R_OUT` loses 82% of the background sky at once
   (js/blackhole.js, crossing block: `trans *= 0.18` inside the rc range test).
   Zoomed out, the rc=R_OUT circle projects as a wide near-horizontal curve across
   the frame, so the absorption edge reads as a hard seam band below the shadow
   (reproduced headless at ?cam=0.6,1.42,60 mobile: dark band at the predicted
   position; user's screenshot shows the same band with grain inside it). Fix: make
   the per-crossing opacity proportional to a fade profile —
   `op = smoothstep(R_IN, R_IN*1.15, rc) * (1 - smoothstep(R_OUT*0.55, R_OUT, rc))`
   and `trans *= 1 - 0.82*op` — so absorption fades with the disk edge instead of
   stepping. The widened outer fade (0.8→0.55 of R_OUT) is a deliberate look
   choice: real disks fade gradually; it also softens the visibility edge.
   Physics unchanged: the disk stays near-opaque at mid radii (op≈1 → same 82%
   loss there); only the edges become gradual.
7. **Grain inside the band** is handled by item 2 (per-layer resolution gating):
   the sub-pixel star layers stop contributing random dots at low render scale.

## Verification

- Headless shots, full quality and `quality=low`, 960×540: star cores crisp, no
  grain, sky not washed out; compare against `tools/shots/diag-stars-*.png`
  (before) captured 2026-12-17.
- User's view (`?cam=0.6,1.42,60`, mobile emulation 360×720×3): the horizontal
  seam band below the shadow is gone, disk edge reads as a gradual fade; compare
  against `tools/shots/live-seam-a.png` (before).
- Live MCP mobile emulation 390×844×3: crisp stars at renderScale 0.6.
- Gate re-run (`task-6-controls-check.sh`): all self-tests PASS, determinism intact.
- `node --test "tests/*.test.mjs"` 4/4 (physics untouched, regression check).
## Addendum — density/crispness pass (post-merge user feedback, 2026-12-17)
User feedback on the shipped visual pass: background sky too dense; star images hugging the shadow too crisp against the soft lensed ring glow. Five variants rendered at the hero camera (?occ/?soft spike uniforms, since removed): occupancy 0.82/0.90/0.95 x wound-ray softening on/off. User chose the sparse+softened extreme: (1) cell occupancy 0.82 -> 0.95 (~18% -> ~5% of cells host a star); (2) each ray tracks its closest approach rMin in the geodesic loop; escaping rays with rMin < 3 (wound near the photon sphere) render softened star cores (sigma_core x4, core amplitude x0.45) so the lensed speckle melts into the ring glow; distant rays (rMin > 5) stay fully crisp. Gate re-run unchanged thresholds: GATE6:PASS (default e=2.88, far relerr=0.084 <= 0.10, rotated 0.089, mobile e=1.91, determinism byte-identical). No physics, step budgets, or gate thresholds changed.

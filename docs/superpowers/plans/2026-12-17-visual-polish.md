# Visual Polish Pass Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the user-reported horizontal seam at the disk's outer absorption edge and make stars crisp at every render scale, per the approved design.

**Architecture:** All product changes are confined to the GLSL fragment shader in `js/blackhole.js` — no new modules, no assets, no JS logic changes. Verification uses the existing headless harness (`tools/shot.mjs`, `tools/pngstats.mjs`), the in-page self-test, the task-6 gate script, and before/after screenshot comparison.

**Tech Stack:** three.js r187 (vendored), GLSL ES 3.00, Node 22 (zero npm deps), headless Chrome/SwiftShader.

**Spec:** `docs/superpowers/specs/2026-12-17-visual-polish-design.md` (read it first; item numbers below refer to its Design section)

## Global Constraints

- Zero npm dependencies; no build step; no new asset files.
- Physics pinned and untouched: geodesic integration, step rule, R_IN/R_OUT, DISK_GAIN, T_PEAK, capture/escape gates, step budgets (400 desktop / 250 mobile).
- Self-test bounds must keep passing: `meanLum` in (0.004, 0.95), `maxLum` > 0.4, check (d) shadow radius, check (e) Doppler L/R ≥ 1.25.
- Determinism contract: `freeze=1` captures must stay byte-identical across runs.
- Shell is Windows PowerShell 5.1: chain with `;`, never `&&`; run the gate via `& 'C:\Program Files\Git\bin\bash.exe' '<script>'` with forward slashes.
- `.superpowers/` and `tools/shots/*` are git-ignored except `tools/shots/hero.png`; `docs/superpowers/**` is tracked.

## Review Focus

Failure modes the spec implies but no single task's checks exercise; each is pinned by the named check.

1. **Brighter/wider star cores pull the self-test (d) "first pixel > 0.20" measurement inward near the shadow edge** → measured shadow radius shrinks, relerr grows. Pinned by: gate re-run (Task 3), which includes default + far-extreme + pole (d) checks.
2. **Nebula lift (0.03→0.04) plus brighter stars raise meanLum** toward the self-test ceiling. Pinned by: self-test in Tasks 1–2 (meanLum readout) and gate (Task 3).
3. **Softer disk absorption lets more background through the outer disk**, which could dilute the Doppler left/right asymmetry (check e). Pinned by: gate (Task 3) — default e was 2.75, threshold 1.25.
4. **At the dynamic-resolution floor (renderScale 0.4) every star layer could gate out**, blanking the sky to nebula only. Pinned by: the mobile gate shot (390×844 → buffer 234×504, scale-60 layer cellPx ≈ 9 → fully on) plus the low-quality shot in Task 2 (buffer 720×405, scale-60 cellPx ≈ 7.3 → on).
5. **Gating adds uResolution dependence to star output**; if resolution were not pinned under `freeze=1`, captures would diverge. Pinned by: gate determinism check (Task 3, two identical default self-tests).

---

### Task 1: Disk-edge absorption fade (seam fix)

**Files:**
- Modify: `js/blackhole.js` (disk-plane crossing block, currently lines ~303–313)

**Interfaces:**
- Consumes: nothing (first task).
- Produces: unchanged shader interface; later tasks and the gate treat this as the new baseline.

- [ ] **Step 1: Baseline evidence**

The "before" shot already exists: `tools/shots/live-seam-a.png` (360×720×3 mobile emulation, `?ui=0&debug=1&cam=0.6,1.42,60` — horizontal dark band with grain below the shadow). Open it and confirm it shows the seam before editing.

- [ ] **Step 2: Replace the hard absorption step with a fade profile**

In the crossing block of `main()`, keep the rc range test and emission line, and replace `trans *= 0.18;` with (design §6):

```glsl
// Opacity fades with the disk edge instead of stepping (design §6): a hard
// 82% cut at every crossing projects the rc=R_OUT circle as a seam band
// when zoomed out (user screenshot 2026-12-17; reproduced headless at
// ?cam=0.6,1.42,60). Mid-disk stays near-opaque (op≈1 ⇒ same 82% loss);
// only the edges become gradual. Outer fade widened 0.8→0.55 of R_OUT
// (deliberate look choice, design §6).
float op = smoothstep(R_IN, R_IN * 1.15, rc) * (1.0 - smoothstep(R_OUT * 0.55, R_OUT, rc));
trans *= 1.0 - 0.82 * op;
```

Do not touch `color += trans * diskEmission(...)`, the `crossings < 2` cap, or `diskEmission` itself (its emission fade already uses `R_OUT * 0.8`).

- [ ] **Step 3: Self-test at the default camera**

Run: `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1" --killafter=300000`
Expected: `SELFTEST:PASS ...` with check (e) executed (L/R ≥ 1.25; was 2.75) and meanLum still ≈ 0.15–0.19.

- [ ] **Step 4: Seam-view shot, compare against the before shot**

Run: `node tools/shot.mjs --query="ui=0&freeze=1&quality=low&cam=0.6,1.42,60" --size=390x844 --out=tools/shots/seam-after.png --killafter=540000`
Expected: exit 0. View `tools/shots/seam-after.png` next to `tools/shots/live-seam-a.png`: the abrupt horizontal dark band below the shadow is replaced by a gradual dimming; no hard edge anywhere along the disk's outer projection.

- [ ] **Step 5: Regression tests**

Run: `node --test "tests/*.test.mjs"`
Expected: 4/4 pass (physics untouched — regression guard only).

- [ ] **Step 6: Commit**

```bash
git add js/blackhole.js
git commit -m "shader: fade disk absorption with the edge profile (fixes zoomed-out seam band)"
```

---

### Task 2: Star tuning pass (pixel-aware kernels, layer gating, nebula lift)

**Files:**
- Modify: `js/blackhole.js` (`starLayer` ~106–123, `nebula` ~162–171, `starfield` ~173–180, `main` ~245–320)

**Interfaces:**
- Consumes: Task 1's shader state (same file).
- Produces: `starLayer(vec3 dir, float scale, float pixAng) -> vec3` and `starfield(vec3 dir, float pixAng) -> vec3`; both call sites in `main()` pass `pixAng`. No JS/uniform interface changes (`uResolution` and `uFovScale` already exist).

- [ ] **Step 1: Pixel-aware, gated `starLayer`**

Change the signature to take `pixAng` (radians per buffer pixel) and replace the body between the hash and the temperature lines with (design §2–4):

```glsl
// Pixels per cell: a cell subtends ~1/scale rad on the unit sphere.
float cellPx = (1.0 / scale) / pixAng;
// Sub-pixel layers contribute random grain dots at low render scale —
// fade the whole layer out instead of speckling (design §2).
float gate = smoothstep(2.5, 5.0, cellPx);

float present = step(0.82, rnd.x); // ~18% of cells
vec3 d = f - (0.2 + 0.6 * rnd);
float d2 = dot(d, d);

float bright = 0.12 + 3.0 * pow(rnd.y, 5.0);
// Pixel-aware kernels (design §3): core never below ~1.1 px (floor 0.105
// cells reproduces the old exp(-45·d²)), halo never above 2.5 px; bright
// stars get damped halos so they stay points instead of blobs at low res.
float sigC = max(0.105, 1.1 / cellPx);
float sigH = min(0.236, 2.5 / cellPx);
float haloAmp = 0.28 / (1.0 + 0.6 * max(0.0, bright - 1.0));
float core = exp(-d2 / (2.0 * sigC * sigC));
float halo = haloAmp * exp(-d2 / (2.0 * sigH * sigH));
float inten = present * bright * (core + halo) * gate;
```

Keep the `present`/`d`/`d2` lines and the trailing temperature/return lines unchanged. Update the function's header comment: kernels are pixel-aware, layers gate on cell size; the old "core sigma ≈ 0.15 cell ≈ 0.14°" sentence is superseded.

- [ ] **Step 2: Thread `pixAng` through `starfield` and `main`**

- `starfield` becomes `vec3 starfield(vec3 dir, float pixAng)` and passes it to all three `starLayer` calls (scales 60, 130, 280 unchanged).
- In `main()`, right after `dir` is computed, add: `float pixAng = 2.0 * uFovScale / uResolution.y;` (design §1).
- Update both call sites — the escape branch (`color += trans * starfield(normalize(vel), pixAng);`) and the step-budget fallback (`if (!resolved) color += trans * starfield(normalize(vel), pixAng);`).

- [ ] **Step 3: Nebula lift**

In `nebula()`, change the final gain `0.03` → `0.04` (design §5) and update the comment's "band-averaged mean ≈ 0.003" to ≈ 0.004.

- [ ] **Step 4: Self-test at the default camera**

Run: `node tools/shot.mjs --mode=selftest --query="selftest=1&ui=0&freeze=1" --killafter=300000`
Expected: `SELFTEST:PASS`; meanLum still inside (0.004, 0.95) with plenty of margin (was 0.178); (d) median or band fallback still passes; (e) executed.

- [ ] **Step 5: Before/after shots at full and low quality**

Run: `node tools/shot.mjs --query="ui=0&freeze=1" --size=960x540 --out=tools/shots/stars-after-full.png --killafter=540000; node tools/shot.mjs --query="ui=0&freeze=1&quality=low" --size=960x540 --out=tools/shots/stars-after-low.png --killafter=540000`
Expected: exit 0 both. View both next to `tools/shots/diag-stars-full.png` and `tools/shots/diag-stars-low.png` (before): stars read as crisp 1–2 px points (no soft blobs), the grain-speckle texture is gone at low quality, sky is not washed out, a few visibly brighter anchor stars remain.

- [ ] **Step 6: Regression tests**

Run: `node --test "tests/*.test.mjs"`
Expected: 4/4 pass.

- [ ] **Step 7: Commit**

```bash
git add js/blackhole.js
git commit -m "shader: pixel-aware star kernels, per-layer resolution gating, nebula lift"
```

---

### Task 3: Finalize — gate, hero re-capture, docs

**Files:**
- Modify: `tools/shots/hero.png` (re-captured; tracked)
- Modify: `docs/superpowers/specs/2026-12-17-visual-polish-design.md` (status lines)
- Modify: `.superpowers/sdd/2026-12-17-black-hole/progress.md` (ledger entry; local only, git-ignored)

**Interfaces:**
- Consumes: Tasks 1–2 final shader state.
- Produces: committed hero + docs; nothing downstream.

- [ ] **Step 1: Full gate re-run**

Run: `& 'C:\Program Files\Git\bin\bash.exe' '.superpowers/sdd/2026-12-17-black-hole/task-6-controls-check.sh'` (from the repo root; capture output to `.superpowers/sdd/2026-12-17-black-hole/visualpass-tests.log`)
Expected: `GATE6:PASS` — all five self-tests PASS (default e ≥ 1.25, pole d:skipped, far relerr ≤ 0.05, rotated e executed, mobile 390×844 PASS), determinism byte-identical, node tests 4/4. If (d) or (e) regressed, diagnose before proceeding — do not relax thresholds.

- [ ] **Step 2: User's exact view, live mobile emulation**

Using chrome-devtools MCP on the running dev server (start `node tools/serve.mjs 8123` in background if needed): navigate pageId 1 to `http://127.0.0.1:8123/?ui=0&debug=1&cam=0.6,1.42,60`, emulate viewport `360x720x3,mobile,touch`, wait for frames, screenshot to `tools/shots/live-seam-after.png`; then navigate to the default view (`?ui=0`), emulate `390x844x3,mobile,touch`, screenshot to `tools/shots/live-mobile-after.png`.
Expected: no horizontal seam band anywhere; stars crisp at renderScale 0.6. Compare `live-seam-after.png` against `live-seam-a.png` (before).
Shimmer check (design goal): on the animated default view (no `freeze=1`), take two screenshots ~2 s apart; star positions/brightness must be stable between frames (the gating and kernels are static per direction — any visible flicker means a regression).

- [ ] **Step 3: Re-capture the hero shot**

Run: `node tools/shot.mjs --query="ui=0&freeze=1&cam=0.6,1.42,18" --size=1280x720 --out=tools/shots/hero.png --killafter=600000`
Expected: exit 0; stats meanLum inside (0.02, 0.9) (was 0.1780), centerMeanLum < 0.02, quadrant L/R clearly > 1 (Doppler), radial profile dark-center → bright-rim → decay. The old hero predates this shader pass; replace it so the README face matches shipped code.

- [ ] **Step 4: Update docs**

- `docs/superpowers/specs/2026-12-17-visual-polish-design.md`: replace the two status lines at the top — approach approved and implemented; the companion open item (ring-border seam) is resolved by Design §6 (user screenshot received, cause identified, fix shipped).
- `.superpowers/sdd/2026-12-17-black-hole/progress.md`: append a "Visual pass" entry — cause of the seam (hard absorption step at rc ∈ [R_IN, R_OUT] projecting as a band when zoomed out), the fix (fade-profile opacity + star tuning), and the verification numbers from Steps 1–3 (gate exit, e/d values, hero stats).

- [ ] **Step 5: Commit**

```bash
git add tools/shots/hero.png docs/superpowers/specs/2026-12-17-visual-polish-design.md
git commit -m "visual pass: re-capture hero, mark design implemented"
```
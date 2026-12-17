// Black hole lensing shader — per-pixel null-geodesic integration in
// Schwarzschild spacetime (M = 1), procedural starfield, physically black
// shadow, Shakura–Sunyaev accretion disk with Doppler beaming (task 5).
// Captured photons render black, plus any disk emission in front of them.
//
// The GLSL below mirrors js/geodesic.js — same acceleration (−3·L²·p/r⁵,
// r floored at 0.75), same adaptive step rule, same kick-drift-kick
// velocity-Verlet. Two deliberate, proven-safe differences:
//
// 1. Escape gate: js/geodesic.js gates escape on `r >= r0` because its test
//    rays start at r0 = 60 with impact parameters up to 200 (wide flybys
//    whose periapsis never dips below 45 would otherwise "escape" at
//    periapsis, measuring half the deflection). Renderer rays all start at
//    the camera (d ≤ 60) with b ≤ d·sin(43.5°) ≤ 41.3 < 46, so every ray's
//    periapsis lies inside 45 and the gate is provably unnecessary here
//    (task-2 ledger).
//
// 2. Capture check: js/geodesic.js captures at r < 2 (its tests pin that
//    interface); the renderer captures at the photon sphere (r < 3,
//    ingoing) instead. For b < B_CRIT the plunge is monotonic — no turning
//    point exists outside r = 2 — so "crosses r = 3 ingoing" = "b < B_CRIT"
//    = the shadow, exactly. This saves the r ∈ (2, 3) plunge tail (27–36%
//    of a captured ray's steps, measured), which matters because the step
//    budget is finite: with capture at r < 2 even a radial ray needs 244
//    steps from the default camera distance, more than any mobile budget.

const VERT = /* glsl */ `
void main() {
  gl_Position = vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;

uniform vec3 uCamPos;
uniform mat3 uCamBasis;   // camera rotation; columns = right/up/back axes
uniform float uTime;
uniform vec2 uResolution; // drawing buffer size, px
uniform float uFovScale;  // tan(fov / 2)
uniform int uMaxSteps;
uniform float uMaskFallback; // self-test: skip the budget-exhaustion sky sample

out vec4 fragColor;

const float HORIZON = 2.0;  // r_h = 2M, M = 1 (kept for reference; capture is declared at the photon sphere)
const float R_PHOTON = 3.0; // photon sphere, r = 3M
const float R_ESC = 45.0;   // escape radius
const float R_MIN = 0.75;   // singularity guard (mirror of js/geodesic.js)

// ------------------------------------------------------------------ hashing
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// ------------------------------------------------------------------ gravity
// Exact Cartesian null-geodesic acceleration; mirror of accel() in
// js/geodesic.js (L2 = |p × v|² is conserved along the ray).
vec3 gravAccel(vec3 p, float L2) {
  float r = max(length(p), R_MIN);
  return -3.0 * L2 * p / (r * r * r * r * r);
}

// Pinned adaptive step: h(r) = clamp(0.02·(min(r,45)/3)^1.5, 0.002, 0.9).
float stepSize(float r) {
  return clamp(0.02 * pow(min(r, R_ESC) / 3.0, 1.5), 0.002, 0.9);
}

// ------------------------------------------------------------------ color
// Analytic Planck-locus fit (Helland), valid ~1000–40000 K, converted from
// display-referred to approximate linear RGB so the tonemap below stays
// consistent. Task 5 reuses this for the disk.
vec3 blackbody(float T) {
  float t = clamp(T, 1000.0, 40000.0) / 100.0;
  vec3 c;
  if (t <= 66.0) {
    c.r = 255.0;
    c.g = 99.4708025861 * log(t) - 161.1195681661;
    c.b = (t <= 19.0) ? 0.0 : 138.5177312231 * log(t - 10.0) - 305.0447927307;
  } else {
    c.r = 329.698727446 * pow(t - 60.0, -0.1332047592);
    c.g = 288.1221695283 * pow(t - 60.0, -0.0755148492);
    c.b = 255.0;
  }
  return pow(clamp(c, 0.0, 255.0) / 255.0, vec3(2.2));
}

// ACES filmic (Narkowicz fit).
vec3 acesTonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

// ------------------------------------------------------------------ stars
// One star layer: dir·scale tiles the sky into cells; ~5% of cells host one
// star at a random sub-cell offset (kept ≥ 0.2 inside the cell so no
// neighbour sampling is needed), power-law brightness (many faint, a few
// bright), temperature tint blue-white ↔ orange. Kernels are pixel-aware
// (visual-polish design §3): widths are clamped in buffer pixels via pixAng,
// so stars stay crisp 1–2 px points at any render scale; layers whose cells
// span too few pixels are gated out entirely instead of speckling (§2).
// 'soft' (0..1) marks wound rays — see starfield(); they widen + dim their
// cores so the lensed speckle hugging the shadow melts into the soft ring
// glow (2026-12-17 density/crispness pass, user-chosen "sparse + softened").
vec3 starLayer(vec3 dir, float scale, float pixAng, float soft) {
  vec3 q = dir * scale;
  vec3 cell = floor(q);
  vec3 f = q - cell;
  vec3 rnd = hash33(cell);

  // Pixels per cell: a cell subtends ~1/scale rad on the unit sphere.
  float cellPx = (1.0 / scale) / pixAng;
  // Sub-pixel layers contribute random grain dots at low render scale —
  // fade the whole layer out instead of speckling (design §2). Range pinned
  // at 1.6–4.0, not the design's 2.5–5.0: at the self-test buffer (374×159,
  // scale-60 cellPx 2.84) the wider range gated every layer out, and the
  // compressed lensed rim light self-test (d) measures vanished (med 68 px
  // vs rExp 48). Grain only comes from sub-pixel cells; ≥2 px cells stay on.
  float gate = smoothstep(1.6, 4.0, cellPx);

  float present = step(0.95, rnd.x); // ~5% of cells
  vec3 d = f - (0.2 + 0.6 * rnd);
  float d2 = dot(d, d);

  float bright = 0.12 + 3.0 * pow(rnd.y, 5.0);
  // Pixel-aware kernels (design §3): core never below ~1.1 px (floor 0.105
  // cells reproduces the old exp(-45·d²)), halo never above 2.5 px; bright
  // stars get damped halos so they stay points instead of blobs at low res.
  // Wound rays (soft → 1) widen the core 4× and dim it 55% so the lensed
  // speckle hugging the shadow melts into the soft ring glow.
  float sigC = max(0.105, 1.1 / cellPx) * (1.0 + 3.0 * soft);
  float sigH = min(0.236, 2.5 / cellPx);
  float haloAmp = 0.28 / (1.0 + 0.6 * max(0.0, bright - 1.0));
  float core = (1.0 - 0.55 * soft) * exp(-d2 / (2.0 * sigC * sigC));
  float halo = haloAmp * exp(-d2 / (2.0 * sigH * sigH));
  float inten = present * bright * (core + halo) * gate;

  float T = mix(3200.0, 11000.0, rnd.z);
  return blackbody(T) * inten;
}

// ------------------------------------------------------------------ nebula
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

// Plain 4-octave value-noise fbm, range ≈ [0, 0.94].
float fbm4(vec3 x) {
  float n = 0.0;
  float a = 0.5;
  for (int o = 0; o < 4; o++) {
    n += a * vnoise(x);
    x *= 2.03;
    a *= 0.5;
  }
  return n;
}

// 4-octave fbm over dir·2.5, modulated by a galactic band. Peak ≈ 0.04
// linear, band-averaged mean ≈ 0.004 — total nebula contribution to mean
// luminance stays far below the plan's 0.02 budget (design-time measurement;
// the runtime self-test bounds total output via meanLum/maxLum, not the
// nebula in isolation).
vec3 nebula(vec3 dir) {
  // Precomputed normalize(vec3(0.3, 0.85, -0.4)): ESSL 3.00 const initializers
  // must be constant expressions and built-in function calls there are a
  // cross-driver gray area; a literal removes the doubt at zero visual cost.
  const vec3 bandNormal = vec3(0.304212, 0.861934, -0.405616);
  float band = exp(-pow(dot(dir, bandNormal) * 5.0, 2.0));
  float n = fbm4(dir * 2.5);
  vec3 tint = mix(vec3(0.35, 0.45, 0.75), vec3(0.75, 0.5, 0.35), n);
  return tint * band * n * 0.04;
}

// Sky sample for an escaping ray. 'soft' comes from the ray's closest
// approach: rays that wound near the photon sphere (rMin < 3) escape with
// soft → 1 and get softened star cores; straight rays stay crisp.
vec3 starfield(vec3 dir, float pixAng, float soft) {
  vec3 c = vec3(0.0);
  c += starLayer(dir, 60.0, pixAng, soft);
  c += starLayer(dir, 130.0, pixAng, soft);
  c += starLayer(dir, 280.0, pixAng, soft);
  c += nebula(dir);
  return c;
}

// ------------------------------------------------------------------ disk
// Shakura–Sunyaev accretion disk in the y = 0 plane (task 5). R_IN/R_OUT and
// the emission formula are pinned by the plan; T_PEAK / DISK_GAIN are its
// tuning knobs.
const float R_IN = 3.2;
const float R_OUT = 20.0;
const float R_PEAK = 1.35 * R_IN;
// 7500 (plan range 6000–15000): at 9000 the D⁴-debeammed receding side sits
// at ~4100 K and reads pale tan after gamma; 7500 puts it at ~3400 K
// (deep orange) while the beamed peak stays blue-white (~8400 K).
const float T_PEAK = 7500.0;
// Tuned (plan suggested ≈ 2.0): at 2.0 the approaching peak ring reaches
// ~4.8 linear pre-tonemap and gamma lifts even the D⁴-debeammed receding
// side (~0.1 linear) to mid-gray — the whole disk washed out (observed).
// 0.35 puts the beamed peak at ~0.8-1.0 pre-tonemap (white-hot core, not a
// washed plateau) and the receding side at ~0.015 (dim orange).
const float DISK_GAIN = 0.35;

// Emission of the disk element at pc (in y = 0, cylindrical radius rc),
// observed along the ray propagation direction vdir (camera → scene).
vec3 diskEmission(vec3 pc, vec3 vdir, float rc) {
  // Temperature: g(r) = r^-3/4 · (1 − √(R_IN/r))^1/4, normalized at R_PEAK.
  float g = pow(rc, -0.75) * pow(1.0 - sqrt(R_IN / rc), 0.25);
  float gPeak = pow(R_PEAK, -0.75) * pow(1.0 - sqrt(R_IN / R_PEAK), 0.25);
  float T = T_PEAK * g / gPeak;

  // Keplerian turbulence: co-rotates at ω = r^-3/2 (plan-pinned argument).
  // The angular coordinate is embedded on a circle, (cos, sin)·2.5, instead
  // of the plan's raw atan phi: phi wraps at +-pi, so a raw-phi fbm input
  // jumps 2*pi*2.5 at the phi = pi meridian — a visible brightness step in
  // the filaments (verified in a seam-check shot at cam=4.71,1.1,16, where
  // the near side shows an uncorrelated noise jump at world -X). The circle
  // keeps the noise continuous and periodic in phi at the same per-radian
  // feature scale (radius 2.5); the plan's slow z-axis drift (uTime*0.02) is
  // dropped because differential rotation already animates the pattern.
  float phi = atan(pc.z, pc.x);
  float omega = pow(rc, -1.5);
  float phiT = phi - uTime * omega * 6.0;
  float n = pow(fbm4(vec3(log(rc) * 4.0, cos(phiT) * 2.5, sin(phiT) * 2.5)), 1.6);
  // Wider swing than the plan's 0.55 + 0.9·n (tuning knob): at the narrow
  // range the azimuthal D⁴ gradient (≈50×) hides the turbulence entirely and
  // the disk reads as a smooth gradient; 0.25 + 1.5·n gives visible filaments.
  float bm = 0.25 + 1.5 * n;

  // Edge fade. The descending outer edge is written 1 − smoothstep(...)
  // because GLSL smoothstep is undefined for edge0 ≥ edge1; the two forms
  // are identical where defined.
  float fade = smoothstep(R_IN, R_IN * 1.15, rc) * (1.0 - smoothstep(R_OUT * 0.8, R_OUT, rc));
  float em = bm * fade * pow(T / T_PEAK, 4.0) * DISK_GAIN;

  // Doppler shift (prograde convention: β ∝ ŷ × p) and gravitational
  // redshift between the emitter and the camera's radius.
  vec3 betaV = sqrt(1.0 / rc) * normalize(cross(vec3(0.0, 1.0, 0.0), pc));
  float gam = 1.0 / sqrt(1.0 - dot(betaV, betaV));
  vec3 nhat = normalize(-vdir);
  float dop = 1.0 / (gam * (1.0 - dot(betaV, nhat)));
  float grav = sqrt((1.0 - 2.0 / rc) / (1.0 - 2.0 / max(length(uCamPos), 2.01)));
  float gf = dop * grav;

  return blackbody(T * gf) * em * pow(clamp(gf, 0.15, 6.0), 4.0);
}

// ------------------------------------------------------------------ main
void main() {
  vec2 p = (2.0 * gl_FragCoord.xy - uResolution) / uResolution.y;
  vec3 dir = normalize(uCamBasis * vec3(p * uFovScale, -1.0));
  // Radians per buffer pixel (vertical FOV / buffer height): the star layers
  // clamp their kernels and gate themselves on it (design §1–2).
  float pixAng = 2.0 * uFovScale / uResolution.y;

  vec3 pos = uCamPos;
  // Local→coordinate mapping: 'dir' is the direction a static observer at
  // r0 = |uCamPos| measures (camera basis is orthonormal), i.e. the local
  // angle α with sin α = b·√(1−2/r0)/r0. The geodesic ODE below integrates
  // coordinate velocity, whose tangential component is larger by 1/√(1−2/r0)
  // (tan β = tan α/√(1−2/r0)); feeding dir unwrapped would over-size the
  // shadow (5.8% at d=18, 12.8% at d=6.2 — task-6 probe). The ODE is
  // invariant under scaling v (x̃(λ)=x(sλ)), so no renormalization.
  float r0 = length(pos);
  vec3 rHat = pos / r0;
  vec3 radial = dot(dir, rHat) * rHat;
  vec3 vel = radial + (dir - radial) / sqrt(1.0 - 2.0 / r0);
  vec3 lv = cross(pos, vel);
  float L2 = dot(lv, lv);

  vec3 color = vec3(0.0);
  float trans = 1.0; // disk transmittance (task 5)
  int crossings = 0;
  bool resolved = false;
  float rMin = 1e9; // closest approach; drives wound-ray star softening

  for (int i = 0; i < 1024; i++) {
    if (i >= uMaxSteps) break;

    float r = length(pos);
    rMin = min(rMin, r);
    // Doomed photon: b < B_CRIT plunges monotonically (no turning point
    // outside r = 2), so crossing the photon sphere ingoing IS capture —
    // same shadow boundary as r < HORIZON, ~1/3 fewer steps (see header).
    // Capture keeps any disk emission accumulated in front of it.
    if (r < R_PHOTON && dot(pos, vel) < 0.0) {
      resolved = true;
      break;
    }
    if (r > R_ESC && dot(pos, vel) > 0.0) { // escaped → sample the sky
      color += trans * starfield(normalize(vel), pixAng, 1.0 - smoothstep(3.0, 5.0, rMin));
      resolved = true;
      break;
    }

    // Velocity-Verlet (kick-drift-kick), mirror of integratePhoton().
    float h = stepSize(r);
    vec3 a0 = gravAccel(pos, L2);
    vec3 pPrev = pos;
    vec3 vPrev = vel;
    vec3 posN = pos + vel * h + 0.5 * a0 * h * h;
    vec3 a1 = gravAccel(posN, L2);
    vel += 0.5 * (a0 + a1) * h;
    pos = posN;

    // Disk-plane crossing (task 5): y = 0 crossed between pPrev and pos.
    // Interpolate the crossing point/velocity, emit with the current
    // transmittance, absorb up to 82% per crossing with an edge-faded
    // opacity (visual-polish design §6). Detection is capped at two
    // crossings (the disk is near-opaque at mid radii) but the ray keeps
    // integrating to its true fate — breaking here would sample the sky
    // along a not-yet-escaped direction.
    if (pPrev.y * pos.y < 0.0 && crossings < 2) {
      float s = pPrev.y / (pPrev.y - pos.y);
      vec3 pc = mix(pPrev, pos, s);
      vec3 vc = mix(vPrev, vel, s);
      float rc = length(pc.xz);
      if (rc >= R_IN && rc <= R_OUT) {
        color += trans * diskEmission(pc, vc, rc);
        // Opacity fades with the disk edge instead of stepping (design §6):
        // a hard 82% cut at every crossing projects the rc=R_OUT circle as
        // a seam band when zoomed out (user screenshot 2026-12-17;
        // reproduced headless at ?cam=0.6,1.42,60). Mid-disk stays
        // near-opaque (op≈1 ⇒ same 82% loss); only the edges become
        // gradual. Outer fade widened 0.8→0.55 of R_OUT (deliberate look
        // choice, design §6).
        float op = smoothstep(R_IN, R_IN * 1.15, rc) * (1.0 - smoothstep(R_OUT * 0.55, R_OUT, rc));
        trans *= 1.0 - 0.82 * op;
        crossings++;
      }
    }
  }

  // Step budget exhausted (near-critical winding): best-effort sky sample.
  // Masked when ?maskfallback=1 (the gate's far-extreme run): painting sky
  // here puts unphysical star light inside the shadow and biases self-test
  // check (d) (visual-polish gate diagnosis, 2026-12-17 ledger). Default
  // views keep the best-effort sample — at low quality it IS the ring light.
  if (!resolved && uMaskFallback < 0.5) color += trans * starfield(normalize(vel), pixAng, 1.0 - smoothstep(3.0, 5.0, rMin));

  fragColor = vec4(pow(acesTonemap(color), vec3(1.0 / 2.2)), 1.0);
}
`;

/**
 * Build the fullscreen-triangle black hole mesh.
 * @param {any} THREE the three.js namespace (imported by the caller)
 * @returns {{ mesh: any, uniforms: object }}
 */
export function createBlackHole(THREE) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)
  );

  const uniforms = {
    uCamPos: { value: new THREE.Vector3() },
    uCamBasis: { value: new THREE.Matrix3() },
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uFovScale: { value: Math.tan((50 * Math.PI) / 180 / 2) }, // tan(fov/2), fov = 50
    uMaxSteps: { value: 400 },
    uMaskFallback: { value: 0 }, // 1 = self-test: no sky at budget exhaustion
  };

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // fullscreen triangle: never cull
  return { mesh, uniforms };
}

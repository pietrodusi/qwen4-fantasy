// Black hole lensing shader — per-pixel null-geodesic integration in
// Schwarzschild spacetime (M = 1), procedural starfield, physically black
// shadow. No accretion disk yet (task 5 adds it): captured photons render
// black.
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
// One star layer: dir·scale tiles the sky into cells; ~18% of cells host one
// star at a random sub-cell offset (kept ≥ 0.2 inside the cell so no
// neighbour sampling is needed), power-law brightness (many faint, a few
// bright), temperature tint blue-white ↔ orange. Falloff is in cell units;
// core sigma ≈ 0.15 cell ≈ 0.14° at scale 60 — resolved at 640×360.
vec3 starLayer(vec3 dir, float scale) {
  vec3 q = dir * scale;
  vec3 cell = floor(q);
  vec3 f = q - cell;
  vec3 rnd = hash33(cell);

  float present = step(0.82, rnd.x); // ~18% of cells
  vec3 d = f - (0.2 + 0.6 * rnd);
  float d2 = dot(d, d);

  float bright = 0.12 + 2.0 * pow(rnd.y, 5.0);
  float core = exp(-45.0 * d2);
  float halo = 0.28 * exp(-9.0 * d2);
  float inten = present * bright * (core + halo);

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

// 4-octave fbm over dir·2.5, modulated by a galactic band. Peak ≈ 0.03
// linear, band-averaged mean ≈ 0.003 — total nebula contribution to mean
// luminance stays far below the 0.02 budget.
vec3 nebula(vec3 dir) {
  const vec3 bandNormal = normalize(vec3(0.3, 0.85, -0.4));
  float band = exp(-pow(dot(dir, bandNormal) * 5.0, 2.0));
  float n = 0.0;
  float a = 0.5;
  vec3 x = dir * 2.5;
  for (int o = 0; o < 4; o++) {
    n += a * vnoise(x);
    x *= 2.03;
    a *= 0.5;
  }
  vec3 tint = mix(vec3(0.35, 0.45, 0.75), vec3(0.75, 0.5, 0.35), n);
  return tint * band * n * 0.03;
}

vec3 starfield(vec3 dir) {
  vec3 c = vec3(0.0);
  c += starLayer(dir, 60.0);
  c += starLayer(dir, 130.0);
  c += starLayer(dir, 280.0);
  c += nebula(dir);
  return c;
}

// ------------------------------------------------------------------ main
void main() {
  vec2 p = (2.0 * gl_FragCoord.xy - uResolution) / uResolution.y;
  vec3 dir = normalize(uCamBasis * vec3(p * uFovScale, -1.0));

  vec3 pos = uCamPos;
  vec3 vel = dir;
  vec3 lv = cross(pos, vel);
  float L2 = dot(lv, lv);

  vec3 color = vec3(0.0);
  bool resolved = false;

  for (int i = 0; i < 1024; i++) {
    if (i >= uMaxSteps) break;

    float r = length(pos);
    // Doomed photon: b < B_CRIT plunges monotonically (no turning point
    // outside r = 2), so crossing the photon sphere ingoing IS capture —
    // same shadow boundary as r < HORIZON, ~1/3 fewer steps (see header).
    if (r < R_PHOTON && dot(pos, vel) < 0.0) {
      resolved = true;
      break;
    }
    if (r > R_ESC && dot(pos, vel) > 0.0) { // escaped → sample the sky
      color = starfield(normalize(vel));
      resolved = true;
      break;
    }

    // Velocity-Verlet (kick-drift-kick), mirror of integratePhoton().
    float h = stepSize(r);
    vec3 a0 = gravAccel(pos, L2);
    vec3 posN = pos + vel * h + 0.5 * a0 * h * h;
    vec3 a1 = gravAccel(posN, L2);
    vel += 0.5 * (a0 + a1) * h;
    pos = posN;
  }

  // Step budget exhausted (near-critical winding): best-effort sky sample.
  if (!resolved) color = starfield(normalize(vel));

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

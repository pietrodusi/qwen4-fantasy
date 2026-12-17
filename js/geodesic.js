// Reference implementation of the photon geodesic ODE used by the renderer.
//
// Exact Cartesian form for null geodesics in Schwarzschild spacetime (M=1):
//   d²x/dλ² = −3·M·L²·x⃗ / r⁵,   L = |x⃗ × v⃗| (conserved),  r = |x⃗|
// Derived from d²u/dφ² + u = 3Mu² (u = 1/r) with u'' = 3Mu² − u substituted
// into the radial equation of motion; the tangential component vanishes
// identically (angular-momentum conservation), so the acceleration is purely
// radial. This module is the unit-testable twin of the GLSL integrator in
// task 4 — any change here must be mirrored there (and vice versa). The twin
// covers the integrator only: v0 here is a coordinate velocity, while the
// renderer maps each pixel's locally-measured direction to one via the
// tangential stretch tan β = tan α/√(1−2/r0) (see js/blackhole.js main()).

export const M = 1;
export const HORIZON = 2 * M;
export const B_CRIT = 3 * Math.sqrt(3) * M; // critical impact parameter 3√3 M

const ESCAPE_R = 45 * M; // beyond this, spacetime is effectively flat

// Singularity guard: never evaluate closer than 0.75 to r=0.
const R_MIN = 0.75;

/**
 * Gravitational acceleration for a photon with squared angular momentum L2.
 * @param {number[]} p position [x, y, z]
 * @param {number} L2  squared angular momentum |p × v|²
 * @returns {number[]} acceleration [ax, ay, az] = −3·M·L2·p / r⁵
 */
export function accel(p, L2) {
  const r = Math.max(Math.hypot(p[0], p[1], p[2]), R_MIN);
  const k = -3 * M * L2 / (r * r * r * r * r);
  // "+ 0" normalizes IEEE −0 components to +0 (equatorial rays keep z ≡ 0),
  // so strict-equality assertions on zero components hold.
  return [k * p[0] + 0, k * p[1] + 0, k * p[2] + 0];
}

/**
 * Pinned adaptive step rule: h(r) = clamp(h0·(min(r,45)/3)^1.5, 0.002, 0.9).
 */
function stepSize(r, h0) {
  const s = h0 * Math.pow(Math.min(r, 45) / 3, 1.5);
  return Math.min(0.9, Math.max(0.002, s));
}

/**
 * Integrate one photon trajectory.
 *
 * Velocity-Verlet: p ← p + v·h + ½a·h², a ← accel(p), v ← v + ½(a+a')·h.
 * Near-critical escaping photons wind around the photon sphere many times;
 * maxSteps default is sized for that — do not lower it.
 *
 * @param {object} opts
 * @param {number[]} opts.p0 initial position
 * @param {number[]} opts.v0 initial velocity (unit or not; direction is what matters)
 * @param {number} [opts.maxSteps=40000]
 * @param {number} [opts.h0=0.02] base step size
 * @returns {{fate: 'captured'|'escaped'|'stepped', asymptotic: number[]|null,
 *            minR: number, steps: number, lErr: number, planeErr: number}}
 */
export function integratePhoton({ p0, v0, maxSteps = 40000, h0 = 0.02 }) {
  // Conserved quantities from the initial conditions.
  const L2 =
    (p0[1] * v0[2] - p0[2] * v0[1]) ** 2 +
    (p0[2] * v0[0] - p0[0] * v0[2]) ** 2 +
    (p0[0] * v0[1] - p0[1] * v0[0]) ** 2;
  const L0 = Math.sqrt(L2);

  // Plane normal (for the planarity diagnostic).
  const n = [
    p0[1] * v0[2] - p0[2] * v0[1],
    p0[2] * v0[0] - p0[0] * v0[2],
    p0[0] * v0[1] - p0[1] * v0[0],
  ];
  const nLen = Math.hypot(n[0], n[1], n[2]) || 1;
  const nh = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
  const p0Len = Math.hypot(p0[0], p0[1], p0[2]) || 1;

  let p = [p0[0], p0[1], p0[2]];
  let v = [v0[0], v0[1], v0[2]];
  let a = accel(p, L2);

  let minR = Math.hypot(p[0], p[1], p[2]);
  let lErr = 0;
  let planeErr = 0;
  let steps = 0;

  const dotPV = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const cross = (x, y) => [
    x[1] * y[2] - x[2] * y[1],
    x[2] * y[0] - x[0] * y[2],
    x[0] * y[1] - x[1] * y[0],
  ];

  // Fate check at the current state. Escape requires the photon to be beyond
  // the escape radius, receding, AND back out to at least its starting radius:
  // a wide flyby (b ≫ 45M) never dips below 45M, so "r > 45 && receding"
  // alone would fire at periapsis — where only half the deflection has
  // accumulated. The r ≥ r0 gate lets every trajectory complete its pass.
  const r0 = Math.hypot(p0[0], p0[1], p0[2]);
  const fateAt = (pos, vel) => {
    const r = Math.hypot(pos[0], pos[1], pos[2]);
    if (r < HORIZON) return 'captured';
    if (r > ESCAPE_R && r >= r0 && dotPV(pos, vel) > 0) return 'escaped';
    return null;
  };

  let fate = fateAt(p, v);
  while (fate === null && steps < maxSteps) {
    const h = stepSize(Math.hypot(p[0], p[1], p[2]), h0);

    // Velocity-Verlet kick-drift-kick.
    const pn = [p[0] + v[0] * h + 0.5 * a[0] * h * h,
                p[1] + v[1] * h + 0.5 * a[1] * h * h,
                p[2] + v[2] * h + 0.5 * a[2] * h * h];
    const an = accel(pn, L2);
    const vn = [v[0] + 0.5 * (a[0] + an[0]) * h,
                v[1] + 0.5 * (a[1] + an[1]) * h,
                v[2] + 0.5 * (a[2] + an[2]) * h];

    p = pn; v = vn; a = an;
    steps++;

    const r = Math.hypot(p[0], p[1], p[2]);
    if (r < minR) minR = r;

    // Diagnostics: angular-momentum and planarity conservation.
    if (L0 > 0) {
      const c = cross(p, v);
      const l = Math.hypot(c[0], c[1], c[2]);
      const e = Math.abs(l - L0) / L0;
      if (e > lErr) lErr = e;
    }
    const pe = Math.abs(dotPV(p, nh)) / p0Len;
    if (pe > planeErr) planeErr = pe;

    fate = fateAt(p, v);
  }

  return {
    fate: fate ?? 'stepped',
    asymptotic: fate === 'escaped' ? normalize(v) : null,
    minR,
    steps,
    lErr,
    planeErr,
  };
}

function normalize(v) {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}
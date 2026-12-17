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
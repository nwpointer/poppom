// Validates the exact tracer against a brute-force dense march of the same bilinear heightfield.
import { proceduralCobble } from './procedural.js';
import { buildPyramid, buildCone, makeExactTracer, pyramidOffset, bakeStartCache } from './cpuAccel.js';
import { toHalf, fromHalf } from './halfFloat.js';

console.log('half(1)=', toHalf(1).toString(16), 'half(0.5)=', toHalf(0.5).toString(16), 'rt(0.3)=', fromHalf(toHalf(0.3)));
const N = 128;
const { height } = proceduralCobble(N);
const hq = height.map((v) => fromHalf(toHalf(v)));
const pyr = buildPyramid(hq, N);
let sum = 0; for (let L = 0; L < Math.log2(N) + 1; L++) { if (pyramidOffset(N, L) !== sum) throw new Error('offset mismatch L' + L); sum += (N >> L) ** 2; }
console.log('pyramid size', pyr.length, 'top value', pyr[pyr.length - 1], 'max h', Math.max(...hq));
const trace = makeExactTracer(hq, pyr, N);
const m = N - 1;
const hBil = (u, v) => {
  const x = u * N - 0.5, y = v * N - 0.5, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const g = (a, b) => hq[(b & m) * N + (a & m)];
  return g(i, j) * (1 - fx) * (1 - fy) + g(i + 1, j) * fx * (1 - fy) + g(i, j + 1) * (1 - fx) * fy + g(i + 1, j + 1) * fx * fy;
};
function brute(u0, v0, sx, sy) {
  const S = 20000;
  let prev = 0;
  for (let k = 1; k <= S; k++) {
    const t = k / S;
    if (t + hBil(u0 + sx * t, v0 + sy * t) - 1 >= 0) {
      let lo = prev, hi = t;
      for (let r = 0; r < 30; r++) { const mid = (lo + hi) / 2; if (mid + hBil(u0 + sx * mid, v0 + sy * mid) - 1 >= 0) hi = mid; else lo = mid; }
      return (lo + hi) / 2;
    }
    prev = t;
  }
  return 1;
}
let rnd = 12345; const r = () => ((rnd = (Math.imul(rnd, 1664525) + 1013904223) >>> 0) / 4294967296);
let bad = 0, maxErr = 0; const T = 400;
for (let k = 0; k < T; k++) {
  const u0 = r() * 4 - 2, v0 = r() * 4 - 2;
  const grazing = k % 2 ? 0.6 : 0.15;
  const sx = (r() * 2 - 1) * grazing, sy = (r() * 2 - 1) * grazing;
  const a = trace(u0, v0, sx, sy), b = brute(u0, v0, sx, sy);
  const e = Math.abs(a - b); maxErr = Math.max(maxErr, e);
  if (e > 2e-3) { bad++; if (bad < 6) console.log('mismatch', { u0, v0, sx, sy, exact: a, brute: b }); }
}
console.log(`exact vs brute-force: ${T - bad}/${T} within 2e-3, max err ${maxErr.toExponential(2)}`);
const t0 = performance.now(); buildCone(hq, N, 16); console.log('cone bake N=128 R=16', (performance.now() - t0).toFixed(0), 'ms');
if (bad > T * 0.02) process.exit(1);

// Conservative start cache: the stored bound (after half-float round trip) must never exceed the exact first hit.
for (const [Nc, K] of [[32, 8], [64, 16]]) {
  const Smax = Math.tan(80 * Math.PI / 180) * 0.05, KC = K - 1;
  const tb = performance.now();
  const start = bakeStartCache(hq, N, { Nc, K, Smax }).map((v) => fromHalf(toHalf(v)));
  const bakeMs = performance.now() - tb;
  let viol = 0, worst = 0, sumB = 0, sumE = 0; const R = 200000;
  for (let k = 0; k < R; k++) {
    const u0 = r() * 3 - 1, v0 = r() * 3 - 1, sx = (r() * 2 - 1) * Smax, sy = (r() * 2 - 1) * Smax;
    const f32 = Math.fround;                       // mimic the shader's float32 cell selection
    const cx = Math.floor(f32(f32(u0) * Nc)), cy = Math.floor(f32(f32(v0) * Nc));
    const ix = Math.min(KC - 1, Math.max(0, Math.floor(f32((f32(sx) + f32(Smax)) / f32(2 * Smax) * KC))));
    const iy = Math.min(KC - 1, Math.max(0, Math.floor(f32((f32(sy) + f32(Smax)) / f32(2 * Smax) * KC))));
    const b = start[(iy * KC + ix) * Nc * Nc + (((cy % Nc) + Nc) % Nc) * Nc + (((cx % Nc) + Nc) % Nc)];
    const e = trace(f32(u0), f32(v0), f32(sx), f32(sy));
    if (b > e) { viol++; worst = Math.max(worst, b - e); }
    sumB += b; sumE += e;
  }
  console.log(`start cache Nc=${Nc} K=${K}: bake ${bakeMs.toFixed(0)} ms, violations ${viol}/${R} (worst ${worst.toExponential(2)}), mean bound ${(sumB / R).toFixed(3)} vs mean hit ${(sumE / R).toFixed(3)}`);
  if (viol) process.exit(1);
}

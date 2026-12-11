// Heavy CPU preprocessing off the main thread: quantise heights to half, max pyramid, cone map, directional cache.
import { buildPyramid, buildCone, bakeCache, bakeStartCache } from './cpuAccel.js';
import { toHalf, fromHalf } from './halfFloat.js';

let state = null;
const progress = (task) => (value) => self.postMessage({ type: 'progress', task, value });

self.onmessage = (e) => {
  const m = e.data;
  if (m.task === 'accel') {
    const { N, h, coneRadius } = m;
    const hHalf = new Uint16Array(N * N), hq = new Float32Array(N * N);
    // The GPU samples the half-float texture, so every acceleration structure is built from the quantised values.
    for (let i = 0; i < N * N; i++) { const q = toHalf(h[i]); hHalf[i] = q; hq[i] = fromHalf(q); }
    const t0 = performance.now();
    const pyr = buildPyramid(hq, N);
    const cone = buildCone(hq, N, coneRadius, progress('cone'));
    const coneRG = new Uint16Array(N * N * 2);
    for (let i = 0; i < N * N; i++) { coneRG[2 * i] = hHalf[i]; coneRG[2 * i + 1] = toHalf(cone[i]); }
    state = { N, hq, pyr: pyr.slice() };
    self.postMessage({ type: 'done', id: m.id, task: 'accel', ms: performance.now() - t0, pyr, coneRG, hHalf },
      [pyr.buffer, coneRG.buffer, hHalf.buffer]);
  } else if (m.task === 'cache') {
    const t0 = performance.now();
    const f = bakeCache(state.hq, state.pyr, state.N, m.params, progress('cache'));
    const half = new Uint16Array(f.length);
    for (let i = 0; i < f.length; i++) half[i] = toHalf(f[i]);
    const ms = performance.now() - t0;
    const t1 = performance.now();
    const g = bakeStartCache(state.hq, state.N, m.params, progress('start-cache'));
    const start = new Uint16Array(g.length);
    for (let i = 0; i < g.length; i++) start[i] = toHalf(g[i]);
    self.postMessage({ type: 'done', id: m.id, task: 'cache', ms, startMs: performance.now() - t1, data: half, start },
      [half.buffer, start.buffer]);
  }
};

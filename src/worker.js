// Heavy CPU preprocessing off the main thread: quantise heights to half, max pyramid, cone map, directional cache.
import { buildPyramid, buildCone, buildRelaxedCones, bakeCache, bakeStartCache, buildHorizon } from './cpuAccel.js';
import { toHalf, fromHalf } from './halfFloat.js';

let state = null;
const progress = (task) => (value) => self.postMessage({ type: 'progress', task, value });

self.onmessage = (e) => {
  const m = e.data;
  if (m.task === 'accel') {
    const { N, h, coneRadius, relaxed, coneEps = 0.04 } = m;
    const hHalf = new Uint16Array(N * N), hq = new Float32Array(N * N);
    // The GPU samples the half-float texture, so every acceleration structure is built from the quantised values.
    for (let i = 0; i < N * N; i++) { const q = toHalf(h[i]); hHalf[i] = q; hq[i] = fromHalf(q); }
    const t0 = performance.now();
    // Height LOD chain for the optimised tracers: level k is the 2x2 box-filtered height field at N >> k, quantised
    // like the GPU sees it, with ITS OWN max pyramid, patch coefficients and cone map (a coarser field needs bounds
    // built from the coarser field). Level 0 comes first in every buffer, so level-0-only code is unaffected.
    const lodMax = Math.max(0, Math.log2(N) - 4);                     // coarsest level is 16 x 16
    const hs = [hq], halfs = [hHalf];
    for (let k = 1; k <= lodMax; k++) {
      const P = N >> (k - 1), M = N >> k, a = hs[k - 1], b = new Float32Array(M * M), bh = new Uint16Array(M * M);
      for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
        const q = toHalf(0.25 * (a[2 * j * P + 2 * i] + a[2 * j * P + 2 * i + 1] + a[(2 * j + 1) * P + 2 * i] + a[(2 * j + 1) * P + 2 * i + 1]));
        bh[j * M + i] = q; b[j * M + i] = fromHalf(q);
      }
      hs.push(b); halfs.push(bh);
    }
    const pyrs = hs.map((hk, k) => buildPyramid(hk, N >> k));
    const pyr = new Float32Array(pyrs.reduce((n, a) => n + a.length, 0));
    let po = 0; for (const a of pyrs) { pyr.set(a, po); po += a.length; }
    // bilinear patch coefficients per cell (h00, dX, dY, dXY): one buffer load instead of 4 texture samples
    const patch = new Float32Array(hs.reduce((n, a) => n + a.length * 4, 0));
    let pa = 0;
    hs.forEach((hk, k) => {
      const M = N >> k, wm = M - 1;
      for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
        const h00 = hk[j * M + i], h10 = hk[j * M + ((i + 1) & wm)], h01 = hk[((j + 1) & wm) * M + i], h11 = hk[((j + 1) & wm) * M + ((i + 1) & wm)];
        patch[pa++] = h00; patch[pa++] = h10 - h00; patch[pa++] = h01 - h00; patch[pa++] = h11 - h10 - h01 + h00;
      }
    });
    // packed height + cone ratio per level = the mip chain of the cone texture
    const enc8 = (c) => Math.floor(255 * Math.sqrt(Math.min(c, 16) / 16));
    const cone8FMips = [];                     // 8-bit height + noise-tolerant cone (bumps below coneEps ignored)
    const coneMips = hs.map((hk, k) => {
      const M = N >> k;
      const cone = buildCone(hk, M, Math.max(2, Math.min(coneRadius, M >> 2)), k === 0 ? progress('cone') : null, coneEps);
      const f8 = new Uint8Array(M * M * 2);
      for (let i = 0; i < M * M; i++) { f8[2 * i] = Math.round(hk[i] * 255); f8[2 * i + 1] = enc8(cone.eps[i]); }
      cone8FMips.push(f8);
      const rg = new Uint16Array(M * M * 2);
      for (let i = 0; i < M * M; i++) { rg[2 * i] = halfs[k][i]; rg[2 * i + 1] = toHalf(cone[i]); }
      return rg;
    });
    // height + three relaxed sector cones per level (RGBA): still one fetch per march step
    const tRel = performance.now();
    const relMips = !relaxed ? null : hs.map((hk, k) => {
      const M = N >> k;
      const rc = buildRelaxedCones(hk, M, Math.max(2, Math.min(coneRadius, M >> 2)), 3, k === 0 ? progress('relaxed cone') : null);
      const px = new Uint16Array(M * M * 4);
      for (let i = 0; i < M * M; i++) { px[4 * i] = halfs[k][i]; for (let c = 0; c < 3; c++) px[4 * i + 1 + c] = toHalf(rc[3 * i + c]); }
      return px;
    });
    const relMs = performance.now() - tRel;
    // compact variant of the packed height + conservative cone chain: 2 bytes per texel instead of 4.
    // Cone ratio c is stored as floor(255 * sqrt(min(c, 16) / 16)) (rounded down = still conservative).
    const cone8Mips = coneMips.map((rg, k) => {
      const M = N >> k, b = new Uint8Array(M * M * 2);
      for (let i = 0; i < M * M; i++) {
        b[2 * i] = Math.round(hs[k][i] * 255);
        b[2 * i + 1] = enc8(fromHalf(rg[2 * i + 1]));
      }
      return b;
    });
    const tHor = performance.now(), hor = buildHorizon(hq, N), horMs = performance.now() - tHor;
    state = { N, hq, pyr: pyrs[0] };
    self.postMessage({ type: 'done', id: m.id, task: 'accel', ms: performance.now() - t0, pyr, coneMips, cone8Mips, cone8FMips, relMips, relMs, hHalf, patch, lodMax, horA: hor.a, horB: hor.b, horMs },
      [hor.a.buffer, hor.b.buffer, pyr.buffer, hHalf.buffer, patch.buffer, ...coneMips.map((c) => c.buffer), ...(relMips || []).map((c) => c.buffer), ...cone8Mips.map((c) => c.buffer), ...cone8FMips.map((c) => c.buffer)]);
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

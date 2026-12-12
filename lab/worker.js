// Heavy CPU preprocessing off the main thread: quantise heights to half, max pyramid, cone map, directional cache.
import { buildPyramid, buildCone, buildRelaxedCones, bakeCache, bakeStartCache, buildHorizon, heightLods, coneEnc8, coneRadiusAt } from './cpuAccel.js';
import { toHalf, fromHalf } from './halfFloat.js';
import RowWorker from './rowWorker.js?worker';

// The cone map and the horizon map are the slow bakes and every row is independent, so large ones are split into
// bands over a pool of helper workers (as many as the machine has cores, up to 8). Falls back to baking here.
let pool = null, nextJob = 1;
const jobs = new Map();
function getPool() {
  if (pool) return pool;
  pool = [];
  try {
    const n = Math.max(1, Math.min(8, (self.navigator?.hardwareConcurrency || 4) - 1));
    for (let k = 0; k < n; k++) {
      const w = new RowWorker();
      w.onmessage = (e) => { jobs.get(e.data.id)(e.data); jobs.delete(e.data.id); };
      pool.push(w);
    }
  } catch { pool = []; }
  return pool;
}
function bands(msg, N) {                                   // -> one result per band, in row order
  const ws = getPool(), n = ws.length;
  return Promise.all(ws.map((w, k) => new Promise((res) => {
    const id = nextJob++; jobs.set(id, res);
    w.postMessage({ ...msg, id, N, j0: Math.floor((k * N) / n), j1: Math.floor(((k + 1) * N) / n) });
  })));
}
const join = (parts, Type) => { const out = new Type(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
async function coneOf(h, N, R, eps, onProgress) {
  if (N < 512 || !getPool().length) return buildCone(h, N, R, onProgress, eps);
  const parts = await bands({ kind: 'cone', h, R, eps }, N);
  const cone = join(parts.map((p) => p.cone), Float32Array);
  if (eps > 0) cone.eps = join(parts.map((p) => p.eps), Float32Array);
  return cone;
}
async function horizonOf(h, N, reach) {
  if (N < 512 || !getPool().length) return buildHorizon(h, N, reach);
  const parts = await bands({ kind: 'horizon', h, reach }, N);
  return { a: join(parts.map((p) => p.a), Uint8Array), b: join(parts.map((p) => p.b), Uint8Array) };
}

let state = null;
const progress = (task) => (value) => self.postMessage({ type: 'progress', task, value });

self.onmessage = async (e) => {
  const m = e.data;
  if (m.task === 'accel') {
    const { N, h, coneRadius, relaxed, coneEps = 0.04, horizonReach = N / 4 } = m;
    // The GPU samples the half-float texture, so every acceleration structure is built from the quantised values.
    const t0 = performance.now();
    // Height LOD chain for the optimised tracers (heightLods), each level with ITS OWN max pyramid, patch
    // coefficients and cone map (a coarser field needs bounds built from the coarser field). Level 0 comes first in
    // every buffer, so level-0-only code is unaffected.
    const { hs, halfs, lodMax } = heightLods(h, N, toHalf, fromHalf), hq = hs[0], hHalf = halfs[0];
    // m.pre = a saved bake (public/baked): the cone maps of the large levels and the horizon map, already encoded
    const pre = m.pre || null;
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
    const enc8 = coneEnc8;
    const cone8FMips = [];                     // 8-bit height + noise-tolerant cone (bumps below coneEps ignored)
    const horJob = pre ? Promise.resolve({ a: pre.horA.slice(), b: pre.horB.slice() })   /* copies: they are handed on as separate buffers */ : horizonOf(hq, N, horizonReach);   // started first: runs alongside the cone bands
    const cones = await Promise.all(hs.map((hk, k) => (pre?.cone[k] ? null : coneOf(hk, N >> k, coneRadiusAt(coneRadius, N >> k), coneEps, k === 0 ? progress('cone') : null))));
    const coneMips = hs.map((hk, k) => {
      const M = N >> k;
      if (pre?.cone[k]) {                                  // saved: cone as half floats, noise-tolerant cone as its 8-bit code
        const f8 = new Uint8Array(M * M * 2), rg = new Uint16Array(M * M * 2), ch = pre.cone[k], ce = pre.eps[k];
        for (let i = 0; i < M * M; i++) { f8[2 * i] = Math.round(hk[i] * 255); f8[2 * i + 1] = ce[i]; rg[2 * i] = halfs[k][i]; rg[2 * i + 1] = ch[i]; }
        cone8FMips.push(f8);
        return rg;
      }
      const cone = cones[k];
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
    const tHor = performance.now(), hor = await horJob, horMs = performance.now() - tHor;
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

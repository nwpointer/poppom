// CPU bakes for the poppom tracer: cone maps, the horizon map and the height LOD chain. Pure JS, no imports, so it
// runs on the main thread, in a worker or in Node.

// ---- cone map -----------------------------------------------------------------------------------
// c(i) = min over texels j with h_j > h_i of  dist_uv(i,j) / (h_j - h_i)  (uv per unit normalised height).
// Because both depth and height are normalised, c does not depend on displacement scale.
// Search is limited to radius R texels; beyond R the bound (R/N)/(1-h_i) is exact-conservative.
// NOTE: this is the CONSERVATIVE (Dummer) cone. The "relaxed" mode in the shader just scales c by a factor.
// eps > 0 additionally returns `coneEps`: the cone for a surface whose other texels are lowered by eps relative to
// the apex, i.e. bumps up to eps (normalised height) above the apex no longer narrow the cone and may be stepped
// through. That makes texel-scale noise stop choking the cones, at a bounded cost: only features lower than eps
// can be missed (unlike scaling the whole cone, which also lets rays through tall thin features).
// j0, j1: bake only rows j0 .. j1 - 1 (the result then holds just those rows), so the map can be split over workers.
export function buildCone(h, N, R, onProgress, eps = 0, j0 = 0, j1 = N) {
  const W = 2 * R + 1, CMAX = 64, m = N - 1;
  const dist = new Float32Array(W * W);
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) dist[(dy + R) * W + dx + R] = Math.hypot(dx, dy) / N;
  const cone = new Float32Array((j1 - j0) * N), coneEps = eps > 0 ? new Float32Array((j1 - j0) * N) : null;
  // The window is searched in square rings outwards and stops as soon as no texel further out can narrow the cone:
  // one at distance >= d is at most hm - hi higher (hm = the tallest texel in the window), so its ratio is at least
  // (d / N) / (hm - hi). Same result as visiting the whole window, several times faster on real height maps.
  const tmp = new Float32Array(N * N), hmax = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { let v = 0; for (let d = -R; d <= R; d++) { const q = h[j * N + ((i + d) & m)]; if (q > v) v = q; } tmp[j * N + i] = v; }
  for (let j = j0; j < j1; j++) for (let i = 0; i < N; i++) { let v = 0; for (let d = -R; d <= R; d++) { const q = tmp[((j + d) & m) * N + i]; if (q > v) v = q; } hmax[j * N + i] = v; }
  for (let j = j0; j < j1; j++) {
    for (let i = 0; i < N; i++) {
      const hi = h[j * N + i], top = hmax[j * N + i] - hi;
      let best = (R / N) / Math.max(1 - hi, 1e-3), bestE = best;
      const tap = (dx, dy) => {
        const dh = h[((j + dy) & m) * N + ((i + dx) & m)] - hi;
        if (dh > 1e-5) {
          const dd = dist[(dy + R) * W + R + dx];
          const r = dd / dh; if (r < best) best = r;
          if (dh > eps + 1e-5) { const re = dd / (dh - eps); if (re < bestE) bestE = re; }
        }
      };
      for (let d = 1; d <= R; d++) {
        const dn = d / N;
        if (dn >= best * top && (top - eps <= 0 || dn >= bestE * (top - eps))) break;
        for (let t = -d; t <= d; t++) { tap(t, -d); tap(t, d); }
        for (let t = -d + 1; t < d; t++) { tap(-d, t); tap(d, t); }
      }
      cone[(j - j0) * N + i] = best > CMAX ? CMAX : best;
      if (coneEps) coneEps[(j - j0) * N + i] = bestE > CMAX ? CMAX : bestE;
    }
    if (onProgress && (j & 7) === 7) onProgress((j + 1) / N);
  }
  if (coneEps) cone.eps = coneEps;
  return cone;
}

// Horizon map for self-shadowing: for every texel and 8 azimuths (k * 45 degrees in uv space, u = +i, v = +j) the
// steepest slope up to anything in that direction, max((h(q) - h(p)) / |q - p|) with distances in uv, so it is
// independent of the displacement scale and tile size (the shader multiplies by scale x uvScale to get tan(elevation)).
// Searched out to a quarter of the tile: every texel for the first 32, every 4th beyond. Stored as
// round(255 * sqrt(min(slope, HORIZON_MAX) / HORIZON_MAX)) in two RGBA8 images (azimuths 0-3 and 4-7).
export const HORIZON_MAX = 64;
// reach = how far to search, in texels (default a quarter of the tile; a texture holding several faces passes the
// width of the margin around a face, beyond which the texels belong to something else).
// The search stops once nothing further out could be steeper: a texel at distance d rises at most hm - h0 (hm = the
// tallest texel of the map), so its slope is at most (hm - h0) N / d. Same result as searching all the way.
// j0, j1: only rows j0 .. j1 - 1, as for buildCone.
export function buildHorizon(h, N, reach = N / 4, j0 = 0, j1 = N) {
  const a = new Uint8Array((j1 - j0) * N * 4), b = new Uint8Array((j1 - j0) * N * 4), m = N - 1;
  const dist = []; for (let d = 1; d <= Math.min(32, reach); d++) dist.push(d); for (let d = 36; d <= reach; d += 4) dist.push(d);
  let hm = 0; for (let i = 0; i < N * N; i++) if (h[i] > hm) hm = h[i];
  for (let k = 0; k < 8; k++) {
    const cx = Math.cos((k * Math.PI) / 4), cy = Math.sin((k * Math.PI) / 4), out = k < 4 ? a : b, ch = k & 3;
    const ox = dist.map((d) => Math.round(cx * d)), oy = dist.map((d) => Math.round(cy * d)), inv = dist.map((d, i) => N / Math.hypot(ox[i], oy[i]));
    for (let j = j0; j < j1; j++) for (let i = 0; i < N; i++) {
      const h0 = h[j * N + i], rise = hm - h0; let best = 0;
      for (let t = 0; t < dist.length; t++) {
        if (rise * inv[t] <= best) break;                    // inv decreases with distance
        const s = (h[((j + oy[t]) & m) * N + ((i + ox[t]) & m)] - h0) * inv[t];
        if (s > best) best = s;
      }
      out[((j - j0) * N + i) * 4 + ch] = Math.round(255 * Math.sqrt(Math.min(best, HORIZON_MAX) / HORIZON_MAX));
    }
  }
  return { a, b };
}

// ---- height LOD chain ----------------------------------------------------------------------------
// Level k is the 2x2 box-filtered height field at N >> k, quantised to half floats like the GPU sees it (level 0 =
// the quantised input). The coarsest level is 16 x 16. toHalf / fromHalf are passed in (this file has no imports).
export function heightLods(h, N, toHalf, fromHalf) {
  const hHalf = new Uint16Array(N * N), hq = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) { const q = toHalf(h[i]); hHalf[i] = q; hq[i] = fromHalf(q); }
  const lodMax = Math.max(0, Math.log2(N) - 4), hs = [hq], halfs = [hHalf];
  for (let k = 1; k <= lodMax; k++) {
    const P = N >> (k - 1), M = N >> k, a = hs[k - 1], b = new Float32Array(M * M), bh = new Uint16Array(M * M);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const q = toHalf(0.25 * (a[2 * j * P + 2 * i] + a[2 * j * P + 2 * i + 1] + a[(2 * j + 1) * P + 2 * i] + a[(2 * j + 1) * P + 2 * i + 1]));
      bh[j * M + i] = q; b[j * M + i] = fromHalf(q);
    }
    hs.push(b); halfs.push(bh);
  }
  return { hs, halfs, lodMax };
}
// cone ratio -> the 8-bit code of the compact cone textures (rounded down = still conservative)
export const coneEnc8 = (c) => Math.floor(255 * Math.sqrt(Math.min(c, 16) / 16));
export const coneRadiusAt = (coneRadius, M) => Math.max(2, Math.min(coneRadius, M >> 2));

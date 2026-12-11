// CPU-side acceleration data + exact reference tracer. Pure JS (runs in the worker and in node tests).
//
// Conventions (shared with the shaders in pom.js):
//  * Heightfield h(u,v) in [0,1], bilinear between texel centres, periodic. Array row j = v texel, v-up.
//  * The base surface is the TOP of the displacement volume. Normalised depth t in [0,1]; the surface at
//    (u,v) lies at depth 1 - h(u,v). A ray is   uv(t) = uv0 + slope * t   (slope = uv per unit depth).
//  * First hit = smallest t with  t >= 1 - h(uv(t)).  If none, t = 1 (volume floor).

// ---- max pyramid ------------------------------------------------------------------------------
// Level 0 cell (i,j) covers the bilinear patch between texel centres (i..i+1, j..j+1) and stores the max of
// those 4 corners (a bilinear patch attains its max at a corner => exact conservative bound).
// Level L+1 cell = max of its 4 children. Level L starts at offset 4*(N^2 - S^2)/3 with S = N >> L.
export function pyramidOffset(N, L) { const S = N >> L; return (4 * (N * N - S * S)) / 3; }

export function buildPyramid(h, N) {
  const levels = Math.log2(N) + 1;
  let total = 0;
  for (let L = 0; L < levels; L++) total += (N >> L) * (N >> L);
  const pyr = new Float32Array(total);
  const m = N - 1;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      pyr[j * N + i] = Math.max(
        h[j * N + i], h[j * N + ((i + 1) & m)],
        h[((j + 1) & m) * N + i], h[((j + 1) & m) * N + ((i + 1) & m)]);
    }
  }
  for (let L = 1; L < levels; L++) {
    const S = N >> L, P = S * 2;
    const o = pyramidOffset(N, L), po = pyramidOffset(N, L - 1);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        pyr[o + j * S + i] = Math.max(
          pyr[po + 2 * j * P + 2 * i], pyr[po + 2 * j * P + 2 * i + 1],
          pyr[po + (2 * j + 1) * P + 2 * i], pyr[po + (2 * j + 1) * P + 2 * i + 1]);
      }
    }
  }
  return pyr;
}

// ---- cone map -----------------------------------------------------------------------------------
// c(i) = min over texels j with h_j > h_i of  dist_uv(i,j) / (h_j - h_i)  (uv per unit normalised height).
// Because both depth and height are normalised, c does not depend on displacement scale.
// Search is limited to radius R texels; beyond R the bound (R/N)/(1-h_i) is exact-conservative.
// NOTE: this is the CONSERVATIVE (Dummer) cone. The "relaxed" mode in the shader just scales c by a factor.
// eps > 0 additionally returns `coneEps`: the cone for a surface whose other texels are lowered by eps relative to
// the apex, i.e. bumps up to eps (normalised height) above the apex no longer narrow the cone and may be stepped
// through. That makes texel-scale noise stop choking the cones, at a bounded cost: only features lower than eps
// can be missed (unlike scaling the whole cone, which also lets rays through tall thin features).
export function buildCone(h, N, R, onProgress, eps = 0) {
  const W = 2 * R + 1, CMAX = 64, m = N - 1;
  const dist = new Float32Array(W * W);
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) dist[(dy + R) * W + dx + R] = Math.hypot(dx, dy) / N;
  const cone = new Float32Array(N * N), coneEps = eps > 0 ? new Float32Array(N * N) : null;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const hi = h[j * N + i];
      let best = (R / N) / Math.max(1 - hi, 1e-3), bestE = best;
      for (let dy = -R; dy <= R; dy++) {
        const row = ((j + dy) & m) * N, drow = (dy + R) * W + R;
        for (let dx = -R; dx <= R; dx++) {
          const dh = h[row + ((i + dx) & m)] - hi;
          if (dh > 1e-5) {
            const r = dist[drow + dx] / dh; if (r < best) best = r;
            if (dh > eps + 1e-5) { const re = dist[drow + dx] / (dh - eps); if (re < bestE) bestE = re; }
          }
        }
      }
      cone[j * N + i] = best > CMAX ? CMAX : best;
      if (coneEps) coneEps[j * N + i] = bestE > CMAX ? CMAX : bestE;
    }
    if (onProgress && (j & 7) === 7) onProgress((j + 1) / N);
  }
  if (coneEps) cone.eps = coneEps;
  return cone;
}

// ---- relaxed, directional cone map ---------------------------------------------------------------
// A relaxed cone may let a ray ENTER the surface but never leave it again, so a step that ends below the surface
// brackets the first hit and nothing thin is skipped. (Scaling a conservative cone, as the "relax x" slider does,
// has no such property.) One ratio per azimuth sector of the ray direction: an occluder behind the ray no longer
// narrows the cone in front of it.
//
// Rule used here. Looking from the apex texel p (depth dp) along one azimuth, the surface is a profile s(x). A texel
// k that is higher than the apex limits the cone only if some ray starting above p could come OUT of the surface
// there, i.e. arrive at k from underneath the profile segment (k-1, k). That happens exactly when that segment,
// extended back to x = 0, passes above the apex:  zc = (s_prev x_k - s_k x_prev) / (x_k - x_prev) < dp.
// Front faces (zc >= dp) are skipped; the first back-facing texel bounds the cone:  r <= x_k / (dp - s_k).
// Output: sectors ratios per texel (uv per unit normalised height), sector i centred on azimuth i * 2pi/sectors.
export function buildRelaxedCones(h, N, R, sectors = 3, onProgress) {
  const CMAX = 64, m = N - 1, W = 2 * R + 1;
  const offs = [];
  const secW = (2 * Math.PI) / sectors, overlap = (10 * Math.PI) / 180;   // texels near a sector edge count for both
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const len = Math.hypot(dx, dy);
    if (len === 0 || len > R + 0.5) continue;
    const px = Math.round(dx * (1 - 1 / len)), py = Math.round(dy * (1 - 1 / len));   // one texel back towards the apex
    const az = Math.atan2(dy, dx);
    let mask = 0;
    for (let k = 0; k < sectors; k++) {
      let d = Math.abs(az - k * secW) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d;
      if (d <= secW / 2 + overlap) mask |= 1 << k;
    }
    offs.push({ dx, dy, px, py, x: len / N, xp: Math.hypot(px, py) / N, mask });
  }
  offs.sort((a, b) => a.x - b.x);
  const out = new Float32Array(N * N * sectors), best = new Float64Array(sectors);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const dp = 1 - h[j * N + i];
      const far = (R / N) / Math.max(dp, 1e-3);               // nothing within R limits it: bound by the search radius
      best.fill(Math.min(far, CMAX));
      for (let o = 0; o < offs.length; o++) {
        const f = offs[o];
        const sk = 1 - h[((j + f.dy) & m) * N + ((i + f.dx) & m)];
        const rise = dp - sk;
        if (rise <= 1e-5 || f.xp === 0) continue;             // not above the apex, or adjacent to it
        const r = f.x / rise;
        let need = false;
        for (let k = 0; k < sectors; k++) if ((f.mask >> k) & 1 && r < best[k]) { need = true; break; }
        if (!need) continue;
        const sp = 1 - h[((j + f.py) & m) * N + ((i + f.px) & m)];
        const zc = (sp * f.x - sk * f.xp) / (f.x - f.xp);
        if (zc >= dp - 1e-5) continue;                        // front face: a ray from above the apex cannot exit here
        for (let k = 0; k < sectors; k++) if ((f.mask >> k) & 1 && r < best[k]) best[k] = r;
      }
      for (let k = 0; k < sectors; k++) out[(j * N + i) * sectors + k] = best[k];
    }
    if (onProgress && (j & 7) === 7) onProgress((j + 1) / N);
  }
  return out;
}

// ---- exact first-hit tracer (hierarchical max-mip traversal + exact bilinear patch solve) --------
export function makeExactTracer(h, pyr, N) {
  const Lmax = Math.log2(N) | 0, m = N - 1;
  const hAt = (i, j) => h[(j & m) * N + (i & m)];
  return function trace(u0, v0, sx, sy, maxIter = 512) {
    const x0 = (u0 - Math.floor(u0)) * N - 0.5, y0 = (v0 - Math.floor(v0)) * N - 0.5;
    const a = sx * N, b = sy * N;
    const maxAbs = Math.max(Math.abs(a), Math.abs(b));
    const eps = Math.min(1e-3 / Math.max(maxAbs, 1e-6), 1e-3);
    let L = Math.min(Lmax, Math.max(0, Math.floor(Math.log2(Math.max(maxAbs, 1)))));
    let t = 0, iters = 0;
    while (iters++ < maxIter && t < 1) {
      const qx = x0 + a * t, qy = y0 + b * t;
      const cs = 1 << L, S = N >> L;
      const cx = Math.floor(qx / cs), cy = Math.floor(qy / cs);
      const H = pyr[pyramidOffset(N, L) + (((cy % S) + S) % S) * S + (((cx % S) + S) % S)];
      let tx = 1e9, ty = 1e9;
      if (a > 0) tx = ((cx + 1) * cs - x0) / a; else if (a < 0) tx = (cx * cs - x0) / a;
      if (b > 0) ty = ((cy + 1) * cs - y0) / b; else if (b < 0) ty = (cy * cs - y0) / b;
      const tEx = Math.max(Math.min(tx, ty, 1), t);
      if (tEx < 1 - H) { t = tEx + eps; if (L < Lmax) L++; continue; }
      if (L > 0) { L--; continue; }
      const xl = qx - cx, yl = qy - cy;
      const h00 = hAt(cx, cy), h10 = hAt(cx + 1, cy), h01 = hAt(cx, cy + 1), h11 = hAt(cx + 1, cy + 1);
      const dX = h10 - h00, dY = h01 - h00, dXY = h11 - h10 - h01 + h00;
      const A = h00 + dX * xl + dY * yl + dXY * xl * yl;
      const B = dX * a + dY * b + dXY * (xl * b + yl * a);
      const C = dXY * a * b;
      const f0 = t + A - 1, bq = 1 + B;
      let tau = 1e9;
      if (f0 >= 0) tau = 0;
      else if (Math.abs(C) < 1e-7) { if (bq > 1e-7) tau = -f0 / bq; }
      else {
        const disc = bq * bq - 4 * C * f0;
        if (disc >= 0) {
          const sq = Math.sqrt(disc);
          const q = -0.5 * (bq + (bq >= 0 ? sq : -sq));
          const r1 = q / C, r2 = f0 / (Math.abs(q) < 1e-12 ? 1e-12 : q);
          const lo = Math.min(r1, r2), hi = Math.max(r1, r2);
          tau = lo >= 0 ? lo : (hi >= 0 ? hi : 1e9);
        }
      }
      if (tau <= tEx - t + 1e-6) return Math.min(t + tau, 1);
      t = tEx + eps;
    }
    return 1;
  };
}

// ---- Experiment A: precomputed directional intersection maps ------------------------------------
// Layer l = jy*K + jx holds depth for slope (sx,sy) = (-Smax + 2 Smax jx/(K-1), same for y), sampled at the
// centres of an Nc x Nc grid over one tile. Uniform grid in *slope* space is the natural metric: hit-UV error
// = slope error * depth, so uniform slope bins give uniform UV error.
export function bakeCache(h, pyr, N, { Nc, K, Smax }, onProgress) {
  const trace = makeExactTracer(h, pyr, N);
  const out = new Float32Array(Nc * Nc * K * K);
  const total = K * K;
  for (let jy = 0; jy < K; jy++) {
    for (let jx = 0; jx < K; jx++) {
      const sx = -Smax + (2 * Smax * jx) / (K - 1), sy = -Smax + (2 * Smax * jy) / (K - 1);
      const base = (jy * K + jx) * Nc * Nc;
      for (let cy = 0; cy < Nc; cy++) {
        for (let cx = 0; cx < Nc; cx++) out[base + cy * Nc + cx] = trace((cx + 0.5) / Nc, (cy + 0.5) / Nc, sx, sy);
      }
      if (onProgress) onProgress((jy * K + jx + 1) / total);
    }
  }
  return out;
}

// ---- Conservative start depths (cache as accelerator, not as answer) ----------------------------
// Layer l = jy*(K-1) + jx covers the slope CELL [s_jx, s_jx+1] x [s_jy, s_jy+1]; texel (cx,cy) covers the
// spatial cell [cx/Nc,(cx+1)/Nc] x [cy/Nc,(cy+1)/Nc]. The stored value is a strict lower bound on the first-hit
// depth of EVERY ray starting in that spatial cell with a slope in that slope cell, so a tracer may start there
// and still find the exact first hit.
// Bound: at depth t those rays occupy the rectangle  cell + t * slopeCell. March t in intervals; while the max
// height over the rectangle swept during [t0,t1] is below 1 - t1 no ray can have hit. At the first interval where
// that fails, no hit is possible before max(t0, 1 - M). Range max comes from a square sparse table (O(1) query).
export function bakeStartCache(h, N, { Nc, K, Smax }, onProgress) {
  const m = N - 1, KC = K - 1;
  const binW = (2 * Smax) / KC, cellW = N / Nc;
  const maxSide = Math.ceil(cellW + binW * N) + 4;
  const levels = Math.min(Math.log2(N) | 0, Math.max(0, Math.floor(Math.log2(maxSide)))) + 1;
  // sp[k][j*N+i] = max of h over texels [i, i+2^k) x [j, j+2^k), periodic
  const sp = [h];
  for (let k = 1; k < levels; k++) {
    const p = 1 << (k - 1), a = sp[k - 1], b = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
      const r0 = j * N, r1 = ((j + p) & m) * N;
      for (let i = 0; i < N; i++) {
        const i1 = (i + p) & m;
        b[r0 + i] = Math.max(a[r0 + i], a[r0 + i1], a[r1 + i], a[r1 + i1]);
      }
    }
    sp.push(b);
  }
  let gmax = 0; for (let i = 0; i < N * N; i++) if (h[i] > gmax) gmax = h[i];
  const rectMax = (x0, y0, x1, y1) => {           // inclusive texel bounds, any integers
    const side = Math.max(x1 - x0, y1 - y0) + 1;
    if (side >= N) return gmax;
    const k = Math.min(levels - 1, 31 - Math.clz32(side)), p = 1 << k, a = sp[k];
    let M = 0;
    for (let y = y0; ; y = Math.min(y + p, y1 - p + 1)) {
      const row = (y & m) * N;
      for (let x = x0; ; x = Math.min(x + p, x1 - p + 1)) {
        const v = a[row + (x & m)]; if (v > M) M = v;
        if (x + p > x1) break;
      }
      if (y + p > y1) break;
    }
    return M;
  };
  const out = new Float32Array(Nc * Nc * KC * KC);
  const padS = binW * 1e-3, padX = 1e-2;           // absorb float32 cell-selection error on the GPU
  const MARGIN = 1e-3;                             // covers half-float storage rounding
  for (let jy = 0; jy < KC; jy++) {
    for (let jx = 0; jx < KC; jx++) {
      const sx0 = (-Smax + binW * jx - padS) * N, sx1 = (-Smax + binW * (jx + 1) + padS) * N;
      const sy0 = (-Smax + binW * jy - padS) * N, sy1 = (-Smax + binW * (jy + 1) + padS) * N;
      const maxS = Math.max(Math.abs(sx0), Math.abs(sx1), Math.abs(sy0), Math.abs(sy1));
      const steps = Math.min(192, Math.max(8, Math.ceil(maxS)));   // ~1 texel of drift per interval
      const base = (jy * KC + jx) * Nc * Nc;
      for (let cy = 0; cy < Nc; cy++) {
        const ya = cy * cellW - 0.5 - padX, yb = (cy + 1) * cellW - 0.5 + padX;
        for (let cx = 0; cx < Nc; cx++) {
          const xa = cx * cellW - 0.5 - padX, xb = (cx + 1) * cellW - 0.5 + padX;
          let bound = 1;
          for (let k = 0; k < steps; k++) {
            const t0 = k / steps, t1 = (k + 1) / steps;
            const M = rectMax(
              Math.floor(xa + Math.min(sx0 * t0, sx0 * t1)), Math.floor(ya + Math.min(sy0 * t0, sy0 * t1)),
              Math.floor(xb + Math.max(sx1 * t0, sx1 * t1)) + 1, Math.floor(yb + Math.max(sy1 * t0, sy1 * t1)) + 1);
            if (M >= 1 - t1) { bound = Math.max(t0, 1 - M); break; }
          }
          out[base + cy * Nc + cx] = Math.max(0, bound - MARGIN);
        }
      }
      if (onProgress) onProgress((jy * KC + jx + 1) / (KC * KC));
    }
  }
  return out;
}


// Horizon map for self-shadowing: for every texel and 8 azimuths (k * 45 degrees in uv space, u = +i, v = +j) the
// steepest slope up to anything in that direction, max((h(q) - h(p)) / |q - p|) with distances in uv, so it is
// independent of the displacement scale and tile size (the shader multiplies by scale x uvScale to get tan(elevation)).
// Searched out to a quarter of the tile: every texel for the first 32, every 4th beyond. Stored as
// round(255 * sqrt(min(slope, HORIZON_MAX) / HORIZON_MAX)) in two RGBA8 images (azimuths 0-3 and 4-7).
export const HORIZON_MAX = 64;
export function buildHorizon(h, N) {
  const a = new Uint8Array(N * N * 4), b = new Uint8Array(N * N * 4), m = N - 1;
  const dist = []; for (let d = 1; d <= Math.min(32, N / 4); d++) dist.push(d); for (let d = 36; d <= N / 4; d += 4) dist.push(d);
  for (let k = 0; k < 8; k++) {
    const cx = Math.cos((k * Math.PI) / 4), cy = Math.sin((k * Math.PI) / 4), out = k < 4 ? a : b, ch = k & 3;
    const ox = dist.map((d) => Math.round(cx * d)), oy = dist.map((d) => Math.round(cy * d)), inv = dist.map((d, i) => N / Math.hypot(ox[i], oy[i]));
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const h0 = h[j * N + i]; let best = 0;
      for (let t = 0; t < dist.length; t++) {
        const s = (h[((j + oy[t]) & m) * N + ((i + ox[t]) & m)] - h0) * inv[t];
        if (s > best) best = s;
      }
      out[(j * N + i) * 4 + ch] = Math.round(255 * Math.sqrt(Math.min(best, HORIZON_MAX) / HORIZON_MAX));
    }
  }
  return { a, b };
}

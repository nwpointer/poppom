// Pure-JS procedural content (no DOM): tileable cobblestone heightfield + albedo, and normal-from-height.
// All arrays use "v-up" row order: row 0 = v 0 (matches DataTexture with flipY=false).

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(i, j) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function proceduralCobble(N, { cells = 8, seed = 7 } = {}) {
  const rnd = mulberry32(seed);
  const K = cells * cells;
  const fx = new Float32Array(K), fy = new Float32Array(K), ch = new Float32Array(K);
  const cr = new Float32Array(K), cg = new Float32Array(K), cb = new Float32Array(K);
  for (let k = 0; k < K; k++) {
    fx[k] = 0.15 + 0.7 * rnd(); fy[k] = 0.15 + 0.7 * rnd();
    ch[k] = 0.72 + 0.28 * rnd();
    const g = 0.32 + 0.32 * rnd();
    cr[k] = g * (0.95 + 0.1 * rnd()); cg[k] = g * 0.92; cb[k] = g * (0.8 + 0.1 * rnd());
  }
  const height = new Float32Array(N * N);
  const albedo = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const px = ((i + 0.5) / N) * cells, py = ((j + 0.5) / N) * cells;
      const cx0 = Math.floor(px), cy0 = Math.floor(py);
      let f1 = 9, f2 = 9, id1 = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = cx0 + dx, cy = cy0 + dy;
          const wx = ((cx % cells) + cells) % cells, wy = ((cy % cells) + cells) % cells;
          const k = wy * cells + wx;
          const d = Math.hypot(cx + fx[k] - px, cy + fy[k] - py);
          if (d < f1) { f2 = f1; f1 = d; id1 = k; } else if (d < f2) f2 = d;
        }
      }
      const edge = Math.min(Math.max((f2 - f1) / 0.42, 0), 1);
      let h = Math.pow(edge, 0.55) * ch[id1] + (hash2(i, j) - 0.5) * 0.03;
      h = Math.min(Math.max(h, 0), 1);
      height[j * N + i] = h;
      const shade = 0.3 + 0.7 * h;
      const grain = 0.92 + 0.16 * hash2(i + 91, j + 17);
      const o = (j * N + i) * 4;
      albedo[o] = Math.min(255, cr[id1] * shade * grain * 255 * 1.6);
      albedo[o + 1] = Math.min(255, cg[id1] * shade * grain * 255 * 1.6);
      albedo[o + 2] = Math.min(255, cb[id1] * shade * grain * 255 * 1.6);
      albedo[o + 3] = 255;
    }
  }
  return { height, albedo };
}

// Hard case for height-field tracers: everything relaxed cones / fixed-step marches tend to get wrong.
// Four tileable quadrants over a low floor:
//   A  thin pillars (2-4 texels wide at 512) of varying height   -> tunnelling, tiny cone ratios
//   B  thin wall lattice + a diagonal wall (2 texels wide)        -> thin occluders at every azimuth
//   C  terraces with vertical risers and narrow slot trenches     -> cliffs, deep narrow pits
//   D  random "city blocks" with 1-cell streets                   -> dense vertical walls, long occlusion
export function proceduralHard(N, { seed = 11 } = {}) {
  const height = new Float32Array(N * N);
  const albedo = new Uint8Array(N * N * 4);
  const wrapD = (a, b) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d); };
  const FLOOR = 0.06;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const u = (i + 0.5) / N, v = (j + 0.5) / N;
      const qu = u < 0.5 ? 0 : 1, qv = v < 0.5 ? 0 : 1;
      const lu = (u - qu * 0.5) * 2, lv = (v - qv * 0.5) * 2;         // 0..1 inside the quadrant
      const margin = Math.min(lu, 1 - lu, lv, 1 - lv) > 0.04;          // keep a floor gutter between quadrants
      let h = FLOOR, tint = [0.42, 0.40, 0.38];
      if (margin && qu === 0 && qv === 0) {                             // A: pillars
        const c = 8, cx = Math.floor(lu * c), cy = Math.floor(lv * c);
        const r = 0.006 + 0.008 * hash2(cx + seed, cy);                // quadrant units: 1.5..3.6 texels radius at 512
        const d = Math.hypot(lu - (cx + 0.5) / c, lv - (cy + 0.5) / c);
        if (d < r) { h = 0.45 + 0.55 * hash2(cx, cy + seed); tint = [0.85, 0.55, 0.25]; }
      } else if (margin && qu === 1 && qv === 0) {                      // B: thin walls
        const w = 0.004, c = 6;
        const du = wrapD(lu * c, 0.5) / c, dv = wrapD(lv * c, 0.5) / c;
        const dd = Math.abs(lu - lv) * Math.SQRT1_2;
        if (du < w || dv < w) { h = 0.9; tint = [0.3, 0.6, 0.85]; }
        if (dd < w) { h = 1.0; tint = [0.9, 0.9, 0.95]; }
      } else if (margin && qu === 0 && qv === 1) {                      // C: terraces + slots
        const d = Math.max(Math.abs(lu - 0.5), Math.abs(lv - 0.5));     // square rings
        h = FLOOR + (1 - FLOOR) * Math.floor(Math.min(1, (0.46 - d) / 0.46 + 1e-6) * 6) / 6;
        if (wrapD(lu * 5, 0.5) / 5 < 0.006) h = FLOOR;                  // slots cut down to the floor
        tint = [0.45, 0.75, 0.4];
      } else if (margin && qu === 1 && qv === 1) {                      // D: city blocks
        const c = 24, cx = Math.floor(lu * c), cy = Math.floor(lv * c);
        const street = cx % 4 === 3 || cy % 4 === 3;
        if (!street) { h = 0.25 + 0.75 * hash2(cx + 3 * seed, cy + seed); tint = [0.75, 0.45, 0.7]; }
      }
      h = Math.min(Math.max(h, 0), 1);
      height[j * N + i] = h;
      const shade = 0.35 + 0.65 * h, grain = 0.9 + 0.2 * hash2(i + 5, j + 71);
      const o = (j * N + i) * 4;
      for (let c = 0; c < 3; c++) albedo[o + c] = Math.min(255, tint[c] * shade * grain * 255);
      albedo[o + 3] = 255;
    }
  }
  return { height, albedo };
}

// slopeScale = physical slope per unit height-difference-per-texel = displacementScale * N / tileSize.
// Convention: tangent +u (right), bitangent +v (up in texture space), OpenGL-style green.
export function normalFromHeight(h, N, slopeScale) {
  const out = new Uint8Array(N * N * 4);
  const m = N - 1;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const dx = (h[j * N + ((i + 1) & m)] - h[j * N + ((i - 1) & m)]) * 0.5;
      const dy = (h[((j + 1) & m) * N + i] - h[((j - 1) & m) * N + i]) * 0.5;
      let nx = -dx * slopeScale, ny = -dy * slopeScale, nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv; ny *= inv; nz *= inv;
      const o = (j * N + i) * 4;
      out[o] = Math.round((nx * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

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

// sym4 = true makes the tile 4-fold rotationally symmetric about its corners (wallpaper group p4) as well as
// tileable: stones, their colours and the grain are generated in orbits of the 90-degree rotation about texel (0, 0).
// Any two faces of a cube (or cube-sphere) then agree along every shared edge, because unfolding one face next to
// another is always a quarter-turn about a tile corner plus whole tiles. Needs an even cell count.
export function proceduralCobble(N, { cells = 8, seed = 7, sym4 = false } = {}) {
  const rnd = mulberry32(seed);
  const K = cells * cells, KX = K + 2;                  // + 2 stones centred on the quarter-turn centres (sym4)
  const fx = new Float32Array(KX), fy = new Float32Array(KX), ch = new Float32Array(KX);
  const cr = new Float32Array(KX), cg = new Float32Array(KX), cb = new Float32Array(KX);
  for (let k = 0; k < KX; k++) {
    fx[k] = 0.15 + 0.7 * rnd(); fy[k] = 0.15 + 0.7 * rnd();
    ch[k] = 0.72 + 0.28 * rnd();
    const g = 0.32 + 0.32 * rnd();
    cr[k] = g * (0.95 + 0.1 * rnd()); cg[k] = g * 0.92; cb[k] = g * (0.8 + 0.1 * rnd());
  }
  // The quarter-turn centres are the tile corner and the tile centre. Four symmetric stones would meet in a point
  // there (an X-shaped cut), so each centre gets one stone of its own, sitting exactly on it, and the four cells
  // around it keep their stones at least 0.78 of a cell away so that the centre stone is about normal size.
  // Only the tile's BORDER has to be symmetric for faces to agree along shared edges: a point on an edge is shaped
  // by the stones of the two rows of cells on either side of it and nothing further in. So just the outer two
  // rings of cells are made symmetric; the stones inside are left random, and the tile centre is an ordinary
  // irregular stone. The corner keeps its own centred stone (it is a quarter-turn centre whatever the interior does).
  const extra = sym4 ? [[0, 0]] : [], RING = 2;
  const ring = (cx, cy) => Math.min(cx, cy, cells - 1 - cx, cells - 1 - cy);
  if (sym4) {
    const done = new Uint8Array(K);
    const orbit = (cx, cy) => {
      const k = cy * cells + cx; if (done[k]) return;
      let x = cx, y = cy, ox = fx[k], oy = fy[k]; done[k] = 1;
      for (let r = 0; r < 3; r++) {                     // (x, y) -> (-y, x): cell (cx, cy) -> (-cy - 1, cx), offset (fx, fy) -> (1 - fy, fx)
        const nx = (((-y - 1) % cells) + cells) % cells, ny = x, k2 = ny * cells + nx;
        fx[k2] = 1 - oy; fy[k2] = ox; ch[k2] = ch[k]; cr[k2] = cr[k]; cg[k2] = cg[k]; cb[k2] = cb[k]; done[k2] = 1;
        x = nx; y = ny; const t = ox; ox = 1 - oy; oy = t;
      }
    };
    for (const [ex, ey] of extra) { const k = ey * cells + ex; fx[k] = 0.55 + 0.3 * rnd(); fy[k] = 0.55 + 0.3 * rnd(); orbit(ex, ey); }
    for (let cy = 0; cy < cells; cy++) for (let cx = 0; cx < cells; cx++) if (ring(cx, cy) < RING) orbit(cx, cy);
  }
  // one hash per orbit of the quarter-turn about texel (0, 0), so the grain is symmetric too
  const hashS = !sym4 ? hash2 : (i, j) => {
    let a = ((i % N) + N) % N, b = ((j % N) + N) % N, best = a + b * N;
    for (let r = 0; r < 3; r++) { const t = a; a = (N - b) % N; b = t; best = Math.min(best, a + b * N); }
    return hash2(best % N, (best / N) | 0);
  };
  const halfTexel = sym4 ? 0 : 0.5;                           // symmetric: texel (0, 0) sits exactly on the tile corner
  const height = new Float32Array(N * N);
  const albedo = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const px = ((i + halfTexel) / N) * cells, py = ((j + halfTexel) / N) * cells;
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
      for (let e = 0; e < extra.length; e++) {           // the stones on the quarter-turn centres (nearest periodic copy)
        let dx = px - extra[e][0], dy = py - extra[e][1];
        dx -= cells * Math.round(dx / cells); dy -= cells * Math.round(dy / cells);
        const d = Math.hypot(dx, dy);
        if (d < f1) { f2 = f1; f1 = d; id1 = K + e; } else if (d < f2) f2 = d;
      }
      const edge = Math.min(Math.max((f2 - f1) / 0.42, 0), 1);
      let h = Math.pow(edge, 0.55) * ch[id1] + (hashS(i, j) - 0.5) * 0.03;
      h = Math.min(Math.max(h, 0), 1);
      height[j * N + i] = h;
      const shade = 0.3 + 0.7 * h;
      const grain = 0.92 + 0.16 * (sym4 ? hashS(i, j + N * 0) * 0.5 + hashS(j, i) * 0.5 : hash2(i + 91, j + 17));
      const o = (j * N + i) * 4;
      albedo[o] = Math.min(255, cr[id1] * shade * grain * 255 * 1.6);
      albedo[o + 1] = Math.min(255, cg[id1] * shade * grain * 255 * 1.6);
      albedo[o + 2] = Math.min(255, cb[id1] * shade * grain * 255 * 1.6);
      albedo[o + 3] = 255;
    }
  }
  return { height, albedo };
}

// The six faces of a cube / cube-sphere in the order the shapes use them: [normal, u direction, v direction].
export const CUBE_FACES = [
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
];
// Layout of a six-face texture (cobble6): a 3 x 3 grid of cells, face k in cell (k % 3, floor(k / 3)), the third row
// repeats the first. Measured in 64ths of the texture, a cell is 21 wide and the face is the 17 in the middle of it;
// the margin of 2 on each side holds what lies beyond that edge of the face on the cube (the neighbouring face,
// unfolded), so filtering, mip levels and the cone map near a face's border see the right neighbour. Everything is
// a whole number of texels for any size that is a multiple of 64, so a face's edge lies exactly on a row of texels
// and the two faces sharing an edge hold the same values along it.
// period = texture size in face widths, off[k] = where face k's (0, 0) corner sits, also in face widths.
export const ATLAS6 = (() => {
  const units = 64, cell = 21, face = 17, gut = 2;
  return { kind: 'cube', margin: gut / units, units, cell, face, gut, period: units / face, off: CUBE_FACES.map((_, k) => [((k % 3) * cell + gut) / face, (Math.floor(k / 3) * cell + gut) / face]) };
})();

// Six different cobblestone faces that fit together on a cube or cube-sphere. The stones are laid out on the cube
// itself: one on every corner, a row centred on every edge (so whole stones wrap over the edge), and an irregular
// grid inside each face. Every texel is shaped by the stones nearest to its own point on the cube, measured straight
// through space, so the pattern is one continuous function over the whole cube and any two faces agree exactly
// along the edge they share. The grain is 3D noise for the same reason. Texel (i, j) is the point i / N, j / N
// (sampled with a half-texel uv offset, like the symmetric tile).
export function proceduralCobble6(N, { cells = 8, seed = 7 } = {}) {
  const A = ATLAS6, { rnd, add, pts } = stoneSet(seed, cells);
  const jit = (k, amt) => (k + (rnd() - 0.5) * amt) / cells - 0.5;
  // the rows next to an edge sit a little further in (1.15 cells), which leaves the edge stones room to be as wide
  // as they are long once they are bent around a rounded edge; the same along an edge, for the corner stones
  const inner = (i) => 1.15 + ((i - 1) * (cells - 2.3)) / (cells - 2);
  for (const [n, t, b] of CUBE_FACES) {
    for (let j = 1; j < cells; j++) for (let i = 1; i < cells; i++) {
      const u = jit(inner(i), 0.6), v = jit(inner(j), 0.6);
      add(n[0] * 0.5 + t[0] * u + b[0] * v, n[1] * 0.5 + t[1] * u + b[1] * v, n[2] * 0.5 + t[2] * u + b[2] * v);
    }
  }
  for (let d = 0; d < 3; d++) for (const s1 of [-0.5, 0.5]) for (const s2 of [-0.5, 0.5]) {      // the 12 edges
    for (let k = 1; k < cells; k++) { const q = [s1, s2]; q.splice(d, 0, jit(inner(k), 0.5)); add(q[0], q[1], q[2]); }
  }
  for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) add(x, y, z);   // the 8 corners
  return renderStones(N, cells, pts, (N * A.face) / A.units / cells, (i, j, out) => {
    const V = (j / N) * A.units, cy = Math.min(Math.floor(V / A.cell), 2);
    const Uc = (i / N) * A.units, cx = Math.min(Math.floor(Uc / A.cell), 2);
    const [n, t, b] = CUBE_FACES[(cy % 2) * 3 + cx];
    // position on the face, -0.5 .. 0.5; past an edge it folds down onto the neighbouring face
    let u = (Uc - cx * A.cell - A.gut) / A.face - 0.5, v = (V - cy * A.cell - A.gut) / A.face - 0.5;
    const e = Math.max(Math.abs(u) - 0.5, Math.abs(v) - 0.5, 0), w = 0.5 - e;
    u = Math.min(0.5, Math.max(-0.5, u)); v = Math.min(0.5, Math.max(-0.5, v));
    out[0] = n[0] * w + t[0] * u + b[0] * v; out[1] = n[1] * w + t[1] * u + b[1] * v; out[2] = n[2] * w + t[2] * u + b[2] * v;
  }, (j) => { const r2 = Math.round((2 * A.cell * N) / A.units); return j >= r2 && j - r2 < Math.round((A.cell * N) / A.units) ? j - r2 : -1; });
}

// Layout of the cylinder texture (cobbleCyl), for the lab's cylinder: 2 tiles around, 1 tile tall, radius tile / pi.
// The texture is 2 tiles wide; in 64ths of it the side band fills the full width (so it wraps around) and rows 2..34,
// the top cap is the disc centred on (16, 50) and the bottom cap the one centred on (48, 50). Around each part is a
// margin holding what lies past that rim (side past a cap's edge, cap past the side's top and bottom).
// period = texture size in tiles; side / top / bottom = offsets (in tiles) added to the cylinder's usual uv.
export const ATLASCYL = { kind: 'cylinder', margin: 2 / 64, period: 2, side: [0, 2 / 32], top: [16 / 32 - 1, 50 / 32 - 1], bottom: [48 / 32 - 1, 50 / 32 - 1] };

// Cobblestones for that cylinder, made the same way as cobble6: stones laid out on the cylinder itself, with a row
// centred on each rim so whole stones wrap over it, and every texel shaped by the stones nearest to its own point
// in space, so side and caps are one continuous pattern.
export function proceduralCobbleCyl(N, { cells = 8, seed = 7 } = {}) {
  const { rnd, add, pts } = stoneSet(seed, cells);
  const R = 1 / Math.PI, around = 2 * cells, j = (amt) => (rnd() - 0.5) * amt;
  const ring = (count, rad, y, amt) => {
    const ph0 = rnd() * 6.283;
    for (let k = 0; k < count; k++) { const ph = ph0 + ((k + j(amt)) / count) * 2 * Math.PI; add(rad * Math.cos(ph), y, rad * Math.sin(ph)); }
  };
  const inner = (i) => 1.15 + ((i - 1) * (cells - 2.3)) / (cells - 2);
  for (let row = 1; row < cells; row++) {                    // the side, between the rims
    const ph0 = rnd() * 6.283;
    for (let k = 0; k < around; k++) { const ph = ph0 + ((k + j(0.6)) / around) * 2 * Math.PI; add(R * Math.cos(ph), (inner(row) + j(0.6)) / cells - 0.5, R * Math.sin(ph)); }
  }
  for (const y of [-0.5, 0.5]) {
    ring(around, R, y, 0.5);                                 // on the rim
    ring(9, R - 1.15 / cells + 0, y, 0.5); ring(3, 0.065, y, 0.4);   // inside the cap
  }
  const U64 = 64 / N;
  return renderStones(N, cells, pts, N / 2 / cells, (i, jj, out) => {
    const u = i * U64, v = jj * U64;
    if (v < 36) {                                            // side band with its margins: past a rim, in onto the cap
      const th = -Math.PI * (u / 32), y = (v - 2) / 32 - 0.5, e = Math.max(Math.abs(y) - 0.5, 0), rad = Math.max(R - e, 0);
      out[0] = rad * Math.cos(th); out[1] = Math.min(0.5, Math.max(-0.5, y)); out[2] = rad * Math.sin(th);
    } else {                                                 // caps: past the rim, down the side
      const top = u < 32, x = (u - (top ? 16 : 48)) / 32, z = ((v - 50) / 32) * (top ? -1 : 1);
      const rad = Math.hypot(x, z), e = Math.min(Math.max(rad - R, 0), 0.5), k = rad > R ? R / rad : 1;
      out[0] = x * k; out[1] = (top ? 1 : -1) * (0.5 - e); out[2] = z * k;
    }
  });
}

// A set of stones (position in stone cells, height, colour) and its random stream.
function stoneSet(seed, cells) {
  const rnd = mulberry32(seed), pts = [];
  const add = (x, y, z) => {
    const g = 0.32 + 0.32 * rnd();
    pts.push([x * cells, y * cells, z * cells, 0.72 + 0.28 * rnd(), g * (0.95 + 0.1 * rnd()), g * 0.92, g * (0.8 + 0.1 * rnd())]);
  };
  return { rnd, add, pts };
}
// Height + albedo of a stone set over a texture: pointAt(i, j, out) gives texel (i, j)'s point in space (the shape
// fits in the unit cube about the origin), perFace = texels per stone cell (the grain's lattice).
function renderStones(N, cells, pts, perFace, pointAt, copyRow = null) {
  // stones by 3D bin (one bin per cell); a texel looks at the bins within two of its own
  const half = cells / 2, bin = (v) => Math.min(cells - 1, Math.max(0, Math.floor(v + half)));
  const bins = new Map(), near = new Map();
  pts.forEach((q, k) => {
    const id = (bin(q[2]) * cells + bin(q[1])) * cells + bin(q[0]);
    if (!bins.has(id)) bins.set(id, []);
    bins.get(id).push(k);
  });
  const nearOf = (bx, by, bz) => {
    const id = (bz * cells + by) * cells + bx;
    let list = near.get(id);
    if (!list) {
      list = [];
      for (let z = bz - 2; z <= bz + 2; z++) for (let y = by - 2; y <= by + 2; y++) for (let x = bx - 2; x <= bx + 2; x++) {
        if (x < 0 || y < 0 || z < 0 || x >= cells || y >= cells || z >= cells) continue;
        const got = bins.get((z * cells + y) * cells + x);
        if (got) list.push(...got);
      }
      near.set(id, list);
    }
    return list;
  };
  const hash3 = (i, j, k) => hash2(i + Math.imul(k, 7919), j + Math.imul(k, 104729));
  const noise3 = (x, y, z) => {                           // value noise, one lattice point per texel of a face
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), fx = x - ix, fy = y - iy, fz = z - iz;
    let v = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2;
      v += hash3(ix + dx, iy + dy, iz + dz) * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
    }
    return v;
  };
  const height = new Float32Array(N * N);
  const albedo = new Uint8Array(N * N * 4);
  const X = Float64Array.from(pts, (q) => q[0]), Y = Float64Array.from(pts, (q) => q[1]), Z = Float64Array.from(pts, (q) => q[2]);
  const P = [0, 0, 0];
  for (let j = 0; j < N; j++) {
    const from = copyRow ? copyRow(j) : -1;                  // a row that repeats an earlier one is copied
    if (from >= 0) { height.copyWithin(j * N, from * N, (from + 1) * N); albedo.copyWithin(j * N * 4, from * N * 4, (from + 1) * N * 4); continue; }
    for (let i = 0; i < N; i++) {
      pointAt(i, j, P);
      const px = P[0] * cells, py = P[1] * cells, pz = P[2] * cells;
      let f1 = 1e4, f2 = 1e4, id1 = 0;                         // squared distances while searching
      const list = nearOf(bin(px), bin(py), bin(pz));
      for (let c = 0; c < list.length; c++) {
        const k = list[c], dx = X[k] - px, dy = Y[k] - py, dz = Z[k] - pz, d = dx * dx + dy * dy + dz * dz;
        if (d < f1) { f2 = f1; f1 = d; id1 = k; } else if (d < f2) f2 = d;
      }
      f1 = Math.sqrt(f1); f2 = Math.sqrt(f2);
      const q = pts[id1], edge = Math.min(Math.max((f2 - f1) / 0.42, 0), 1);
      const gx = px * perFace, gy = py * perFace, gz = pz * perFace;
      let h = Math.pow(edge, 0.55) * q[3] + (noise3(gx, gy, gz) - 0.5) * 0.03;
      h = Math.min(Math.max(h, 0), 1);
      height[j * N + i] = h;
      const shade = 0.3 + 0.7 * h, grain = 0.92 + 0.16 * noise3(gx + 91.5, gy + 17.5, gz + 53.5);
      const o = (j * N + i) * 4;
      albedo[o] = Math.min(255, q[4] * shade * grain * 255 * 1.6);
      albedo[o + 1] = Math.min(255, q[5] * shade * grain * 255 * 1.6);
      albedo[o + 2] = Math.min(255, q[6] * shade * grain * 255 * 1.6);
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

// The built-in textures: how to make one at base resolution N. `mult` = how much larger than N the texture is made
// (the multi-part ones hold several faces), `atlas` = its layout, or null for an ordinary tile.
export const PROCEDURAL_GEN = {
  cobble: { mult: 1, atlas: null, make: (N) => proceduralCobble(N) },
  cobble4: { mult: 1, atlas: null, make: (N) => proceduralCobble(N, { sym4: true }) },
  // a 3 x 3 grid of faces with margins: at 4 x the resolution a face gets about the texels of a plain tile (17/64)
  cobble6: { mult: 4, atlas: ATLAS6, make: (N) => proceduralCobble6(N) },
  // 2 tiles wide: a tile keeps its texels
  cobbleCyl: { mult: 2, atlas: ATLASCYL, make: (N) => proceduralCobbleCyl(N) },
  hard: { mult: 1, atlas: null, make: (N) => proceduralHard(N) },
};

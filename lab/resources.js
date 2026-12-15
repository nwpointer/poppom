import * as THREE from 'three/webgpu';
import { toHalf, fromHalf } from './halfFloat.js';

function dataTex(data, w, h, format, type, filter = THREE.LinearFilter) {
  const t = new THREE.DataTexture(data, w, h, format, type);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = filter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
// Data texture with an explicit mip chain (level k = our own data at N >> k, not a filtered copy of level 0).
function mipTex(levels, N, format, type) {
  const t = new THREE.DataTexture(levels[0], N, N, format, type);
  t.mipmaps = levels.map((data, k) => ({ data, width: N >> k, height: N >> k }));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapNearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
function horizonTex(data, N) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}
function colorTex(img, srgb) {
  const t = new THREE.DataTexture(img.data, img.w, img.h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = +(new URLSearchParams(globalThis.location?.search || '').get('aniso') || 16);   // ?aniso=1 to measure its cost
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// Max pyramid (first N-level pyramid of accel.pyr) as an R8 texture with explicit mips, rounded UP so every value is
// still an upper bound. Nearest filtering: a sample at a cell centre is that cell.
function pyramidTex(pyr, N) {
  const levels = [];
  let o = 0;
  for (let S = N; S >= 1; S >>= 1) {
    const d = new Uint8Array(S * S);
    for (let i = 0; i < S * S; i++) d[i] = Math.min(255, Math.ceil(pyr[o + i] * 255 - 1e-6));
    levels.push(d); o += S * S;
  }
  const t = new THREE.DataTexture(levels[0], N, N, THREE.RedFormat, THREE.UnsignedByteType);
  t.mipmaps = levels.map((data, k) => ({ data, width: N >> k, height: N >> k }));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestMipmapNearestFilter;
  t.generateMipmaps = false; t.needsUpdate = true;
  return t;
}
function patchTex(patch, N) {
  const d = new Uint16Array(N * N * 4);
  for (let i = 0; i < N * N * 4; i++) d[i] = toHalf(patch[i]);
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
  return t;
}

// Min pyramid with the max pyramid's layout (level 0 cell = lowest of its 4 corner texels), for OPT.flat.
function minPyramid(hHalf, N) {
  let total = 0; for (let S = N; S >= 1; S >>= 1) total += S * S;
  const out = new Float32Array(total), m = N - 1, h = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) h[i] = fromHalf(hHalf[i]);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[j * N + i] = Math.min(h[j * N + i], h[j * N + ((i + 1) & m)], h[((j + 1) & m) * N + i], h[((j + 1) & m) * N + ((i + 1) & m)]);
  let po = 0, o = N * N;
  for (let S = N >> 1; S >= 1; S >>= 1) {
    const P = S * 2;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) out[o + j * S + i] = Math.min(out[po + 2 * j * P + 2 * i], out[po + 2 * j * P + 2 * i + 1], out[po + (2 * j + 1) * P + 2 * i], out[po + (2 * j + 1) * P + 2 * i + 1]);
    po = o; o += S * S;
  }
  return out;
}

// accel = worker 'accel' result; normalImg = {w,h,data}
export function makeResources(src, accel, normalImg, old) {
  if (old) disposeResources(old);
  const N = src.N;
  return {
    N,
    heightTex: dataTex(accel.hHalf, N, N, THREE.RedFormat, THREE.HalfFloatType),
    coneTex: mipTex(accel.coneMips, N, THREE.RGFormat, THREE.HalfFloatType),
    // height + 3 relaxed sector cones; only baked on request (?relaxed=1), otherwise a 1x1 placeholder
    coneDirTex: accel.relMips ? mipTex(accel.relMips, N, THREE.RGBAFormat, THREE.HalfFloatType) : mipTex([new Uint16Array(4)], 1, THREE.RGBAFormat, THREE.HalfFloatType),
    cone8Tex: mipTex(accel.cone8Mips, N, THREE.RGFormat, THREE.UnsignedByteType),   // 8-bit height + sqrt-encoded cone
    cone8FTex: mipTex(accel.cone8FMips, N, THREE.RGFormat, THREE.UnsignedByteType),  // 8-bit height + noise-tolerant cone
    lodMax: accel.lodMax,
    horATex: horizonTex(accel.horA, N), horBTex: horizonTex(accel.horB, N),   // horizon slopes for azimuths 0-3 / 4-7
    albedoTex: colorTex(src.albedo, true),
    normalTex: colorTex(normalImg, false),
    pyrAttr: new THREE.StorageBufferAttribute(accel.pyr, 1),
    pyrTex: pyramidTex(accel.pyr, N),                     // the same pyramid as an 8-bit mip chain (OPT.pyrTex)
    patchTex: patchTex(accel.patch, N),                   // level 0 patch coefficients as RGBA16F (OPT.patchTex)
    pyrCount: accel.pyr.length,
    minAttr: (() => { const a = minPyramid(accel.hHalf, N); return new THREE.StorageBufferAttribute(a, 1); })(),
    patchAttr: new THREE.StorageBufferAttribute(accel.patch, 4),
    cacheTex: makeCacheTex(new Uint16Array(1), 1, 1),     // placeholder until baked
    startTex: makeCacheTex(new Uint16Array(1), 1, 1),     // conservative start depths, placeholder until baked
    cacheInfo: null,
  };
}

export function makeNormalTex(img) { return colorTex(img, false); }

export function makeCacheTex(data, Nc, layers) {
  const t = new THREE.DataArrayTexture(data, Nc, Nc, layers);
  t.format = THREE.RedFormat;
  t.type = THREE.HalfFloatType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

export function disposeResources(r) {
  for (const k of ['heightTex', 'coneTex', 'coneDirTex', 'cone8Tex', 'cone8FTex', 'pyrTex', 'patchTex', 'horATex', 'horBTex', 'albedoTex', 'normalTex', 'cacheTex', 'startTex']) r[k]?.dispose();
}

// Flat grid in the XZ plane facing +y; x right, z toward viewer. Position attribute only.
export function makeGrid(size, segs) {
  const n = segs + 1, pos = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = (j * n + i) * 3;
    pos[o] = -size / 2 + (i * size) / segs; pos[o + 1] = 0; pos[o + 2] = -size / 2 + (j * size) / segs;
  }
  const idx = new Uint32Array(segs * segs * 6);
  let k = 0;
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
    const a = j * n + i, b = (j + 1) * n + i, c = j * n + i + 1, d = (j + 1) * n + i + 1;
    idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

// Rolling terrain for the "shape" option: the test plane bent by 3 octaves of Perlin noise, y = f(x, z), with f = 0
// at the centre. Same attributes as makeShape, so every method treats it as a 'mesh' surface. uv = (x, -z) in metres
// like the flat plane (the texture is projected from above, so it stretches by 1 / cos(slope) on slopes).
// curv = normal curvature along T and B (hill crests positive), which gives curved-ray silhouettes on crests.
const P = new Uint8Array(512);
{ let s = 1234567; const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) P[i] = p[i & 255]; }
const G2 = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]];
function perlin(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, X = xi & 255, Y = yi & 255;
  const g = (ix, iy, dx, dy) => { const v = G2[P[P[ix] + iy] & 7]; return v[0] * dx + v[1] * dy; };
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = g(X, Y, fx, fy), b = g(X + 1, Y, fx - 1, fy), c = g(X, Y + 1, fx, fy - 1), d = g(X + 1, Y + 1, fx - 1, fy - 1);
  return a + (b - a) * u + (c - a + (a - b - c + d) * u) * v;
}
export function terrainHeight(x, z, amp, wavelength) {
  const f = (px, pz) => { let h = 0, a = 1, k = 1 / wavelength; for (let o = 0; o < 3; o++) { h += a * perlin(px * k + 31.4 + o * 17, pz * k + 7.7 - o * 13); a *= 0.45; k *= 2; } return h; };
  return amp * 1.4 * (f(x, z) - f(0, 0));
}
// The terrain itself as a texture over the whole plane, for the shader to trace rays against: height in metres
// (r) and its slope along world x (g) and z (b).
export function makeTerrainTex(size, amp, wavelength, n = 1024) {
  const d = new Uint16Array(n * n * 4), e = wavelength / 64, f = (x, z) => terrainHeight(x, z, amp, wavelength);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = -size / 2 + ((i + 0.5) * size) / n, z = -size / 2 + ((j + 0.5) * size) / n, o = (j * n + i) * 4;
    d[o] = toHalf(f(x, z)); d[o + 1] = toHalf((f(x + e, z) - f(x - e, z)) / (2 * e)); d[o + 2] = toHalf((f(x, z + e) - f(x, z - e)) / (2 * e)); d[o + 3] = toHalf(1);
  }
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true;
  return t;
}
export function makeTerrain(size, segs, amp, wavelength) {
  const n = segs + 1, cnt = n * n, e = wavelength / 64;
  const pos = new Float32Array(cnt * 3), nor = new Float32Array(cnt * 3), tan = new Float32Array(cnt * 3), uv = new Float32Array(cnt * 2);
  const curv = new Float32Array(cnt * 2), twist = new Float32Array(cnt), rect = new Float32Array(cnt * 4), disc = new Float32Array(cnt * 3);
  const f = (x, z) => terrainHeight(x, z, amp, wavelength), hs = size / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i, x = -hs + (i * size) / segs, z = -hs + (j * size) / segs;
    const h = f(x, z), hx0 = f(x - e, z), hx1 = f(x + e, z), hz0 = f(x, z - e), hz1 = f(x, z + e);
    const fx = (hx1 - hx0) / (2 * e), fz = (hz1 - hz0) / (2 * e), fxx = (hx1 - 2 * h + hx0) / (e * e), fzz = (hz1 - 2 * h + hz0) / (e * e);
    const fxz = (f(x + e, z + e) - f(x + e, z - e) - f(x - e, z + e) + f(x - e, z - e)) / (4 * e * e);
    const W = Math.hypot(fx, 1, fz), N = [-fx / W, 1 / W, -fz / W], tl = Math.hypot(1, fx), T = [1 / tl, fx / tl, 0];
    const B = [N[1] * T[2] - N[2] * T[1], N[2] * T[0] - N[0] * T[2], N[0] * T[1] - N[1] * T[0]];
    pos.set([x, h, z], o * 3); nor.set(N, o * 3); tan.set(T, o * 3); uv.set([x, -z], o * 2);
    // second fundamental form in the (T, B) frame, hill crests positive: along T, along B, and the twist term T.B.
    // The twist matters: along a ridge that runs diagonally the surface is straight, and without it the curved-ray
    // model thinks the ground falls away and throws out rays that really skim along the ridge.
    curv.set([-fxx * T[0] * T[0] / W, -(fxx * B[0] * B[0] + 2 * fxz * B[0] * B[2] + fzz * B[2] * B[2]) / W], o * 2);
    twist[o] = -(fxx * T[0] * B[0] + fxz * T[0] * B[2]) / W;
    rect.set([-hs, -hs, hs, hs], o * 4); disc.set([0, 0, 1e9], o * 3);
  }
  const g = makeGrid(size, segs);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('tangent', new THREE.BufferAttribute(tan, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('curv', new THREE.BufferAttribute(curv, 2));
  g.setAttribute('curvTwist', new THREE.BufferAttribute(twist, 1));
  g.setAttribute('clipRect', new THREE.BufferAttribute(rect, 4));
  g.setAttribute('clipDisc', new THREE.BufferAttribute(disc, 3));
  return g;
}

// Cube / cylinder / sphere for the "shape" option. Attributes: position, normal, tangent (vec3, direction of +u) and uv in
// METRES along the surface, with B = N x T the direction of +v. Sizes are whole tiles so the texture wraps cleanly:
// cube = 1 tile per face; cylinder = 2 tiles around, 1 tile tall, planar-mapped caps.
// segsPerTile = 0 gives the minimal mesh for POM; > 0 gives the dense mesh for the displaced ground truth.
// faceOff = where each cube / cube-sphere face starts in a six-face texture (ATLAS6.off, in face widths), or null
// for an ordinary tile that every face repeats.
export function makeShape(kind, tile, segsPerTile = 0, atlas = null) {
  const faceOff = atlas?.kind === 'cube' ? atlas.off : null, cyl = atlas?.kind === 'cylinder' ? atlas : { side: [0, 0], top: [0, 0], bottom: [0, 0] };
  const pos = [], nor = [], tan = [], uv = [], idx = [], curv = [], rect = [], disc = [];
  const BIG = 1e9;   // silhouette data per patch: curvature along T/B (1/m), uv rectangle and disc (metres) the patch covers
  const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const patch = (su, sv, fn) => {              // fn(a, b) -> { p, n, t, uv }, with dP/da x dP/db along n
    const base = pos.length / 3;
    for (let j = 0; j <= sv; j++) for (let i = 0; i <= su; i++) {
      const v = fn(i / su, j / sv);
      pos.push(...v.p); nor.push(...v.n); tan.push(...v.t); uv.push(...v.uv);
      curv.push(...(v.k || [0, 0])); rect.push(...(v.rect || [-BIG, -BIG, BIG, BIG])); disc.push(...(v.disc || [0, 0, BIG]));
    }
    for (let j = 0; j < sv; j++) for (let i = 0; i < su; i++) {
      const a = base + j * (su + 1) + i, b = a + 1, c = a + su + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  };
  const g = segsPerTile;
  const FACES = [[[1, 0, 0], [0, 0, -1]], [[-1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0]], [[0, 0, -1], [-1, 0, 0]], [[0, 1, 0], [1, 0, 0]], [[0, -1, 0], [1, 0, 0]]];
  if (kind === 'sphere') {
    // Cube-sphere: six cube faces projected onto the sphere, one tile per face, with the tangent warp
    // (equal ANGLE steps instead of equal steps on the cube) so texel size varies by ~1.4x at most instead of the
    // ~5x of a plain projection, and nothing pinches at the poles. Normals are radial, so the surface is smooth.
    // Radius is chosen so a face spans one tile along its centre line (quarter circumference = tile).
    // The texture is seamless around the equator band and across the top/bottom edges shared with the +z face; the
    // other six face edges are texture seams (no seam-free frame exists on a sphere).
    const R = (2 * tile) / Math.PI, n = g || 48;
    for (const [fi, [N, T]] of FACES.entries()) {
      const B = crossV(N, T), [ou, ov] = faceOff ? faceOff[fi] : [0, 0];
      patch(n, n, (a, b) => {
        const ta = Math.tan((a - 0.5) * Math.PI / 2), tb = Math.tan((b - 0.5) * Math.PI / 2);
        const q = [0, 1, 2].map((k) => N[k] + T[k] * ta + B[k] * tb);
        const len = Math.hypot(...q), nn = q.map((v) => v / len);
        const d = T[0] * nn[0] + T[1] * nn[1] + T[2] * nn[2];          // tangent = dP/da projected onto the sphere
        const t = [0, 1, 2].map((k) => T[k] - nn[k] * d), tl = Math.hypot(...t);
        return { p: nn.map((v) => v * R), n: nn, t: t.map((v) => v / tl), uv: [(a + ou) * tile, (b + ov) * tile], k: [1 / R, 1 / R] };
      });
    }
  } else if (kind === 'dome') {   // used by the 'orb' shape
    // One chart, no face boundaries: azimuthal equidistant about the top. uv = R x angle-from-top x (cos, -sin) of
    // the azimuth, + half a tile. dome = upper hemisphere (open rim, clipped by a disc in uv); globe = whole sphere
    // with a single pinch at the bottom pole. Same radius as the cube-sphere.
    const R = (2 * tile) / Math.PI, tmax = kind === 'dome' ? Math.PI / 2 : Math.PI;
    const around = g ? 4 * g : 128, rings = g ? Math.ceil(g * tmax / (Math.PI / 2)) : (kind === 'dome' ? 32 : 64);
    patch(around, rings, (a, b) => {
      const ph = a * 2 * Math.PI, th = b * tmax, c = Math.cos(ph), sp = Math.sin(ph), st = Math.sin(th), ct = Math.cos(th);
      const k = th > 1e-6 ? st / th : 1;
      const t = [ct * c * c + k * sp * sp, -st * c, ct * sp * c - k * sp * c], tl = Math.hypot(...t);   // dP/du = eTheta cos - (sin/angle) sin ePhi
      return { p: [R * st * c, R * ct, R * st * sp], n: [st * c, ct, st * sp], t: t.map((v) => v / tl),
        uv: [R * th * c + tile / 2, -R * th * sp + tile / 2], k: [1 / R, 1 / R], disc: kind === 'dome' ? [tile / 2, tile / 2, R * tmax] : undefined };
    });
  } else if (kind === 'cube') {
    const hs = tile / 2, n = g || 1;
    for (const [fi, [N, T]] of FACES.entries()) {
      const B = crossV(N, T), [ou, ov] = faceOff ? faceOff[fi] : [0, 0];
      patch(n, n, (a, b) => ({
        p: [0, 1, 2].map((k) => N[k] * hs + T[k] * (a - 0.5) * tile + B[k] * (b - 0.5) * tile),
        n: N, t: T, uv: [(a + ou) * tile, (b + ov) * tile], rect: [ou * tile, ov * tile, (ou + 1) * tile, (ov + 1) * tile],
      }));
    }
  } else {
    const r = (2 * tile) / (2 * Math.PI), hh = tile / 2, around = g ? 2 * g : 128;
    patch(around, g || 1, (a, b) => {
      const th = -a * 2 * Math.PI, c = Math.cos(th), s = Math.sin(th);
      return { p: [r * c, (b - 0.5) * tile, r * s], n: [c, 0, s], t: [s, 0, -c], uv: [(a * 2 + cyl.side[0]) * tile, (b + cyl.side[1]) * tile], k: [1 / r, 0], rect: [-BIG, cyl.side[1] * tile, BIG, (1 + cyl.side[1]) * tile] };
    });
    const radial = g ? Math.max(2, Math.ceil((g * r) / tile)) : 1;
    patch(around, radial, (a, b) => {           // top cap: u = +x, v = -z
      const ph = a * 2 * Math.PI, x = b * r * Math.cos(ph), z = b * r * Math.sin(ph);
      return { p: [x, hh, z], n: [0, 1, 0], t: [1, 0, 0], uv: [x + (1 + cyl.top[0]) * tile, -z + (1 + cyl.top[1]) * tile], disc: [(1 + cyl.top[0]) * tile, (1 + cyl.top[1]) * tile, r] };
    });
    patch(around, radial, (a, b) => {           // bottom cap: u = +x, v = +z
      const ph = -a * 2 * Math.PI, x = b * r * Math.cos(ph), z = b * r * Math.sin(ph);
      return { p: [x, -hh, z], n: [0, -1, 0], t: [1, 0, 0], uv: [x + (1 + cyl.bottom[0]) * tile, z + (1 + cyl.bottom[1]) * tile], disc: [(1 + cyl.bottom[0]) * tile, (1 + cyl.bottom[1]) * tile, r] };
    });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(tan), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geo.setAttribute('curv', new THREE.BufferAttribute(new Float32Array(curv), 2));
  geo.setAttribute('curvTwist', new THREE.BufferAttribute(new Float32Array(curv.length / 2), 1));   // principal directions lie along T and B on these shapes
  geo.setAttribute('clipRect', new THREE.BufferAttribute(new Float32Array(rect), 4));
  geo.setAttribute('clipDisc', new THREE.BufferAttribute(new Float32Array(disc), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  return geo;
}

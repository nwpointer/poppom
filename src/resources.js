import * as THREE from 'three/webgpu';

function dataTex(data, w, h, format, type, filter = THREE.LinearFilter) {
  const t = new THREE.DataTexture(data, w, h, format, type);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = filter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
function colorTex(img, srgb) {
  const t = new THREE.DataTexture(img.data, img.w, img.h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 16;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// accel = worker 'accel' result; normalImg = {w,h,data}
export function makeResources(src, accel, normalImg, old) {
  if (old) disposeResources(old);
  const N = src.N;
  return {
    N,
    heightTex: dataTex(accel.hHalf, N, N, THREE.RedFormat, THREE.HalfFloatType),
    coneTex: dataTex(accel.coneRG, N, N, THREE.RGFormat, THREE.HalfFloatType),
    albedoTex: colorTex(src.albedo, true),
    normalTex: colorTex(normalImg, false),
    pyrAttr: new THREE.StorageBufferAttribute(accel.pyr, 1),
    pyrCount: accel.pyr.length,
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
  for (const k of ['heightTex', 'coneTex', 'albedoTex', 'normalTex', 'cacheTex', 'startTex']) r[k]?.dispose();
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

// Cube / cylinder / sphere for the "shape" option. Attributes: position, normal, tangent (vec3, direction of +u) and uv in
// METRES along the surface, with B = N x T the direction of +v. Sizes are whole tiles so the texture wraps cleanly:
// cube = 1 tile per face; cylinder = 2 tiles around, 1 tile tall, planar-mapped caps.
// segsPerTile = 0 gives the minimal mesh for POM; > 0 gives the dense mesh for the displaced ground truth.
export function makeShape(kind, tile, segsPerTile = 0) {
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
    for (const [N, T] of FACES) {
      const B = crossV(N, T);
      patch(n, n, (a, b) => {
        const ta = Math.tan((a - 0.5) * Math.PI / 2), tb = Math.tan((b - 0.5) * Math.PI / 2);
        const q = [0, 1, 2].map((k) => N[k] + T[k] * ta + B[k] * tb);
        const len = Math.hypot(...q), nn = q.map((v) => v / len);
        const d = T[0] * nn[0] + T[1] * nn[1] + T[2] * nn[2];          // tangent = dP/da projected onto the sphere
        const t = [0, 1, 2].map((k) => T[k] - nn[k] * d), tl = Math.hypot(...t);
        return { p: nn.map((v) => v * R), n: nn, t: t.map((v) => v / tl), uv: [a * tile, b * tile], k: [1 / R, 1 / R] };
      });
    }
  } else if (kind === 'cube') {
    const hs = tile / 2, n = g || 1;
    for (const [N, T] of FACES) {
      const B = crossV(N, T);
      patch(n, n, (a, b) => ({
        p: [0, 1, 2].map((k) => N[k] * hs + T[k] * (a - 0.5) * tile + B[k] * (b - 0.5) * tile),
        n: N, t: T, uv: [a * tile, b * tile], rect: [0, 0, tile, tile],
      }));
    }
  } else {
    const r = (2 * tile) / (2 * Math.PI), hh = tile / 2, around = g ? 2 * g : 128;
    patch(around, g || 1, (a, b) => {
      const th = -a * 2 * Math.PI, c = Math.cos(th), s = Math.sin(th);
      return { p: [r * c, (b - 0.5) * tile, r * s], n: [c, 0, s], t: [s, 0, -c], uv: [a * 2 * tile, b * tile], k: [1 / r, 0], rect: [-BIG, 0, BIG, tile] };
    });
    const radial = g ? Math.max(2, Math.ceil((g * r) / tile)) : 1;
    patch(around, radial, (a, b) => {           // top cap: u = +x, v = -z
      const ph = a * 2 * Math.PI, x = b * r * Math.cos(ph), z = b * r * Math.sin(ph);
      return { p: [x, hh, z], n: [0, 1, 0], t: [1, 0, 0], uv: [x + tile, -z + tile], disc: [tile, tile, r] };
    });
    patch(around, radial, (a, b) => {           // bottom cap: u = +x, v = +z
      const ph = -a * 2 * Math.PI, x = b * r * Math.cos(ph), z = b * r * Math.sin(ph);
      return { p: [x, -hh, z], n: [0, -1, 0], t: [1, 0, 0], uv: [x + tile, z + tile], disc: [tile, tile, r] };
    });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(tan), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geo.setAttribute('curv', new THREE.BufferAttribute(new Float32Array(curv), 2));
  geo.setAttribute('clipRect', new THREE.BufferAttribute(new Float32Array(rect), 4));
  geo.setAttribute('clipDisc', new THREE.BufferAttribute(new Float32Array(disc), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  return geo;
}

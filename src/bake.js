// Baking a height map into what the tracer samples, and saving / loading the result.
import * as THREE from 'three/webgpu';
import { buildCone, buildHorizon, coneEnc8, coneRadiusAt, HORIZON_MAX } from './bakeCore.js';
export { HORIZON_MAX };

const FORMAT = 1, MAGIC = 0x4d4f5050;               // 'PPOM'
const CONE_RADIUS = 16, CONE_EPS = 0.04;

// ---- pure part: typed arrays in, typed arrays out (main thread, worker or Node) -------------------

/**
 * Bake a square height field.
 * @param {Float32Array} height  size * size values in 0..1, row 0 = v 0 (bottom of the image)
 * @param {number} size          power of two
 * @returns {object} plain data: pass to `new PomBake(data)` or `serializeBake(data)`
 */
export function bakeHeightData(height, size, { onProgress } = {}) {
  if (size & (size - 1) || height.length !== size * size) throw new Error('poppom: height must be size x size with size a power of two');
  const N = size, lodMax = Math.max(0, Math.log2(N) - 4);
  // height LOD chain: level k = 2x2 box filter of level k - 1, each with its own cone map
  const levels = [height];
  for (let k = 1; k <= lodMax; k++) {
    const P = N >> (k - 1), M = N >> k, a = levels[k - 1], b = new Float32Array(M * M);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) b[j * M + i] = 0.25 * (a[2 * j * P + 2 * i] + a[2 * j * P + 2 * i + 1] + a[(2 * j + 1) * P + 2 * i] + a[(2 * j + 1) * P + 2 * i + 1]);
    levels.push(b);
  }
  // per level: 8-bit height + 8-bit cone ratio (the cone ignores bumps under CONE_EPS, so surface grain does not choke it)
  const cone = levels.map((h, k) => {
    const M = N >> k, c = buildCone(h, M, coneRadiusAt(CONE_RADIUS, M), k === 0 && onProgress ? (v) => onProgress(v * 0.7) : null, CONE_EPS).eps;
    const out = new Uint8Array(M * M * 2);
    for (let i = 0; i < M * M; i++) { out[2 * i] = Math.round(Math.min(Math.max(h[i], 0), 1) * 255); out[2 * i + 1] = coneEnc8(c[i]); }
    return out;
  });
  const hor = buildHorizon(height, N);
  onProgress?.(0.95);
  // surface slope as a normal map at a reference strength; the shader rescales it to the depth and uv scale in use
  const slopeRef = 8 / N, slope = new Uint8Array(N * N * 4), m = N - 1;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const gx = (height[j * N + ((i + 1) & m)] - height[j * N + ((i - 1) & m)]) * 0.5 * N * slopeRef;
    const gy = (height[((j + 1) & m) * N + i] - height[((j - 1) & m) * N + i]) * 0.5 * N * slopeRef;
    const l = 1 / Math.hypot(gx, gy, 1), o = (j * N + i) * 4;
    slope[o] = Math.round((-gx * l * 0.5 + 0.5) * 255); slope[o + 1] = Math.round((-gy * l * 0.5 + 0.5) * 255); slope[o + 2] = Math.round((l * 0.5 + 0.5) * 255); slope[o + 3] = 255;
  }
  onProgress?.(1);
  return { format: FORMAT, size: N, lodMax, slopeRef, horizonMax: HORIZON_MAX, cone, horizonA: hor.a, horizonB: hor.b, slope };
}

/** Bake data -> one ArrayBuffer (save it next to your textures and load it with `loadBake`). */
export function serializeBake(bake) {
  const d = bake.data || bake, parts = [...d.cone, d.horizonA, d.horizonB, d.slope];
  const head = new Float64Array([MAGIC, d.format, d.size, d.lodMax, d.slopeRef, d.horizonMax]);
  const out = new Uint8Array(head.byteLength + parts.reduce((n, p) => n + p.length, 0));
  out.set(new Uint8Array(head.buffer), 0);
  let o = head.byteLength;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}
export function deserializeBake(buffer) {
  const head = new Float64Array(buffer.slice(0, 48));
  if (head[0] !== MAGIC || head[1] !== FORMAT) throw new Error('poppom: not a bake file, or made by another version: bake again');
  const N = head[2], lodMax = head[3], bytes = new Uint8Array(buffer);
  let o = 48;
  const take = (n) => { const a = bytes.slice(o, o + n); o += n; return a; };
  const cone = []; for (let k = 0; k <= lodMax; k++) cone.push(take((N >> k) * (N >> k) * 2));
  return { format: FORMAT, size: N, lodMax, slopeRef: head[4], horizonMax: head[5], cone, horizonA: take(N * N * 4), horizonB: take(N * N * 4), slope: take(N * N * 4) };
}

// ---- three.js side ---------------------------------------------------------------------------------

function dataTexture(data, N, format, mips) {
  const t = new THREE.DataTexture(data, N, N, format, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  if (mips) { t.mipmaps = mips.map((d, k) => ({ data: d, width: N >> k, height: N >> k })); t.minFilter = THREE.LinearMipmapNearestFilter; t.generateMipmaps = false; }
  else { t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; }
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** A baked height map as textures. Make one with `bakeHeightMap` or `loadBake`; share it between materials. */
export class PomBake {
  constructor(data) {
    this.data = data;
    this.size = data.size; this.lodMax = data.lodMax; this.slopeRef = data.slopeRef; this.horizonMax = data.horizonMax;
    this.coneTexture = dataTexture(data.cone[0], data.size, THREE.RGFormat, data.cone);       // r = height, g = cone; mip k = cone map of LOD k
    this.horizonTextureA = dataTexture(data.horizonA, data.size, THREE.RGBAFormat);           // horizon slope, azimuths 0-3
    this.horizonTextureB = dataTexture(data.horizonB, data.size, THREE.RGBAFormat);           // azimuths 4-7
    this.slopeTexture = dataTexture(data.slope, data.size, THREE.RGBAFormat);
    // max pyramid for the max-mip tracer, derived here (cheap) rather than saved: level 0 cell (i, j) = highest of the
    // four texels (i..i+1, j..j+1), each further level = highest of its four children, down to 1 x 1
    const N = data.size, m = N - 1, h = data.cone[0], l0 = new Uint8Array(N * N), levels = [l0];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const i1 = (i + 1) & m, j1 = ((j + 1) & m) * N;
      l0[j * N + i] = Math.max(h[(j * N + i) * 2], h[(j * N + i1) * 2], h[(j1 + i) * 2], h[(j1 + i1) * 2]);
    }
    for (let S = N >> 1; S >= 1; S >>= 1) {
      const a = levels[levels.length - 1], P = S * 2, b = new Uint8Array(S * S);
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) b[j * S + i] = Math.max(a[2 * j * P + 2 * i], a[2 * j * P + 2 * i + 1], a[(2 * j + 1) * P + 2 * i], a[(2 * j + 1) * P + 2 * i + 1]);
      levels.push(b);
    }
    this.maxTexture = dataTexture(l0, N, THREE.RedFormat, levels);
    this.maxTexture.magFilter = THREE.NearestFilter; this.maxTexture.minFilter = THREE.NearestMipmapNearestFilter;
  }
  dispose() { for (const t of [this.coneTexture, this.horizonTextureA, this.horizonTextureB, this.slopeTexture, this.maxTexture]) t.dispose(); }
}

// image / url / raw data -> Float32Array heights, row 0 = v 0
async function readHeights(source, size, channel, invert) {
  if (source?.isTexture) {                       // a THREE.Texture: wait for its image if a loader is still fetching it
    for (let i = 0; !(source.image && (source.image.data || source.image.width)); i++) {
      if (i > 600) throw new Error('poppom: the height map texture never got an image');
      await new Promise((r) => setTimeout(r, 50));
    }
    const im = source.image;
    if (im.data) {                               // DataTexture: channel `channel` of a square image
      if (im.width !== im.height) throw new Error('poppom: a data height map must be square');
      const n = im.width * im.height, ch = im.data.length / n, k = im.data instanceof Float32Array ? 1 : 1 / 255, d = new Float32Array(n);
      for (let i = 0; i < n; i++) d[i] = im.data[i * ch + Math.min(channel, ch - 1)] * k;
      source = { data: d, size: im.width };
    } else source = im;
  }
  if (source?.data && source.size && !(source instanceof (globalThis.ImageData || class {}))) {
    const N = source.size, out = source.data instanceof Float32Array ? source.data : Float32Array.from(source.data, (v) => v / 255);
    return { height: invert ? out.map((v) => 1 - v) : out, N };
  }
  let img = source;
  if (typeof source === 'string') img = await createImageBitmap(await (await fetch(source)).blob());
  const N = size || 2 ** Math.round(Math.log2(Math.min(2048, Math.max(64, img.width || 512))));
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(N, N) : Object.assign(document.createElement('canvas'), { width: N, height: N });
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (img instanceof (globalThis.ImageData || class {})) {
    const tmp = new OffscreenCanvas(img.width, img.height); tmp.getContext('2d').putImageData(img, 0, 0); img = tmp;
  }
  ctx.drawImage(img, 0, 0, N, N);
  const px = ctx.getImageData(0, 0, N, N).data, height = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const v = px[((N - 1 - j) * N + i) * 4 + channel] / 255; height[j * N + i] = invert ? 1 - v : v; }
  return { height, N };
}

/**
 * Bake a height map (white = high). Takes about a second at 512 x 512 on the main thread, more for larger maps:
 * do it once and save the result with `serializeBake`, or run `bakeHeightData` in a worker.
 * @param source  url, image, ImageBitmap, canvas, ImageData, or { data: Float32Array | Uint8Array, size }
 * @param options { size?: number (power of two; default: the image's, up to 2048), channel?: 0-3, invert?: boolean, onProgress?: (0..1) => void }
 */
export async function bakeHeightMap(source, { size, channel = 0, invert = false, onProgress } = {}) {
  const { height, N } = await readHeights(source, size, channel, invert);
  return new PomBake(bakeHeightData(height, N, { onProgress }));
}

/** Load a bake saved with `serializeBake` (url or ArrayBuffer). */
export async function loadBake(source) {
  const buffer = typeof source === 'string' ? await (await fetch(source)).arrayBuffer() : source;
  return new PomBake(deserializeBake(buffer));
}

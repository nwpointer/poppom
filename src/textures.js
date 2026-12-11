// Texture sources: user-provided images (public/textures or file pickers) or the procedural cobblestone fallback.
import { proceduralCobble, proceduralHard, normalFromHeight } from './procedural.js';
export const PROCEDURALS = { cobble: 'procedural cobblestone', cobble4: 'procedural cobblestone, symmetric border (no seams on cube / sphere)', hard: 'procedural hard case (pillars, thin walls, terraces, blocks)' };
export { normalFromHeight };

const NAMES = {
  height: ['height', 'displacement', 'disp'],
  albedo: ['albedo', 'diffuse', 'basecolor', 'color'],
  normal: ['normal', 'nor'],
};
const EXTS = ['png', 'jpg', 'jpeg', 'webp'];

async function probe(url) {
  try {
    const r = await fetch(url);
    return r.ok && (r.headers.get('content-type') || '').startsWith('image/') ? url : null;
  } catch { return null; }
}

// Looks in /textures for height|displacement|disp, albedo|diffuse|basecolor|color, normal|nor (.png/.jpg/.webp)
export async function probePublicTextures() {
  const found = {};
  for (const kind of Object.keys(NAMES)) {
    for (const n of NAMES[kind]) {
      for (const e of EXTS) {
        const u = await probe(`/textures/${n}.${e}`);
        if (u) { found[kind] = u; break; }
      }
      if (found[kind]) break;
    }
  }
  return found;
}

async function fetchBitmap(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}
function toImageData(bmp, w = bmp.width, h = bmp.height) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}
function flipRows(data, w, h) {          // image rows are top-down; we store v-up
  const out = new Uint8Array(w * h * 4), rb = w * 4;
  for (let j = 0; j < h; j++) out.set(data.subarray((h - 1 - j) * rb, (h - j) * rb), j * rb);
  return out;
}

// urls: { height?, albedo?, normal? }. Height is resampled to N x N (power of two).
export async function loadSource({ N, urls = {}, invert = false, channel = 0, flipNormalY = false, procedural = 'cobble' }) {
  let height, albedo, normal = null, name = PROCEDURALS[procedural] || PROCEDURALS.cobble;
  if (urls.height) {
    const bmp = await fetchBitmap(urls.height);
    const d = flipRows(toImageData(bmp, N, N).data, N, N);
    height = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) { const v = d[i * 4 + channel] / 255; height[i] = invert ? 1 - v : v; }
    name = 'user height';
  }
  if (urls.albedo) {
    const bmp = await fetchBitmap(urls.albedo);
    albedo = { w: bmp.width, h: bmp.height, data: flipRows(toImageData(bmp).data, bmp.width, bmp.height) };
  }
  if (urls.normal) {
    const bmp = await fetchBitmap(urls.normal);
    const data = flipRows(toImageData(bmp).data, bmp.width, bmp.height);
    if (flipNormalY) for (let i = 1; i < data.length; i += 4) data[i] = 255 - data[i];
    normal = { w: bmp.width, h: bmp.height, data };
  }
  if (!height || !albedo) {
    const p = procedural === 'hard' ? proceduralHard(N) : proceduralCobble(N, { sym4: procedural === 'cobble4' });
    if (!height) height = p.height;
    if (!albedo) albedo = { w: N, h: N, data: p.albedo };
  }
  return { N, height, albedo, normal, name };
}

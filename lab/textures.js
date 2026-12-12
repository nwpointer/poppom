// Texture sources: user-provided images (public/textures or file pickers) or the procedural cobblestone fallback.
import { BAKE_VERSION } from './cpuAccel.js';
import { proceduralCobble, PROCEDURAL_GEN, normalFromHeight } from './procedural.js';
export const PROCEDURALS = { cobble: 'procedural cobblestone', cobble4: 'procedural cobblestone, symmetric border (no seams on cube / sphere)', cobble6: 'procedural cobblestone, six different faces that fit together (cube / sphere)', cobbleCyl: 'procedural cobblestone, side and caps that fit together (cylinder)', hard: 'procedural hard case (pillars, thin walls, terraces, blocks)' };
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
        const u = await probe(`${import.meta.env.BASE_URL}textures/${n}.${e}`);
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
// A bake saved by scripts/bake.mjs (npm run bake) in public/baked: the texture itself plus its slow acceleration
// data (cone maps of the large levels, horizon map), gzipped. Returns null when there is none or it is out of date.
async function loadBaked(procedural, N) {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}baked/${procedural}-${N}.pombake`);
    if (!r.ok || !r.body) return null;
    const raw = await r.arrayBuffer(), magic = new Uint8Array(raw, 0, 2);
    if (magic[0] !== 0x1f || magic[1] !== 0x8b) return null;        // a dev server answers a missing file with its page
    const buf = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const hl = new Uint32Array(buf, 0, 1)[0], head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    if (head.version !== BAKE_VERSION || head.procedural !== procedural) return null;
    const A = {}, types = { f32: Float32Array, u16: Uint16Array, u8: Uint8Array };
    for (const a of head.arrays) A[a.name] = new types[a.type](buf, head.base + a.offset, a.length);
    const M = head.N, cone = [], eps = [];
    for (let k = 0; A[`cone${k}`]; k++) { cone.push(A[`cone${k}`]); eps.push(A[`eps${k}`]); }
    return { N: M, height: A.height, albedo: { w: M, h: M, data: A.albedo }, atlas: PROCEDURAL_GEN[procedural].atlas,
      pre: { coneRadius: head.coneRadius, coneEps: head.coneEps, reach: head.reach, cone, eps, horA: A.horA, horB: A.horB } };
  } catch { return null; }
}
export async function loadSource({ N, urls = {}, invert = false, channel = 0, flipNormalY = false, procedural = 'cobble' }) {
  let height, albedo, normal = null, name = PROCEDURALS[procedural] || PROCEDURALS.cobble;
  let atlas = null;                                    // set when the texture holds one cell per cube face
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
    const gen = PROCEDURAL_GEN[procedural] || PROCEDURAL_GEN.cobble, own = !height;
    if (own) {                                           // the whole texture is built in: a saved bake makes it instant
      const baked = !albedo && !invert ? await loadBaked(procedural, N) : null;
      if (baked) return { ...baked, normal, name };
      N *= gen.mult; atlas = gen.atlas;
    }
    const p = own ? gen.make(N) : proceduralCobble(N);
    if (!height) height = p.height;
    if (!albedo) albedo = { w: N, h: N, data: p.albedo };
  }
  return { N, height, albedo, normal, name, atlas };
}

// Pre-bake the built-in textures so the app loads them without generating or baking anything:
//   npm run bake                      all of them, at the app's default resolution (512)
//   node scripts/bake.mjs cobble6     just some       [--N 1024] other base resolution(s), comma separated
// Each file public/baked/<texture>-<N>.pombake is gzip( uint32 header length, header JSON, arrays ): the height map,
// the albedo, and the slow acceleration data in the form the app stores it (cone ratio as half floats and the
// noise-tolerant cone as its 8-bit code for every level of 128 texels or more, the 8-azimuth horizon map).
// The app (loadBaked in lab/textures.js) uses a file only if its version and bake settings match, and otherwise
// bakes live as before. Re-run after changing a generator or a bake, and raise BAKE_VERSION in lab/cpuAccel.js.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PROCEDURAL_GEN } from '../lab/procedural.js';
import { buildCone, buildHorizon, heightLods, coneEnc8, coneRadiusAt, BAKE_VERSION } from '../lab/cpuAccel.js';
import { toHalf, fromHalf } from '../lab/halfFloat.js';

const args = process.argv.slice(2), ni = args.indexOf('--N');
const Ns = ni >= 0 ? args.splice(ni, 2)[1].split(',').map(Number) : [512];
const names = args.length ? args : Object.keys(PROCEDURAL_GEN);
const CONE_RADIUS = 16, CONE_EPS = 0.04;                      // the app's defaults (state.coneRadius, coneEps)
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'baked');
fs.mkdirSync(outDir, { recursive: true });

for (const name of names) for (const baseN of Ns) {
  const gen = PROCEDURAL_GEN[name];
  if (!gen) { console.error(`unknown texture ${name}`); process.exit(1); }
  const t0 = performance.now(), N = baseN * gen.mult, src = gen.make(N);
  const { hs } = heightLods(src.height, N, toHalf, fromHalf);
  const reach = gen.atlas ? Math.round(gen.atlas.margin * N) : N / 4;
  const arrays = [['height', 'f32', src.height], ['albedo', 'u8', src.albedo]];
  hs.forEach((hk, k) => {
    const M = N >> k;
    if (M < 128) return;
    const cone = buildCone(hk, M, coneRadiusAt(CONE_RADIUS, M), null, CONE_EPS);
    arrays.push([`cone${k}`, 'u16', Uint16Array.from(cone, toHalf)], [`eps${k}`, 'u8', Uint8Array.from(cone.eps, coneEnc8)]);
  });
  const hor = buildHorizon(hs[0], N, reach);
  arrays.push(['horA', 'u8', hor.a], ['horB', 'u8', hor.b]);
  let offset = 0;
  const list = arrays.map(([n, type, a]) => { const e = { name: n, type, length: a.length, offset }; offset += Math.ceil(a.byteLength / 8) * 8; return e; });
  const head = { version: BAKE_VERSION, procedural: name, N, coneRadius: CONE_RADIUS, coneEps: CONE_EPS, reach, arrays: list };
  let json = JSON.stringify({ ...head, base: 0 });
  const base = Math.ceil((4 + json.length + 16) / 8) * 8;      // room for the base value itself
  json = JSON.stringify({ ...head, base });
  const buf = Buffer.alloc(base + offset);
  buf.writeUInt32LE(json.length, 0); buf.write(json, 4, 'latin1');
  arrays.forEach(([, , a], i) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).copy(buf, base + list[i].offset));
  const gz = zlib.gzipSync(buf, { level: 6 }), file = path.join(outDir, `${name}-${baseN}.pombake`);
  fs.writeFileSync(file, gz);
  console.log(`${name}-${baseN}: ${N}², ${(buf.length / 2 ** 20).toFixed(0)} MiB -> ${(gz.length / 2 ** 20).toFixed(1)} MiB gzipped, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

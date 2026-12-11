#!/usr/bin/env node
// CLI benchmark: serves the lab with Vite, opens it in headless Chrome (real GPU, WebGPU) and measures every
// intersection method on its own at a fixed resolution.
//   bun run bench [--width 2880] [--height 1864] [--frames 30] [--repeat 1] [--threshold 0.5]
//                 [--modes linear,maxmip] [--json] [--headed] [--timing]
//                 [--cone-steps 24] [--cone-eps 0.04] [--motion 0.02]   (cone step limit; bump height the cone bake
//                 ignores; metres of camera travel per frame for @temporal modes)
//                 a mode id may carry OPT switches for the optimised variants, e.g. maxmip-opt@plane+patch or
//                 cone-opt@tol (see OPT in src/pom.js); plain ids use the defaults. Compare variants within ONE run: runs differ.
//                 [--textures cobble,hard] (built-in procedurals; default both)
//                 [--scene horizon|orbit] [--tiles 64] [--gt-segs <per tile, default = height res>] [--shots <dir>]
// horizon (default) = stress scene: a tiles x tiles plane filling the frame out to the horizon, ground-truth mesh at
// full height-map density (instanced per tile, frustum-culled, no LOD). orbit = the lab's four close-up cameras.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def; };
const cfg = {
  width: +opt('width', 2880), height: +opt('height', 1864),
  frames: +opt('frames', 30), repeat: +opt('repeat', 1), threshold: +opt('threshold', 0.5),
  modes: opt('modes', null)?.split(','),
  lodBias: opt('lod-bias', null) == null ? null : +opt('lod-bias', 0),
  conv: +opt('conv', 12),      // frames of history reuse before the accuracy frame (temporal modes)
  tempMargin: opt('temp-margin', null) == null ? null : +opt('temp-margin', 2),   // quarter-pixels above last hit
  set: Object.fromEntries((opt('set', '') || '').split(',').filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, +v]; })),   // shader uniforms, e.g. --set farEnd=5,farLod=3
  ballast: +opt('ballast', 0),   // ms of fixed GPU load added to every timed frame; ms then = cost on top of it (no CPU floor)
  shadow: flag('shadow'),   // horizon-map self-shadow (off by default in the CLI, on in the app)
  shape: opt('shape', null), wrap: flag('wrap'),   // --shape cube|cylinder --scene orbit [--wrap]: timing only
  motion: +opt('motion', 0),   // metres of camera travel per frame for temporal modes
  coneSteps: opt('cone-steps', null) == null ? null : +opt('cone-steps', 24),
  scene: opt('scene', 'horizon'), tiles: +opt('tiles', 64), gtSegs: +opt('gt-segs', 0) || null, shots: !!opt('shots', null),
};
const chrome = process.env.CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
if (!chrome) { console.error('No Chrome found. Set CHROME_PATH to a Chromium-based browser.'); process.exit(1); }

const T0 = Date.now();
const log = (s) => { if (!flag('json')) process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`); };
const server = await createServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const { port } = server.httpServer.address();
const browser = await puppeteer.launch({
  executablePath: chrome, headless: !flag('headed'),
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=metal', '--disable-background-timer-throttling',
    '--enable-webgpu-developer-features', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1280,800'],
});
let code = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => log('page error: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) log('console error: ' + m.text().split('\n')[0]); });
  const textures = opt('textures', 'cobble,hard').split(',');
  const needRelaxed = (cfg.modes || []).some((id) => /@.*relaxed/.test(id));   // the relaxed cone bake is opt-in (slow)
  const useTs = !flag('wall');   // GPU timestamp queries are the default timing; --wall = wall-clock bursts only
  await page.goto(`http://127.0.0.1:${port}/?${useTs ? 'ts&' : ''}procedural=${textures[0]}${needRelaxed ? '&relaxed=1' : ''}${opt('cone-eps', null) ? `&coneEps=${+opt('cone-eps', 0)}` : ''}${opt('aniso', null) ? `&aniso=${+opt('aniso', 16)}` : ''}`);
  log('loading textures and baking acceleration data…');
  try {
    await page.waitForFunction('window.pompomReady === true', { timeout: 120000 });
  } catch {
    throw new Error('lab did not start: ' + await page.evaluate(() => document.getElementById('hud')?.textContent || 'no status'));
  }
  if (opt('bands', null)) {
    // --bands 2.3,3,4,6,...: cost of POM (4b) and of the LOD mesh at each quad size, measured separately in rings of
    // horizontal distance from the camera, per camera. Everything outside the ring is discarded; an all-discarded
    // run is subtracted, and mesh blocks that straddle the ring are counted by their share inside it.
    const edges = opt('bands').split(',').map(Number), quads = opt('quads', '1,2,3,4,6,8').split(',').map(Number);
    const POM = opt('pom', 'cone-opt@lod+lodMinor+compact+filt+filtMul') + '+band';   // --pom: the POM variant to measure
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const call = (modes, set, texture) => page.evaluate((c) => window.pompomBench(c), { ...cfg, ballast: +opt('ballast', 3), modes, set: { ...cfg.set, ...set }, texture });
    for (const texture of textures) {
      const empty = await call(['normal@band', POM, 'clip@band'], { bandLo: 1e6, bandHi: 2e6 }, texture);
      const T = (r) => (r.gpu && r.gpu.length ? r.gpu : r.ms.map((m, i) => m - r.ballast[i]));   // GPU pass time, else time on top of the ballast
      const e = Object.fromEntries(empty.rows.map((r) => [r.id, T(r)]));
      const nCam = empty.cameras.length, px = cfg.width * cfg.height;
      log('all-discarded baseline, ms per camera: ' + Object.entries(e).map(([k, v]) => `${k.split('@')[0]} ${v.map((x) => x.toFixed(3)).join(' / ')}`).join('; '));
      const out = empty.cameras.map(() => []);
      for (let b = 0; b + 1 < edges.length; b++) {
        const set = { bandLo: edges[b], bandHi: edges[b + 1] };
        log(`${texture}: band ${edges[b]}–${edges[b + 1]} m`);
        const p = await call(['normal@band', POM], set, texture);
        const rn = p.rows[0], rp = p.rows[1];
        const mesh = [];
        for (const q of quads) mesh.push((await call(['clip@band'], { ...set, cdPx: q }, texture)).rows[0]);
        for (let v = 0; v < nCam; v++) {
          const pixels = rn.coverage[v] * px;
          out[v].push({
            band: `${edges[b]}–${edges[b + 1]}`, pixels,
            pomMs: T(rp)[v] - e[POM][v], shadeMs: T(rn)[v] - e['normal@band'][v], iters: rp.iters[v],
            mesh: mesh.map((m) => { const drawn = Math.floor(m.triangles[v]), share = (m.triangles[v] - drawn) / 0.999; return { ms: (T(m)[v] - e['clip@band'][v]) * share, tris: drawn * share, rawMs: T(m)[v] - e['clip@band'][v], drawn }; }),
          });
        }
      }
      if (flag('json')) { console.log(JSON.stringify({ texture, cameras: empty.cameras, quads, bands: out }, null, 1)); continue; }
      for (let v = 0; v < nCam; v++) {
        console.log(`\n${texture}, camera ${empty.cameras[v]}, ${cfg.width} × ${cfg.height}. Cost of drawing each distance band, in ns per pixel of that band:`);
        const head = ['band (m)', 'pixels', 'POM steps', 'POM', '(shade)', ...quads.map((q) => `mesh ${q}px`), ...quads.map((q) => `tri/px ${q}px`)];
        const rows = out[v].map((r) => [r.band, (r.pixels / 1e3).toFixed(0) + 'k', r.iters.toFixed(1), (r.pomMs * 1e6 / r.pixels).toFixed(3), (r.shadeMs * 1e6 / r.pixels).toFixed(3),
          ...r.mesh.map((m) => (m.ms * 1e6 / r.pixels).toFixed(3)), ...r.mesh.map((m) => (m.tris / r.pixels).toFixed(2))]);
        const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
        for (const r of [head, ...rows]) console.log(r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  '));
        console.log('ns per mesh triangle: ' + quads.map((q, i) => { const t = out[v].reduce((a, r) => a + r.mesh[i].tris, 0), m = out[v].reduce((a, r) => a + r.mesh[i].ms, 0); return `${q}px ${(m * 1e6 / t).toFixed(3)}`; }).join(', '));
      }
    }
    await browser.close(); await server.close(); process.exit(0);
  }
  const all = [];
  for (const texture of textures) {
    log(`measuring ${texture} at ${cfg.width} × ${cfg.height}…`);
    const out = await page.evaluate((c) => window.pompomBench(c), { ...cfg, texture });

    if (flag('timing')) log(`  setup ${(out.setupMs / 1000).toFixed(1)}s; per method: ` + out.rows.map((r) => `${r.id} ${(r.wallMs / 1000).toFixed(1)}s`).join(', '));
    const shotDir = opt('shots', null);
    if (shotDir) {
      mkdirSync(resolve(shotDir), { recursive: true });
      for (const r of out.rows) if (r.shot) writeFileSync(join(resolve(shotDir), `${texture}-${r.id}.jpg`), Buffer.from(r.shot, 'base64'));
      log(`screenshots (first camera) written to ${resolve(shotDir)}`);
    }
    for (const r of out.rows) delete r.shot;
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    const base = out.rows.find((r) => r.id === 'normal');
    const baseMs = base ? mean(base.ms) : null;
    const rows = out.rows.map((r) => {
      const ms = mean(r.ms);
      return {
        id: r.id, label: r.label, ms, msWorst: Math.max(...r.ms), msOverBaseline: baseMs == null ? null : ms - baseMs,
        accuracyPct: r.accuracy.length ? 100 * mean(r.accuracy) : null,
        accuracyWorstPct: r.accuracy.length ? 100 * Math.min(...r.accuracy) : null,
        meanErrPx: r.meanErrPx.length ? mean(r.meanErrPx) : null,
        triangles: Math.max(...r.triangles),
      meanIters: r.iters.length ? mean(r.iters) : null,
        perCamera: { ms: r.ms, accuracy: r.accuracy, gpuMs: r.gpu },
        gpuMs: r.gpu && r.gpu.length ? mean(r.gpu) : null, tsDebug: r.tsDebug,
      };
    });
    if (flag('json')) {
      all.push({ texture, ...out, rows });
    } else {
      const f = (v, d, suf = '') => (v == null ? '–' : v.toFixed(d) + suf);
      const tri = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'k' : String(n));
      const table = [['method', ...(rows[0].gpuMs != null ? ['GPU ms'] : []), 'ms', 'worst ms', 'Δ vs normal', 'accuracy', 'worst cam', 'mean err px', 'iters/px', 'triangles'],
        ...rows.map((r) => [r.label, ...(rows[0].gpuMs != null ? [f(r.gpuMs, 3)] : []), f(r.ms, 3), f(r.msWorst, 3), f(r.msOverBaseline, 3), f(r.accuracyPct, 2, '%'), f(r.accuracyWorstPct, 2, '%'), f(r.meanErrPx, 3), f(r.meanIters, 1), tri(r.triangles)])];
      const w = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
      console.log(`\n${out.width} × ${out.height}, ${out.source}, GPU: ${out.gpu || 'unknown'}`);
      console.log(out.scene === 'horizon'
        ? `scene: horizon stress, ${out.tiles} × ${out.tiles} tiles of ${out.tileSize} m; ground-truth mesh ${out.gtTileSegs}² segments per tile, frustum-culled, no LOD`
        : `scene: orbit close-ups, ${out.tiles} × ${out.tiles} tiles (ground-truth mesh density is capped by the lab's "GT mesh max segs")`);
      console.log(`cache: ${out.cache ? `${out.cache.Nc}² × ${out.cache.K}² dirs` : 'not baked'}; ${out.frames} frames${out.repeat > 1 ? ` × ${out.repeat} stacked draws` : ''}; cameras: ${out.cameras.join(', ')}\n`);
      const cov = out.rows.find((r) => r.coverage.length)?.coverage;
      if (cov) console.log(`surface covers ${cov.map((c) => (100 * c).toFixed(0) + '%').join(' / ')} of the frame per camera\n`);
      for (const [i, r] of table.entries()) {
        console.log(r.map((c, j) => (j === 0 ? c.padEnd(w[j]) : c.padStart(w[j]))).join('  '));
        if (i === 0) console.log(w.map((n) => '-'.repeat(n)).join('  '));
      }
      console.log(`\nms = GPU time for one full-frame draw of that method alone, mean over cameras. Δ = cost above the normal-map baseline.`);
      console.log(`iters/px = mean loop iterations or texture taps per surface pixel (pixels that fade out count as 0).`);
    console.log(`accuracy = share of surface pixels whose hit is within ${out.threshold} px (on screen) of the reference tracer's hit.`);
    }
  }
  if (flag('json')) console.log(JSON.stringify(all, null, 2));
} catch (e) {
  console.error('bench failed: ' + e.message); code = 1;
} finally {
  await browser.close(); await server.close();
}
process.exit(code);

#!/usr/bin/env node
// CLI benchmark: serves the lab with Vite, opens it in headless Chrome (real GPU, WebGPU) and measures every
// intersection method on its own at a fixed resolution.
//   bun run bench [--width 2880] [--height 1864] [--frames 30] [--repeat 1] [--threshold 0.5]
//                 [--modes linear,maxmip] [--json] [--headed] [--timing]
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
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1280,800'],
});
let code = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => log('page error: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) log('console error: ' + m.text().split('\n')[0]); });
  const textures = opt('textures', 'cobble,hard').split(',');
  await page.goto(`http://127.0.0.1:${port}/?procedural=${textures[0]}`);
  log('loading textures and baking acceleration data…');
  try {
    await page.waitForFunction('window.pompomReady === true', { timeout: 120000 });
  } catch {
    throw new Error('lab did not start: ' + await page.evaluate(() => document.getElementById('hud')?.textContent || 'no status'));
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
        perCamera: { ms: r.ms, accuracy: r.accuracy },
      };
    });
    if (flag('json')) {
      all.push({ texture, ...out, rows });
    } else {
      const f = (v, d, suf = '') => (v == null ? '–' : v.toFixed(d) + suf);
      const tri = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'k' : String(n));
      const table = [['method', 'ms', 'worst ms', 'Δ vs normal', 'accuracy', 'worst cam', 'mean err px', 'triangles'],
        ...rows.map((r) => [r.label, f(r.ms, 3), f(r.msWorst, 3), f(r.msOverBaseline, 3), f(r.accuracyPct, 2, '%'), f(r.accuracyWorstPct, 2, '%'), f(r.meanErrPx, 3), tri(r.triangles)])];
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

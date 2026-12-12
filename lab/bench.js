// Benchmark: per mode, per camera, per resolution. Timing = wall clock around a GPU-synchronised burst of frames
// rendered to an offscreen target (optionally with `repeat` stacked draws so GPU time dominates CPU submit time).
// Quality = RMSE / PSNR of the final shaded image vs the dense displaced mesh.
import * as THREE from 'three/webgpu';
import { Fn, Loop, If, Break, float, vec4, sin, fract, uniform, screenCoordinate } from 'three/tsl';

let ballastLoops = 0;   // calibrated once per page so every run uses the same ballast

const RES = { '1080p': [1920, 1080], '1440p': [2560, 1440], '4K': [3840, 2160] };
export const CAMERAS = [
  { name: 'steep 70°', elev: 70, dist: 1.0 },
  { name: 'mid 40°', elev: 40, dist: 1.0 },
  { name: 'low 20°', elev: 20, dist: 1.0 },
  { name: 'grazing 10°', elev: 10, dist: 1.0 },
];

function compare(a, b, w, h) {
  // centre crop (avoids plane-edge silhouette differences between flat quad and displaced mesh)
  const x0 = (w * 0.2) | 0, x1 = (w * 0.8) | 0, y0 = (h * 0.2) | 0, y1 = (h * 0.8) | 0;
  let se = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) { const d = a[o + c] - b[o + c]; se += d * d; }
    n += 3;
  }
  const mse = se / n;
  return { rmse: Math.sqrt(mse), psnr: mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse) };
}

export async function runBenchmark(ctx, cfg) {
  const { renderer, scene, camera } = ctx;
  const device = renderer.backend.device;
  const { modes, resolutions, frames, warm, repeat, qualityRes, wQ, budgetMs, scoreRes } = cfg;
  const rts = new Map();
  const getRT = (w, h) => {
    const k = `${w}x${h}`;
    if (!rts.has(k)) rts.set(k, new THREE.RenderTarget(w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: true }));
    return rts.get(k);
  };
  const saved = { aspect: camera.aspect, auto: renderer.autoClear };
  const results = {};
  const [qw, qh] = qualityRes;
  renderer.autoClear = true;
  ctx.setRepeat(1);

  const frame = (rt) => { renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); };
  const aspect = (w, h) => { camera.aspect = w / h; camera.updateProjectionMatrix(); };

  // ground truth images
  ctx.log('capturing ground truth…');
  const gt = [];
  ctx.applyMode('geometry', 'shaded');
  aspect(qw, qh);
  for (const cam of CAMERAS) {
    ctx.setCamera(cam); frame(getRT(qw, qh));
    gt.push(new Uint8Array(await renderer.readRenderTargetPixelsAsync(getRT(qw, qh), 0, 0, qw, qh)));
  }

  for (const mode of modes) {
    ctx.log(`mode ${mode.id}: quality…`);
    const r = { id: mode.id, label: mode.label, quality: [], time: {} };
    ctx.applyMode(mode.id, 'shaded');
    aspect(qw, qh);
    for (let ci = 0; ci < CAMERAS.length; ci++) {
      ctx.setCamera(CAMERAS[ci]); frame(getRT(qw, qh));
      const px = new Uint8Array(await renderer.readRenderTargetPixelsAsync(getRT(qw, qh), 0, 0, qw, qh));
      r.quality.push(mode.id === 'geometry' ? { rmse: 0, psnr: 99 } : compare(px, gt[ci], qw, qh));
    }
    ctx.setRepeat(repeat);
    for (const rn of resolutions) {
      const [w, h] = RES[rn]; const rt = getRT(w, h); aspect(w, h);
      r.time[rn] = [];
      for (const cam of CAMERAS) {
        ctx.log(`mode ${mode.id}: ${rn} ${cam.name}`);
        ctx.setCamera(cam);
        for (let i = 0; i < warm; i++) frame(rt);
        await device.queue.onSubmittedWorkDone();
        const t0 = performance.now();
        for (let i = 0; i < frames; i++) frame(rt);
        await device.queue.onSubmittedWorkDone();
        r.time[rn].push((performance.now() - t0) / frames / repeat);
      }
    }
    ctx.setRepeat(1);
    results[mode.id] = r;
  }

  // scoring
  const base = results['normal'];
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const rows = [];
  for (const id of Object.keys(results)) {
    const r = results[id];
    const ms = {}; for (const rn of resolutions) ms[rn] = mean(r.time[rn]);
    const incMs = base ? Math.max(ms[scoreRes] - mean(base.time[scoreRes]), 0.005) : ms[scoreRes];
    const worstInc = base ? Math.max(Math.max(...r.time[scoreRes]) - Math.max(...base.time[scoreRes]), 0.005) : incMs;
    const psnrs = r.quality.map((q) => q.psnr);
    const psnrEff = 0.5 * mean(psnrs) + 0.5 * Math.min(...psnrs);
    const q = Math.min(Math.max((psnrEff - 18) / (42 - 18), 0), 1);
    const perf = Math.min(1, budgetMs / incMs);
    const score = Math.pow(Math.max(q, 1e-3), wQ) * Math.pow(perf, 1 - wQ);
    const scaling = resolutions.includes('1080p') && resolutions.includes('4K') ? ms['4K'] / ms['1080p'] : null;
    rows.push({ id, label: r.label, ms, incMs, worstInc, psnrMean: mean(psnrs), psnrMin: Math.min(...psnrs), q, perf, score, scaling, isGT: id === 'geometry', isBase: id === 'normal' });
  }
  rows.sort((a, b) => b.score - a.score);
  renderer.setRenderTarget(null);
  camera.aspect = saved.aspect; camera.updateProjectionMatrix(); renderer.autoClear = saved.auto;
  for (const rt of rts.values()) rt.dispose();
  return { rows, raw: results };
}

export function renderTable(el, out, cfg) {
  const f = (v, d = 2) => (v == null ? '–' : v.toFixed(d));
  const h = cfg.resolutions.map((r) => `<th>${r} ms</th>`).join('');
  const body = out.rows.map((r) => {
    const rank = r.isGT || r.isBase ? '' : '';
    const cells = cfg.resolutions.map((rn) => `<td>${f(r.ms[rn])}</td>`).join('');
    const tag = r.isGT ? ' (truth)' : r.isBase ? ' (baseline)' : '';
    return `<tr><td>${r.label}${tag}</td>${cells}<td>${f(r.incMs)}</td><td>${f(r.psnrMean, 1)}</td><td>${f(r.psnrMin, 1)}</td><td>${f(r.scaling, 2)}×</td><td>${f(r.score, 3)}</td></tr>`;
  }).join('');
  el.style.display = 'block';
  el.innerHTML = `<b>Benchmark</b> (score = quality^w · perf^(1-w); incremental ms vs normal-map baseline at ${cfg.scoreRes}; budget ${cfg.budgetMs} ms; w=${cfg.wQ})
  <table><tr><th>mode</th>${h}<th>inc ms</th><th>PSNR mean</th><th>PSNR min</th><th>${'1080p→4K'}</th><th>score</th></tr>${body}</table>
  <small>Rows sorted by score. GT row = dense mesh (cost reference). Raw JSON is in the console: <code>window.lastBench</code>.</small>`;
}

// ---- CLI benchmark (scripts/bench.mjs) -----------------------------------------------------------
// Each mode alone, full frame at width x height. Time = GPU-synchronised burst, ms per draw. Accuracy = share of
// plane pixels whose hit lands within `threshold` screen pixels of the reference tracer's hit (debug view 'errpx').
// ctx.views = [{ name }], ctx.setView(i) positions the camera (after the aspect is set, so culling sees it).
export async function runIsolated(ctx, { modes, width, height, frames = 30, warm = 6, repeat = 1, threshold = 0.5, shots = false, motion = 0, conv = 12, tempMargin = null, ballast = 0 }) {
  const { renderer, scene, camera, U } = ctx;
  const device = renderer.backend.device;
  const rt = new THREE.RenderTarget(width, height, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: true });
  const saved = { aspect: camera.aspect, auto: renderer.autoClear, thr: U.accThrPx.value };
  renderer.autoClear = true;
  U.accThrPx.value = threshold;
  if (tempMargin != null && U.tempMargin) U.tempMargin.value = tempMargin;
  camera.aspect = width / height; camera.updateProjectionMatrix();
  // modes tagged temporal / f16 render to a pair of RGBA16F targets used alternately: alpha carries the hit depth
  // and the previous target is bound as the history texture (see OPT.temporal)
  const f16 = [0, 1].map(() => new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true }));
  for (const r of f16) { r.texture.minFilter = r.texture.magFilter = THREE.NearestFilter; r.texture.generateMipmaps = false; }
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;   // "no history"
  let flip = 0, useF16 = false, fresh = true, tick = 0;
  // `motion` (metres per frame): temporal modes are measured with the camera translating, so their history is
  // always one step stale. offsetCam(k) puts the camera k steps short of the view position.
  const base = new THREE.Vector3(), dir = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
  const offsetCam = (k) => { camera.position.copy(base).addScaledVector(dir, -k * motion); camera.updateMatrixWorld(); };
  const frame8 = () => { renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); };
  const frame = () => {
    if (!useF16) return frame8();
    if (U.frame) U.frame.value = ++tick;
    if (motion) offsetCam(Math.abs((tick % 40) - 20));        // timing: sweep back and forth, one step per frame
    ctx.setHistory(fresh ? blank : f16[1 - flip].texture); fresh = false;
    renderer.setRenderTarget(f16[flip]); renderer.render(scene, camera); renderer.setRenderTarget(null);
    flip = 1 - flip;
    // the frame just drawn is the next one's history: remember its view-projection for reprojection
    if (U.prevVP) U.prevVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  };
  // Timestamp queries (page loaded with ?ts, Chrome started with --enable-webgpu-developer-features): the GPU's own
  // begin-to-end time of each render pass. No CPU-side floor. Frames are submitted one at a time in this mode so
  // passes cannot overlap on the GPU.
  const ts = !!renderer.backend.trackTimestamp;
  const ballastCtx = new Set();
  // Wall-clock per frame is max(CPU submit time, GPU time): a draw lighter than the CPU side (~0.15-0.25 ms) reads
  // as the floor. `ballast` (ms) adds a fixed heavy full-screen pass to every timed frame so the GPU is always the
  // bottleneck and a light draw adds its true cost; compare against a run that differs only in the light draw.
  const ballastOn = ballast > 0;
  let drawBallast = () => {}, timeBallast = async () => 0;
  if (ballastOn) {
    const bRT = new THREE.RenderTarget(width, height, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false });
    const loops = uniform(ballastLoops || 64);
    const bMat = new THREE.MeshBasicNodeMaterial();
    bMat.fragmentNode = Fn(() => {
      const a = float(0).toVar();
      Loop(4096, ({ i }) => { If(float(i).greaterThanEqual(loops), () => { Break(); }); a.addAssign(sin(a.add(screenCoordinate.x).add(float(i)))); });
      return vec4(fract(a), 0, 0, 1);
    })();
    const bScene = new THREE.Scene(), bCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bMat); quad.frustumCulled = false; bScene.add(quad);
    drawBallast = () => { renderer.setRenderTarget(bRT); renderer.render(bScene, bCam); renderer.setRenderTarget(null); };
    const timeIt = async (n) => { const t0 = performance.now(); for (let i = 0; i < n; i++) drawBallast(); await device.queue.onSubmittedWorkDone(); return (performance.now() - t0) / n; };
    timeBallast = timeIt;
    await timeIt(4);
    if (!ballastLoops) for (let k = 0; k < 6; k++) { const t = await timeIt(12); if (Math.abs(t - ballast) < 0.1 * ballast) break; loops.value = Math.max(4, Math.min(4096, Math.round(loops.value * ballast / Math.max(t, 0.05)))); }
    ballastLoops = loops.value;
    if (ts) {                                     // learn which render-context ids belong to the ballast pass
      await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
      for (let i = 0; i < 3; i++) { drawBallast(); await device.queue.onSubmittedWorkDone(); }
      await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
      for (const k of renderer.backend.timestampQueryPool.render.timestamps.keys()) ballastCtx.add(k.split(':')[2]);
    }
  }
  let lastGpu = null, tsDebug = '';
  const burst = async (n) => {
    if (ts) await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { if (ballastOn) drawBallast(); frame(); if (ts) await device.queue.onSubmittedWorkDone(); }
    await device.queue.onSubmittedWorkDone();
    const wall = (performance.now() - t0) / n;
    if (ts) {
      // three's resolve returns only the last frame's total; the per-pass durations are in the pool's map. Take the
      // median over the passes of this burst (ballast passes excluded by running timestamp bursts without ballast).
      await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
      // keep the measured pass only: the ballast pass (which just keeps the GPU from idling down) has its own
      // render-context id, the third field of the query's uid. An empty pass can return garbage: drop those.
      const d = [...renderer.backend.timestampQueryPool.render.timestamps].filter(([k, v]) => !ballastCtx.has(k.split(':')[2]) && v >= 0 && v < 1e4)
        .map(([, v]) => v).sort((a, b) => a - b);
      lastGpu = d.length ? d[d.length >> 1] : 0;
      tsDebug = JSON.stringify({ passes: d.length, min: d[0], max: d[d.length - 1] });
    }
    return wall;
  };
  const rows = [];
  for (const mode of modes) {
    const tMode = performance.now();
    const isGT = mode.id === 'geometry' || mode.id.split('@')[0] === 'clip';   // pure meshes: no POM hit to score
    const wantF16 = /@.*(temporal|f16)/.test(mode.id);
    const row = { id: mode.id, label: mode.label, ms: [], accuracy: [], meanErrPx: [], coverage: [], triangles: [], iters: [], gpu: [], ballast: [], shot: null };
    for (let vi = 0; vi < ctx.views.length; vi++) {
      ctx.log(`bench ${mode.id}: ${ctx.views[vi].name}`);
      ctx.setView(vi);
      base.copy(camera.position); fresh = true;                  // never reuse another view's or mode's history
      // accuracy
      if (!isGT) {
        ctx.setRepeat(1);
        if (wantF16) {                                         // let the history converge, then leave it bound
          useF16 = true; ctx.applyMode(mode.id, 'shaded');
          const nConv = conv;                                  // frames of history reuse before measuring
          for (let i = 0; i < nConv; i++) {
            tick = motion ? 20 + (nConv - i) : tick;             // ends one step short of the view position
            frame();
          }
          if (motion) offsetCam(0);
          if (U.frame) U.frame.value = ++tick;
          ctx.setHistory(f16[1 - flip].texture);
        }
        useF16 = false;
        ctx.applyMode(mode.id, 'errpx');
        frame();
        const px = new Uint8Array(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, width, height));
        let n = 0, good = 0, err = 0, its = 0;
        for (let o = 0; o < px.length; o += 4) {
          if (px[o + 2] < 128) continue;
          n++; if (px[o + 1] >= 128) good++; err += px[o]; its += px[o + 3];
        }
        row.accuracy.push(n ? good / n : 1); row.meanErrPx.push(n ? (err / n) * (8 / 255) : 0); row.coverage.push(n / (width * height));
        row.iters.push(n ? (its / n) * (128 / 255) : 0);
      }
      // time. Slow modes (the dense mesh can be hundreds of ms) get fewer frames so a run stays bounded.
      ctx.applyMode(mode.id, 'shaded');
      ctx.setRepeat(repeat);
      useF16 = wantF16;
      frame(); await device.queue.onSubmittedWorkDone();           // pipeline compile + first use
      const probe = await burst(2);
      const n = Math.max(4, Math.min(frames, Math.floor(400 / Math.max(probe, 0.01))));   // ~0.4 s of timed frames at most
      await burst(Math.max(1, Math.min(warm, Math.floor(n / 4))));
      if (ballastOn && !ts) {
        // paired rounds: ballast alone, ballast + this draw, ballast alone; the median difference is the draw's cost
        const m = Math.max(8, Math.round(n / 3)), d = [];
        for (let k = 0; k < 9; k++) { const b0 = await timeBallast(m), t = await burst(m), b1 = await timeBallast(m); d.push(t - (b0 + b1) / 2); }
        d.sort((a, b) => a - b);
        row.ms.push(d[4]); row.ballast.push(0);
      } else if (ts) {
        // the GPU sometimes runs a burst at a lower clock after idling: take the fastest of five bursts
        let best = Infinity, wall = 0;
        for (let k = 0; k < 5; k++) { wall = await burst(Math.max(6, n >> 1)); if (lastGpu != null && lastGpu < best) best = lastGpu; }
        row.ms.push(wall / repeat); lastGpu = best;
      } else row.ms.push((await burst(n)) / repeat);
      if (lastGpu != null) { row.gpu.push(lastGpu / repeat); row.tsDebug = tsDebug; }
      row.triangles.push(ctx.triangles());
      ctx.setRepeat(1);
      useF16 = false;
      if (motion) offsetCam(0);
      if (shots && vi === 0) {
        frame();
        const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, width, height);
        const cv = new OffscreenCanvas(width, height);
        cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, width * height * 4), width, height), 0, 0);
        const buf = new Uint8Array(await (await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        row.shot = btoa(bin);
      }
    }
    row.wallMs = performance.now() - tMode;
    rows.push(row);
  }
  renderer.setRenderTarget(null);
  camera.aspect = saved.aspect; camera.updateProjectionMatrix(); renderer.autoClear = saved.auto; U.accThrPx.value = saved.thr;
  rt.dispose(); for (const r of f16) r.dispose();
  return { width, height, frames, repeat, threshold, cameras: ctx.views.map((c) => c.name), rows };
}

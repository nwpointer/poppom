import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'lil-gui';
import { U, MODES, DEBUGS, buildModeMaterial } from './pom.js';
import { loadSource, probePublicTextures, normalFromHeight, PROCEDURALS } from './textures.js';
import { makeResources, makeCacheTex, makeNormalTex, makeGrid, makeShape } from './resources.js';
import { runBenchmark, runIsolated, renderTable, CAMERAS } from './bench.js';
import AccelWorker from './worker.js?worker';

const $ = (id) => document.getElementById(id);
const hud = $('hud'), divider = $('divider'), lblA = $('lblA'), lblB = $('lblB'), benchEl = $('bench');
const useTS = new URLSearchParams(location.search).has('ts');

const state = {
  N: 512, procedural: 'cobble', shape: 'plane', silhouette: false, tiles: 2, tileSize: 1, scale: 0.05,
  invertHeight: false, flipNormalY: false, normalStrength: 1,
  modeA: 'reference', modeB: 'geometry', split: true, splitPos: 0.5, debug: 'shaded',
  gtMaxSegs: 1024, coneRadius: 16,
  Nc: 128, K: 8, maxAngle: 80,
  lightAz: 35, lightEl: 45,
  bench: { r1080: true, r1440: false, r4k: true, frames: 30, warm: 6, repeat: 4, wQ: 0.6, budgetMs: 1.5, scoreRes: '4K' },
  status: 'starting…',
};

async function main() {
  if (!navigator.gpu) { hud.textContent = 'WebGPU is not available in this browser.'; return; }
  const renderer = new THREE.WebGPURenderer({ antialias: false, trackTimestamp: useTS });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) { hud.textContent = 'Renderer fell back to WebGL2; this lab needs the WebGPU backend (storage buffers, array textures).'; return; }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x181c24);
  const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, -0.02, 0);
  controls.minDistance = 0.15; controls.maxDistance = 40;
  const setCamera = (c, az = 35) => {
    const e = THREE.MathUtils.degToRad(c.elev), a = THREE.MathUtils.degToRad(az);
    camera.position.set(Math.cos(e) * Math.cos(a) * c.dist, Math.sin(e) * c.dist - 0.02, Math.cos(e) * Math.sin(a) * c.dist);
    controls.target.set(0, -0.02, 0); camera.lookAt(controls.target); controls.update();
  };
  setCamera(CAMERAS[2]);

  // ---- worker + resources ------------------------------------------------------------------
  const worker = new AccelWorker();
  let nextId = 1; const pending = new Map();
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') setStatus(`${m.task} bake ${(m.value * 100) | 0}%`);
    else if (m.type === 'done') { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const callWorker = (msg) => new Promise((res) => { const id = nextId++; pending.set(id, res); worker.postMessage({ ...msg, id }); });

  let src = null, res = null, urls = {}, userNormal = false;
  const setStatus = (s) => { state.status = s; };
  const matCache = new Map();
  const invalidateMaterials = () => { for (const m of matCache.values()) m.dispose(); matCache.clear(); };
  const getMaterial = (mode, debug) => {
    const surf = state.shape === 'plane' ? 'plane' : 'mesh';
    const key = `${mode}|${mode === 'geometry' ? 'shaded' : debug}|${surf}|${state.silhouette}`;
    if (!matCache.has(key)) matCache.set(key, buildModeMaterial(mode, mode === 'geometry' ? 'shaded' : debug, res, surf, state.silhouette));
    return matCache.get(key);
  };

  const makeNormalImg = () => src.normal || {
    w: src.N, h: src.N,
    data: normalFromHeight(src.height, src.N, (state.scale * src.N / state.tileSize) * state.normalStrength),
  };

  async function reloadAll() {
    setStatus('loading textures…');
    src = await loadSource({ N: state.N, urls, procedural: state.procedural, invert: state.invertHeight, flipNormalY: state.flipNormalY });
    userNormal = !!src.normal;
    setStatus(`building acceleration data (${src.name}, ${src.N}²)…`);
    const accel = await callWorker({ task: 'accel', N: src.N, h: src.height, coneRadius: state.coneRadius });
    invalidateMaterials();
    res = makeResources(src, accel, makeNormalImg(), res);
    U.uvScale.value = 1 / state.tileSize; U.uvOffset.value = 0.5 / src.N;
    setStatus(`ready: ${src.name}, accel ${accel.ms.toFixed(0)} ms. Cache not baked.`);
  }

  async function bakeCache() {
    const Smax = Math.tan(THREE.MathUtils.degToRad(state.maxAngle)) * state.scale / state.tileSize;
    setStatus('baking directional cache…');
    const out = await callWorker({ task: 'cache', params: { Nc: state.Nc, K: state.K, Smax } });
    res.cacheTex.dispose();
    res.cacheTex = makeCacheTex(out.data, state.Nc, state.K * state.K);
    res.startTex.dispose();
    res.startTex = makeCacheTex(out.start, state.Nc, (state.K - 1) * (state.K - 1));
    U.cacheNc.value = state.Nc;
    res.cacheInfo = { Nc: state.Nc, K: state.K, Smax, scale: state.scale, ms: out.ms };
    U.cacheK.value = state.K; U.cacheSmax.value = Smax;
    invalidateMaterials();
    const mib = (out.data.byteLength / 1048576).toFixed(2);
    const startMib = (out.start.byteLength / 1048576).toFixed(2);
    setStatus(`cache baked: ${state.Nc}² × ${state.K * state.K} dirs = ${mib} MiB in ${(out.ms / 1000).toFixed(1)} s + start bounds ${startMib} MiB in ${(out.startMs / 1000).toFixed(1)} s (valid for scale ${state.scale} m)`);
  }

  async function onScaleChanged() {
    U.scale.value = state.scale;
    if (!userNormal) { // generated normal map depends on physical slope
      res.normalTex.dispose();
      invalidateMaterials();
      res.normalTex = makeNormalTex(makeNormalImg());
    }
    if (res.cacheInfo) setStatus('displacement scale changed: directional cache is stale, re-bake it');
  }

  // ---- meshes --------------------------------------------------------------------------------
  const pomMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial());
  const gtMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial());
  pomMesh.frustumCulled = gtMesh.frustumCulled = false;
  scene.add(pomMesh, gtMesh);
  let extra = [];
  let gtBuiltFor = '';
  // Uncapped ground truth for the CLI stress scene: one tile meshed at full height-map density, instanced over the
  // whole plane and frustum-culled per tile on the CPU (no LOD), instead of one mesh with a capped segment count.
  let gtTiles = null, gtTileSegs = 0;
  function buildGtTiles(segs) {
    if (gtTiles) { scene.remove(gtTiles); gtTiles.geometry.dispose(); }
    gtTileSegs = segs;
    gtTiles = new THREE.InstancedMesh(makeGrid(state.tileSize, segs), new THREE.MeshBasicNodeMaterial(), state.tiles * state.tiles);
    gtTiles.frustumCulled = false; gtTiles.visible = false; gtTiles.count = 0;
    scene.add(gtTiles);
  }
  const _fr = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sp = new THREE.Sphere(), _im = new THREE.Matrix4();
  function cullGtTiles() {
    if (!gtTiles) return;
    camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    _fr.setFromProjectionMatrix(_pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    const T = state.tiles, ts = state.tileSize; let n = 0;
    _sp.radius = ts * Math.SQRT1_2 + state.scale;
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const x = (i - T / 2 + 0.5) * ts, z = (j - T / 2 + 0.5) * ts;
      _sp.center.set(x, -state.scale / 2, z);
      if (_fr.intersectsSphere(_sp)) gtTiles.setMatrixAt(n++, _im.makeTranslation(x, 0, z));
    }
    gtTiles.count = n; gtTiles.instanceMatrix.needsUpdate = true;
  }
  const planeSize = () => state.tiles * state.tileSize;
  const rebuildPlane = () => {
    pomMesh.geometry.dispose();
    pomMesh.geometry = state.shape === 'plane' ? makeGrid(planeSize(), 1) : makeShape(state.shape, state.tileSize);
    U.planeHalf.value = planeSize() / 2;
    gtBuiltFor = '';
  };
  function ensureGT() {
    const shaped = state.shape !== 'plane';
    const perTile = shaped ? Math.min(src.N, state.gtMaxSegs / 2) : Math.max(8, Math.min(src.N, Math.floor(state.gtMaxSegs / state.tiles)));
    const key = `${state.shape}|${state.tileSize}|${planeSize()}|${state.tiles * perTile}`;
    if (gtBuiltFor === key) return;
    gtMesh.geometry.dispose();
    gtMesh.geometry = shaped ? makeShape(state.shape, state.tileSize, perTile) : makeGrid(planeSize(), state.tiles * perTile);
    gtBuiltFor = key;
  }
  function applyMode(id, debug = state.debug) {
    const gt = id === 'geometry';
    if (gt) ensureGT();
    const mesh = gt ? (gtTiles || gtMesh) : pomMesh;
    mesh.material = getMaterial(id, debug);
    pomMesh.visible = !gt; gtMesh.visible = gt && !gtTiles;
    if (gtTiles) gtTiles.visible = gt;
    for (const e of extra) { e.material = mesh.material; e.geometry = mesh.geometry; e.visible = true; }
  }
  function setRepeat(n) {
    for (const e of extra) { scene.remove(e); }
    extra = [];
    for (let i = 1; i < n; i++) {
      const m = new THREE.Mesh(pomMesh.visible ? pomMesh.geometry : gtMesh.geometry, (pomMesh.visible ? pomMesh : gtMesh).material);
      m.frustumCulled = false; scene.add(m); extra.push(m);
    }
  }

  // ---- light ---------------------------------------------------------------------------------
  const updateLight = () => {
    const az = THREE.MathUtils.degToRad(state.lightAz), el = THREE.MathUtils.degToRad(state.lightEl);
    U.lightDir.value.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
  };
  updateLight();

  // ---- GUI -----------------------------------------------------------------------------------
  const modeOpts = Object.fromEntries(MODES.map((m) => [m.label, m.id]));
  const gui = new GUI({ title: 'POMPOM lab' });
  const pickFile = (kind) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
    i.onchange = async () => { urls[kind] = URL.createObjectURL(i.files[0]); await reloadAll(); };
    i.click();
  };
  const actions = {
    loadHeight: () => pickFile('height'), loadAlbedo: () => pickFile('albedo'), loadNormal: () => pickFile('normal'),
    useProcedural: async () => { urls = {}; await reloadAll(); },
    rebake: () => bakeCache(),
    runBench: async () => {
      const b = state.bench;
      const resolutions = [b.r1080 && '1080p', b.r1440 && '1440p', b.r4k && '4K'].filter(Boolean);
      const cfg = {
        modes: MODES.filter((m) => m.id !== 'geometry' || true), resolutions, frames: b.frames, warm: b.warm, repeat: b.repeat,
        qualityRes: [1280, 720], wQ: b.wQ, budgetMs: b.budgetMs, scoreRes: resolutions.includes(b.scoreRes) ? b.scoreRes : resolutions[resolutions.length - 1],
      };
      if (!res.cacheInfo) { setStatus('baking cache before benchmark…'); await bakeCache(); }
      benchRunning = true;
      try {
        const out = await runBenchmark({ renderer, scene, camera, applyMode, setCamera, setRepeat, log: setStatus }, cfg);
        window.lastBench = out; renderTable(benchEl, out, cfg); console.table(out.rows.map((r) => ({ mode: r.id, incMs: +r.incMs.toFixed(3), psnr: +r.psnrMean.toFixed(1), score: +r.score.toFixed(3) })));
        setStatus('benchmark done');
      } catch (err) { console.error(err); setStatus('benchmark failed: ' + err.message); }
      benchRunning = false;
    },
  };
  let benchRunning = false;

  const fTex = gui.addFolder('Textures / material');
  fTex.add(state, 'shape', ['plane', 'cube', 'cylinder', 'sphere']).name('shape').onChange(() => {
    rebuildPlane();
    setCamera(state.shape === 'plane' ? CAMERAS[2] : { elev: 25, dist: 2.2 });
  });
  fTex.add(actions, 'loadHeight').name('load height…');
  fTex.add(actions, 'loadAlbedo').name('load albedo…');
  fTex.add(actions, 'loadNormal').name('load normal…');
  fTex.add(actions, 'useProcedural').name('use procedural');
  fTex.add(state, 'procedural', Object.keys(PROCEDURALS)).name('procedural kind').onFinishChange(async () => { if (!urls.height) { await reloadAll(); await bakeCache(); } });
  fTex.add(state, 'N', [256, 512, 1024, 2048]).name('height res').onFinishChange(reloadAll);
  fTex.add(state, 'invertHeight').onFinishChange(reloadAll);
  fTex.add(state, 'flipNormalY').name('flip normal Y').onFinishChange(reloadAll);
  fTex.add(state, 'scale', 0.005, 0.2, 0.001).name('displacement (m)').onChange((v) => { U.scale.value = v; }).onFinishChange(onScaleChanged);
  fTex.add(state, 'tileSize', 0.25, 4, 0.05).name('tile size (m)').onFinishChange(async () => { await reloadAll(); rebuildPlane(); });
  fTex.add(state, 'tiles', 1, 64, 1).name('plane tiles').onFinishChange(rebuildPlane);
  fTex.add(state, 'gtMaxSegs', [256, 512, 1024, 2048]).name('GT mesh max segs').onFinishChange(() => { gtBuiltFor = ''; });

  const fCmp = gui.addFolder('Compare');
  fCmp.add(state, 'split').name('split view').onChange(() => layoutSplit());
  fCmp.add(state, 'modeA', modeOpts).name('A (left / main)').onChange(() => layoutSplit());
  fCmp.add(state, 'modeB', modeOpts).name('B (right)').onChange(() => layoutSplit());
  fCmp.add(state, 'debug', DEBUGS).name('view');
  fCmp.add(state, 'silhouette').name('silhouettes (POM)');

  const fPar = gui.addFolder('Intersection parameters');
  fPar.add(U.steps, 'value', 4, 128, 1).name('linear steps');
  fPar.add(U.coneSteps, 'value', 4, 64, 1).name('cone steps');
  fPar.add(U.relax, 'value', 1, 8, 0.1).name('cone relax ×');
  fPar.add(U.maxIter, 'value', 8, 128, 1).name('max-mip iterations');
  fPar.add(U.lodOn, 'value', 0, 1, 1).name('projected-parallax fade');
  fPar.add(U.fadeLo, 'value', 0, 4, 0.1).name('fade lo (px)');
  fPar.add(U.fadeHi, 'value', 0.5, 16, 0.1).name('fade hi (px)');
  fPar.add(U.iterScale, 'value', 4, 128, 1).name('iteration heat scale');
  fPar.add(U.errScalePx, 'value', 0.25, 16, 0.25).name('error heat scale (px)');
  fPar.add(state, 'coneRadius', 4, 48, 1).name('cone search radius').onFinishChange(reloadAll);

  const fCache = gui.addFolder('Directional cache (Exp. A / F)');
  fCache.add(state, 'Nc', [64, 128, 256]).name('spatial res');
  fCache.add(state, 'K', [4, 6, 8, 12, 16]).name('dirs per axis');
  fCache.add(state, 'maxAngle', 40, 87, 1).name('max view angle');
  fCache.add(U.refineDelta, 'value', 0.005, 0.2, 0.005).name('refine bracket');
  fCache.add(actions, 'rebake').name('bake cache');

  const fCam = gui.addFolder('Camera / light');
  CAMERAS.forEach((c) => fCam.add({ go: () => setCamera(c) }, 'go').name(c.name));
  fCam.add(state, 'lightAz', 0, 360, 1).onChange(updateLight);
  fCam.add(state, 'lightEl', 5, 90, 1).onChange(updateLight);

  const fB = gui.addFolder('Benchmark');
  fB.add(state.bench, 'r1080').name('1080p'); fB.add(state.bench, 'r1440').name('1440p'); fB.add(state.bench, 'r4k').name('4K');
  fB.add(state.bench, 'scoreRes', ['1080p', '1440p', '4K']).name('score at');
  fB.add(state.bench, 'frames', 5, 200, 1); fB.add(state.bench, 'repeat', 1, 8, 1).name('stacked draws');
  fB.add(state.bench, 'wQ', 0, 1, 0.05).name('quality weight');
  fB.add(state.bench, 'budgetMs', 0.25, 5, 0.05).name('budget ms');
  fB.add(actions, 'runBench').name('run benchmark');

  // ---- split view ----------------------------------------------------------------------------
  const label = (id) => MODES.find((m) => m.id === id).label;
  function layoutSplit() {
    divider.style.display = lblA.style.display = lblB.style.display = state.split ? 'block' : 'none';
    divider.style.left = `${state.splitPos * 100}%`;
    lblA.textContent = 'A: ' + label(state.modeA); lblB.textContent = 'B: ' + label(state.modeB);
  }
  divider.addEventListener('pointerdown', (e) => {
    divider.setPointerCapture(e.pointerId);
    const move = (ev) => { state.splitPos = Math.min(0.98, Math.max(0.02, ev.clientX / innerWidth)); divider.style.left = `${state.splitPos * 100}%`; };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', () => divider.removeEventListener('pointermove', move), { once: true });
  });
  layoutSplit();

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  });

  // ---- boot ----------------------------------------------------------------------------------
  const bootProc = new URLSearchParams(location.search).get('procedural');   // CLI: boot straight into a built-in texture
  if (bootProc && PROCEDURALS[bootProc]) state.procedural = bootProc; else urls = await probePublicTextures();
  await reloadAll();
  rebuildPlane();
  await bakeCache();

  // ---- hook for the CLI benchmark (scripts/bench.mjs) ------------------------------------------
  window.pompomBench = async (opts = {}) => {
    const modes = opts.modes ? MODES.filter((m) => opts.modes.includes(m.id)) : MODES;
    benchRunning = true;
    try {
      state.silhouette = false;
      if (state.shape !== 'plane') { state.shape = 'plane'; rebuildPlane(); }   // the CLI benchmark only covers the plane
      const tSetup = performance.now();
      // skip the reload + re-bake when the page already holds this texture with a baked cache (e.g. straight after boot)
      const loaded = !urls.height && !urls.albedo && !urls.normal && state.procedural === opts.texture && res.cacheInfo;
      if (opts.texture && !loaded) { state.procedural = opts.texture; urls = {}; await reloadAll(); await bakeCache(); }
      let views, setView;
      if (opts.scene === 'orbit') {
        views = CAMERAS; setView = (i) => setCamera(CAMERAS[i]);
      } else {
        // horizon stress scene: a large tiled plane seen from standing/crouching height, pitched so the surface
        // fills the frame and runs out to the horizon near the top edge.
        state.tiles = opts.tiles || 64; rebuildPlane();
        buildGtTiles(opts.gtSegs || src.N);
        views = [{ name: 'eye 1.6 m', h: 1.6 }, { name: 'low 0.4 m', h: 0.4 }];
        setView = (i) => {
          const pitch = THREE.MathUtils.degToRad(21), az = THREE.MathUtils.degToRad(35);
          camera.position.set(0, views[i].h, 0);
          camera.lookAt(Math.cos(az) * Math.cos(pitch), views[i].h - Math.sin(pitch), Math.sin(az) * Math.cos(pitch));
          camera.updateMatrixWorld();
          cullGtTiles();
        };
      }
      const triangles = () => {
        if (!gtMesh.visible && !(gtTiles && gtTiles.visible)) return 2;
        return gtTiles ? gtTiles.count * gtTileSegs * gtTileSegs * 2 : gtMesh.geometry.index.count / 3;
      };
      const setupMs = performance.now() - tSetup;
      const out = await runIsolated({ renderer, scene, camera, U, applyMode, setRepeat, views, setView, triangles, log: setStatus }, { ...opts, modes });
      const info = renderer.backend.device.adapterInfo || {};
      return {
        ...out, setupMs, scene: opts.scene === 'orbit' ? 'orbit' : 'horizon', tiles: state.tiles, tileSize: state.tileSize, gtTileSegs: gtTiles ? gtTileSegs : null,
        source: `${src.name} ${src.N}²`, cache: res.cacheInfo, gpu: [info.vendor, info.architecture, info.description].filter(Boolean).join(' '),
      };
    } finally { benchRunning = false; }
  };
  window.pompomReady = true;

  // ---- loop ----------------------------------------------------------------------------------
  let last = performance.now(), ema = 16, frameNo = 0, gpuMs = null;
  renderer.setAnimationLoop(() => {
    if (benchRunning || !res) return;
    const now = performance.now(); ema = ema * 0.95 + (now - last) * 0.05; last = now;
    controls.update();
    const w = innerWidth, h = innerHeight;
    if (state.split) {
      const x = Math.round(w * state.splitPos);
      renderer.autoClear = false;
      renderer.setScissorTest(false); renderer.clear();
      renderer.setScissorTest(true);
      renderer.setScissor(0, 0, x, h); applyMode(state.modeA); renderer.render(scene, camera);
      renderer.setScissor(x, 0, w - x, h); applyMode(state.modeB); renderer.render(scene, camera);
      renderer.setScissorTest(false);
    } else {
      renderer.autoClear = true;
      applyMode(state.modeA); renderer.render(scene, camera);
    }
    if (useTS && ++frameNo % 30 === 0) {
      renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER).then(() => { gpuMs = renderer.info.render.timestamp; }).catch(() => {});
    }
    hud.textContent =
      `frame ${ema.toFixed(1)} ms (${(1000 / ema).toFixed(0)} fps, vsync-bound)` + (gpuMs != null ? `\nGPU ts ${gpuMs.toFixed(2)} ms (experimental)` : '') +
      `\n${state.status}\nsource: ${src.name} ${src.N}²  GT mesh: ${gtMesh.geometry.index ? (gtMesh.geometry.index.count / 3 | 0).toLocaleString() : 0} tris`;
  });
}

main().catch((e) => { console.error(e); hud.textContent = 'Error: ' + e.message; });

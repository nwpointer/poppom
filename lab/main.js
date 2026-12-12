import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { positionLocal, normalLocal } from 'three/tsl';
import GUI from 'lil-gui';
import { U, MODES, DEBUGS, OPT, OPT_DEFAULT, HIST, CD_B, SHADE, TERR, buildModeMaterial } from './pom.js';
import { loadSource, probePublicTextures, normalFromHeight, PROCEDURALS } from './textures.js';
import { makeResources, makeCacheTex, makeNormalTex, makeGrid, makeShape, makeTerrain, makeTerrainTex, terrainHeight } from './resources.js';
import { runBenchmark, runIsolated, renderTable, CAMERAS } from './bench.js';
import AccelWorker from './worker.js?worker';

const $ = (id) => document.getElementById(id);
const hud = $('hud'), divider = $('divider'), lblA = $('lblA'), lblB = $('lblB'), benchEl = $('bench');
const useTS = new URLSearchParams(location.search).has('ts');

let VIEW = null;
const state = {
  N: 512, procedural: 'cobble', shape: 'plane', selfShadow: true, silhouette: false, wrapEdges: false, tiles: 2, tileSize: 1, scale: 0.05, terrainAmp: 0.4, terrainWave: 5, terrainTrace: false,
  invertHeight: false, flipNormalY: false, normalStrength: 1,
  modeA: 'cone-opt', modeB: 'geometry', split: true, splitPos: 0.5, debug: 'shaded',
  gtMaxSegs: 1024, coneRadius: 16,
  Nc: 128, K: 8, maxAngle: 80,
  lightAz: 35, lightEl: 45,
  bench: { r1080: true, r1440: false, r4k: true, frames: 30, warm: 6, repeat: 4, wQ: 0.6, budgetMs: 1.5, scoreRes: '4K' },
  status: 'starting…',
};
// URL presets: ?a=cone-far&b=cone-opt&tiles=32&debug=falloff
{
  const q = new URLSearchParams(location.search);
  if (q.get('a')) state.modeA = q.get('a');
  if (q.get('b')) state.modeB = q.get('b');
  if (q.get('tiles')) state.tiles = +q.get('tiles');
  if (q.get('shape')) state.shape = q.get('shape');
  if (q.has('wrap')) state.wrapEdges = true;
  if (q.get('amp')) state.terrainAmp = +q.get('amp');
  if (q.get('wave')) state.terrainWave = +q.get('wave');
  if (q.has('sil')) state.silhouette = true;
  if (q.has('noshadow')) state.selfShadow = false;
  if (q.has('terrtrace')) state.terrainTrace = true;
  if (q.get('debug')) state.debug = q.get('debug');
  state.blind = false;
  state.flySpeed = 1.5;
  state.wireframe = q.has('wire');
  // ?view=<json> (from the "copy view + settings" button): every setting, shader parameter and the camera
  if (q.get('view')) { try { VIEW = JSON.parse(q.get('view')); Object.assign(state, VIEW.state); } catch (e) { console.warn('bad ?view', e); VIEW = null; } }
}

async function main() {
  if (state.shape === 'dome' || state.shape === 'globe') state.shape = 'orb';   // removed shapes (old links)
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
  if (VIEW) {
    for (const [k, v] of Object.entries(VIEW.U || {})) if (U[k] && typeof U[k].value === 'number') U[k].value = v;
    if (VIEW.cam) { camera.position.fromArray(VIEW.cam); controls.target.fromArray(VIEW.target); camera.lookAt(controls.target); controls.update(); }
  }
  // everything needed to see the same picture again, as a link
  const copyView = async () => {
    const r = (x) => +x.toPrecision(6), { bench, status, ...st } = state;
    const view = { state: st, U: Object.fromEntries(Object.entries(U).filter(([, u]) => typeof u.value === 'number').map(([k, u]) => [k, r(u.value)])),
      cam: camera.position.toArray().map(r), target: controls.target.toArray().map(r) };
    const url = `${location.origin}${location.pathname}?view=${encodeURIComponent(JSON.stringify(view))}`;
    try { await navigator.clipboard.writeText(url); setStatus('view + settings copied to the clipboard (a link)'); }
    catch { prompt('Copy this link:', url); }
  };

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
    const orb = state.shape === 'orb';
    const wrap = state.wrapEdges && ['cube', 'cylinder', 'sphere', 'orb'].includes(state.shape) ? (orb ? 'dome' : state.shape) : null;
    const key = `${mode}|${mode === 'geometry' ? 'shaded' : debug}|${surf}|${state.silhouette}|${wrap}|${orb}|${state.selfShadow}|${state.shape === 'terrain'}|${state.terrainTrace}`;
    SHADE.shadow = state.selfShadow; SHADE.terrain = state.shape === 'terrain'; SHADE.terrTrace = state.terrainTrace;
    if (!matCache.has(key)) {
      // "maxmip-opt@plane+patch" = that mode built with only those OPT switches on (CLI ablations); plain ids use the defaults
      const [base, list] = mode.split('@');
      for (const k of Object.keys(OPT)) OPT[k] = list === undefined ? OPT_DEFAULT[k] : list.split('+').includes(k);
      matCache.set(key, buildModeMaterial(base, base === 'geometry' ? 'shaded' : debug, res, surf, state.silhouette, wrap, orb));
    }
    return matCache.get(key);
  };

  // metres one repeat of the texture covers: the tile size, or for a six-face texture the whole atlas (a face = one tile)
  const texSize = () => state.tileSize * (src?.atlas ? src.atlas.period : 1);
  const faceOff = () => src?.atlas || null;
  let geomAtlas = null, rebuildGeom = null;
  const makeNormalImg = () => src.normal || {
    w: src.N, h: src.N,
    data: normalFromHeight(src.height, src.N, (state.scale * src.N / texSize()) * state.normalStrength),
  };

  async function reloadAll() {
    setStatus('loading textures…');
    src = await loadSource({ N: state.N, urls, procedural: state.procedural, invert: state.invertHeight, flipNormalY: state.flipNormalY });
    userNormal = !!src.normal;
    setStatus(`building acceleration data (${src.name}, ${src.N}²)…`);
    const coneEps = +(new URLSearchParams(location.search).get('coneEps') || 0.04), horizonReach = src.atlas ? Math.round(src.atlas.margin * src.N) : src.N / 4;
    // a saved bake is used only if it was made with the settings in force now
    const pre = src.pre && src.pre.coneRadius === state.coneRadius && src.pre.coneEps === coneEps && src.pre.reach === horizonReach ? src.pre : null;
    src.pre = null;
    const accel = await callWorker({ task: 'accel', N: src.N, h: src.height, horizonReach, pre, coneRadius: state.coneRadius, relaxed: new URLSearchParams(location.search).has('relaxed'), coneEps: +(new URLSearchParams(location.search).get('coneEps') || 0.04) });
    invalidateMaterials();
    res = makeResources(src, accel, makeNormalImg(), res);
    U.uvScale.value = 1 / texSize(); U.uvOffset.value = 0.5 / src.N;
    U.tile.value = state.tileSize; U.atlasOn.value = src.atlas?.kind === 'cube' ? 1 : 0; U.cylOn.value = src.atlas?.kind === 'cylinder' ? 1 : 0;
    if (geomAtlas !== null && geomAtlas !== (src.atlas?.kind || '')) rebuildGeom?.();   // the meshes carry the per-face texture offsets
    // the 4-fold symmetric texture already agrees across sphere face boundaries: no blend band needed
    U.seamBand.value = ['cobble4', 'cobble6'].includes(state.procedural) && !urls.height ? 0 : 0.15;
    setStatus(`ready: ${src.name}, accel ${accel.ms.toFixed(0)} ms. Cache not baked.`);
  }

  async function bakeCache() {
    const Smax = Math.tan(THREE.MathUtils.degToRad(state.maxAngle)) * state.scale / texSize();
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
  // "show wireframe" on a POM method: the triangles the method is drawn on (terrain, sphere, cube ...), as an overlay
  const pomWire = new THREE.Mesh(pomMesh.geometry, new THREE.MeshBasicNodeMaterial({ color: 0x40e0ff, wireframe: true, transparent: true, opacity: 0.8, depthWrite: false }));
  pomWire.material.positionNode = positionLocal.add(normalLocal.mul(0.003));   // lifted 3 mm so the lines do not z-fight with the surface
  pomWire.visible = false; pomWire.frustumCulled = false; pomMesh.add(pomWire);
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
    geomAtlas = src.atlas?.kind || '';
    pomMesh.geometry.dispose();
    // terrain: the POM base mesh needs enough vertices to follow the hills (about 32 per noise wavelength)
    const terrain = (segs) => makeTerrain(planeSize(), segs, state.terrainAmp, state.terrainWave);
    pomMesh.geometry = state.shape === 'plane' ? makeGrid(planeSize(), 1)
      : state.shape === 'terrain' ? terrain(Math.max(8, Math.min(1024, Math.ceil((planeSize() / state.terrainWave) * 32))))
      : makeShape(state.shape === 'orb' ? 'dome' : state.shape, state.tileSize, 0, faceOff());
    U.planeHalf.value = planeSize() / 2;
    if (state.shape === 'terrain') { const old = TERR.value; TERR.value = makeTerrainTex(planeSize(), state.terrainAmp, state.terrainWave); old?.dispose?.(); }
    gtBuiltFor = '';
  };
  rebuildGeom = rebuildPlane;
  function ensureGT() {
    const shaped = state.shape !== 'plane' && state.shape !== 'terrain';
    const perTile = shaped ? Math.min(src.N, state.gtMaxSegs / 2) : Math.max(8, Math.min(src.N, Math.floor(state.gtMaxSegs / state.tiles)));
    const key = `${state.shape}|${state.tileSize}|${planeSize()}|${state.tiles * perTile}|${state.terrainAmp}|${state.terrainWave}|${src.atlas?.kind}`;
    if (gtBuiltFor === key) return;
    gtMesh.geometry.dispose();
    gtMesh.geometry = shaped ? makeShape(state.shape === 'orb' ? 'dome' : state.shape, state.tileSize, perTile, faceOff())
      : state.shape === 'terrain' ? makeTerrain(planeSize(), state.tiles * perTile, state.terrainAmp, state.terrainWave)
      : makeGrid(planeSize(), state.tiles * perTile);
    gtBuiltFor = key;
  }
  // ---- distance-LOD mesh (M1) and the mesh part of the hybrids (H1 / H2) ----------------------
  // A quadtree of square blocks over the plane, each drawn as the same CD_B x CD_B grid (instanced). Level k blocks
  // have quads of 2^k height texels and are used out to cdR0 * 2^k metres from the camera, where cdR0 is the
  // distance at which a level-0 quad is cdPx pixels wide. The vertex shader morphs each block into the next level
  // before the switch (CDLOD), so there are no cracks or pops. Re-selected for every render.
  const CD_MAX = 32768;
  const cdGeo = new THREE.InstancedBufferGeometry();
  {
    const n = CD_B + 1, pos = new Float32Array(n * n * 3), idx = new Uint32Array(CD_B * CD_B * 6);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { pos[(j * n + i) * 3] = i; pos[(j * n + i) * 3 + 2] = j; }
    let o = 0;
    for (let j = 0; j < CD_B; j++) for (let i = 0; i < CD_B; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
    }
    cdGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    cdGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  const cdNodes = new THREE.InstancedBufferAttribute(new Float32Array(CD_MAX * 4), 4);
  cdNodes.setUsage(THREE.DynamicDrawUsage);
  cdGeo.setAttribute('cdNode', cdNodes);
  cdGeo.instanceCount = 0;
  const cdMesh = new THREE.Mesh(cdGeo, new THREE.MeshBasicNodeMaterial());
  cdMesh.frustumCulled = false; cdMesh.visible = false;
  scene.add(cdMesh);
  let cdCount = 0, cdEff = 0, pxHeight = 0;                       // pxHeight: render height in pixels when not the canvas (benchmark)
  const _box = new THREE.Box3();
  function selectCd(hybrid, band = false) {
    camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    _fr.setFromProjectionMatrix(_pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    const q0 = texSize() / src.N, S0 = q0 * CD_B, half = planeSize() / 2;
    const focalPx = (pxHeight || renderer.domElement.height) / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    // the morph needs each level's range to be several blocks deep (see the CDLOD paper), hence the floor
    const r0 = Math.max(q0 * focalPx / Math.max(U.cdPx.value, 0.1), 6 * S0);
    U.cdR0.value = r0;
    let K = 0; while (S0 * 2 ** K < planeSize() - 1e-6) K++;
    const c = camera.position, reach = U.hybR.value + 1e-3, arr = cdNodes.array;
    // terrain: LOD distance is measured from the camera's height above the ground under it; blocks may be anywhere in the hills' height range
    const terr = state.shape === 'terrain', yLo = terr ? -2 * state.terrainAmp - state.scale : -state.scale, yHi = terr ? 2 * state.terrainAmp : 0;
    const camY = terr ? Math.max(c.y - terrainHeight(c.x, c.z, state.terrainAmp, state.terrainWave), 0) : c.y;
    U.cdCamY.value = camY;
    let n = 0, eff = 0;
    const bLo = U.bandLo.value, bHi = U.bandHi.value;
    const rec = (x, z, k) => {
      const S = S0 * 2 ** k;
      if (x >= half - 1e-6 || z >= half - 1e-6) return;
      _box.min.set(x, yLo, z); _box.max.set(x + S, yHi, z + S);
      if (!_fr.intersectsBox(_box)) return;
      const dx = Math.max(x - c.x, 0, c.x - (x + S)), dz = Math.max(z - c.z, 0, c.z - (z + S));
      if (hybrid && Math.hypot(dx, dz) > reach) return;                 // beyond the mesh radius: POM's pixels
      if (band && (Math.hypot(dx, dz) >= bHi || Math.hypot(Math.max(Math.abs(x - c.x), Math.abs(x + S - c.x)), Math.max(Math.abs(z - c.z), Math.abs(z + S - c.z))) < bLo)) return;
      if (k === 0 || Math.hypot(dx, dz, camY) > r0 * 2 ** (k - 1)) {
        if (n < CD_MAX) { arr[n * 4] = x; arr[n * 4 + 1] = z; arr[n * 4 + 2] = S; arr[n * 4 + 3] = k; n++; }
        if (band) {                                                      // share of the block inside the band (4 x 4 samples)
          let inside = 0;
          for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) { const d = Math.hypot(x + (a + 0.5) * S / 4 - c.x, z + (b + 0.5) * S / 4 - c.z); if (d >= bLo && d < bHi) inside++; }
          eff += inside / 16;
        } else eff++;
        return;
      }
      const hS = S / 2;
      rec(x, z, k - 1); rec(x + hS, z, k - 1); rec(x, z + hS, k - 1); rec(x + hS, z + hS, k - 1);
    };
    rec(-half, -half, K);
    cdCount = n; cdEff = eff; cdGeo.instanceCount = n; cdNodes.needsUpdate = true;
  }
  function applyMode(id, debug = state.debug) {
    // follow-terrain radius: where the displacement depth still covers terrPx pixels
    U.terrR.value = state.scale * ((pxHeight || renderer.domElement.height) / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / Math.max(U.terrPx.value, 0.5);
    const base = id.split('@')[0];
    const gt = base === 'geometry';
    const flat = state.shape === 'plane' || state.shape === 'terrain';
    const clip = base === 'clip' && flat;
    const hybrid = (base === 'hybrid' || base === 'hybrid-far') && flat;
    if (gt) ensureGT();
    cdMesh.visible = clip || hybrid;
    const band = (id.split('@')[1] || '').split('+').includes('band');
    if (cdMesh.visible) { selectCd(hybrid, band); cdMesh.material = getMaterial(band ? 'cd-mesh@band' : 'cd-mesh', debug === 'errpx' || debug === 'falloff' ? debug : 'shaded'); }
    const mesh = gt ? (gtTiles || gtMesh) : pomMesh;
    mesh.material = getMaterial(base === 'clip' ? 'cone-opt' : id, debug);
    pomMesh.visible = !gt && !clip; gtMesh.visible = gt && !gtTiles;
    // wireframe applies to the displaced meshes (M1, the mesh part of H1 / H2, GT), not to the POM plane
    for (const m of [cdMesh.visible && cdMesh.material, gt && mesh.material]) {
      if (m && m.wireframe !== (state.wireframe && !benchRunning)) { m.wireframe = state.wireframe && !benchRunning; m.needsUpdate = true; }
    }
    pomWire.geometry = pomMesh.geometry; pomWire.visible = state.wireframe && !benchRunning;   // child of pomMesh: hidden with it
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
  const gui = new GUI({ title: 'POMPOM lab: parallax occlusion mapping', width: 340 });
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

  // Panel layout: what someone evaluating the technique needs is open at the top (which method, on what surface,
  // which optional features); tuning, experiments and the in-app benchmark are collapsed under "Advanced".
  const refresh = () => gui.controllersRecursive().forEach((c) => c.updateDisplay());
  gui.add({ copyView }, 'copyView').name('copy link to this view + settings');

  // ---- Method --------------------------------------------------------------------------------
  const fCmp = gui.addFolder('Method');
  const PRESETS = {
    'recommended (4b) vs true geometry': ['cone-opt', 'geometry'],
    'cheapest (4c) vs recommended (4b)': ['cone-far', 'cone-opt'],
    'normal map only vs recommended': ['normal', 'cone-opt'],
    'mesh near + POM far (H1) vs geometry': ['hybrid', 'geometry'],
    'custom': null,
  };
  state.preset = Object.keys(PRESETS).find((k) => PRESETS[k] && PRESETS[k][0] === state.modeA && PRESETS[k][1] === state.modeB) || 'custom';
  const custom = () => { state.preset = 'custom'; refresh(); layoutSplit(); };
  fCmp.add(state, 'preset', Object.keys(PRESETS)).name('compare').onChange((name) => {
    if (PRESETS[name]) { [state.modeA, state.modeB] = PRESETS[name]; state.split = true; state.blind = false; }
    refresh(); layoutSplit();
  });
  fCmp.add(state, 'modeA', modeOpts).name('left method').onChange(custom);
  fCmp.add(state, 'modeB', modeOpts).name('right method').onChange(custom);
  fCmp.add(state, 'split').name('split view (drag the divider)').onChange(() => layoutSplit());
  fCmp.add(state, 'debug', DEBUGS).name('show');
  fCmp.add(state, 'wireframe').name('show triangles (wireframe)');

  // ---- Surface -------------------------------------------------------------------------------
  const fTex = gui.addFolder('Surface');
  const byShape = [];                                   // [controller or folder, (shape) => visible]
  const only = (c, test) => { byShape.push([c, test]); return c; };
  const syncShape = () => byShape.forEach(([c, test]) => c.show(test(state.shape)));
  fTex.add(state, 'shape', ['plane', 'terrain', 'cube', 'cylinder', 'sphere', 'orb']).name('shape').onChange(() => {
    if (state.shape === 'terrain' && state.tiles < 16) state.tiles = 16;
    // the cube and the cube-sphere are shown at their best: the six-face texture whose faces fit together
    // (so the stones run on over every edge, and the sphere needs no seam blending: reloadAll sets the blend width
    // to 0 for it) and every optional feature on
    if (['sphere', 'cube', 'cylinder'].includes(state.shape)) {
      const tex = { cylinder: 'cobbleCyl', cube: 'cobble6', sphere: 'cobble4' }[state.shape];   // sphere: one tile on every face, symmetric border
      state.silhouette = state.selfShadow = state.wrapEdges = true;
      if (state.procedural !== tex || urls.height) { state.procedural = tex; urls = {}; reloadAll().then(bakeCache).then(refresh); }
    }
    rebuildPlane(); syncShape(); refresh();
    setCamera(state.shape === 'plane' || state.shape === 'terrain' ? CAMERAS[2] : { elev: 25, dist: 2.2 });
  });
  const isTerrain = (sh) => sh === 'terrain', flat = (sh) => sh === 'plane' || sh === 'terrain';
  only(fTex.add(state, 'terrainAmp', 0, 2, 0.05).name('hill height (m)').onFinishChange(rebuildPlane), isTerrain);
  only(fTex.add(state, 'terrainWave', 1, 20, 0.5).name('hill size (m)').onFinishChange(rebuildPlane), isTerrain);
  only(fTex.add(state, 'tiles', 1, 64, 1).name('size (tiles per side)').onFinishChange(rebuildPlane), flat);
  fTex.add(state, 'procedural', Object.keys(PROCEDURALS)).name('built-in texture').onFinishChange(async () => { urls = {}; await reloadAll(); await bakeCache(); });
  fTex.add(state, 'scale', 0.005, 0.2, 0.001).name('displacement depth (m)').onChange((v) => { U.scale.value = v; }).onFinishChange(onScaleChanged);
  fTex.add(state, 'tileSize', 0.25, 4, 0.05).name('texture tile size (m)').onFinishChange(async () => { await reloadAll(); rebuildPlane(); });
  const fOwn = fTex.addFolder('Your own textures').close();
  fOwn.add(actions, 'loadHeight').name('load height map…');
  fOwn.add(actions, 'loadAlbedo').name('load albedo…');
  fOwn.add(actions, 'loadNormal').name('load normal map…');
  fOwn.add(actions, 'useProcedural').name('back to the built-in texture');
  fOwn.add(state, 'N', [256, 512, 1024, 2048]).name('height map resolution').onFinishChange(reloadAll);
  fOwn.add(state, 'invertHeight').name('invert height').onFinishChange(reloadAll);
  fOwn.add(state, 'flipNormalY').name('flip normal Y').onFinishChange(reloadAll);

  // ---- Features ------------------------------------------------------------------------------
  const fFeat = gui.addFolder('Optional features');
  fFeat.add(state, 'silhouette').name('silhouettes (true outline)');
  fFeat.add(state, 'selfShadow').name('self-shadow (horizon map)');
  only(fFeat.add(state, 'wrapEdges').name('continuous over edges / seams'), (sh) => !flat(sh));
  only(fFeat.add(state, 'terrainTrace').name('follow surface exactly (slower)'), (sh) => sh === 'terrain' || sh === 'cube' || sh === 'cylinder');

  // ---- Camera / light ------------------------------------------------------------------------
  const fCam = gui.addFolder('Camera and light').close();
  CAMERAS.forEach((c) => fCam.add({ go: () => setCamera(c) }, 'go').name('view: ' + c.name));
  fCam.add(state, 'flySpeed', 0.1, 10, 0.1).name('WASD fly speed (m/s)');
  fCam.add(state, 'lightAz', 0, 360, 1).name('light direction (°)').onChange(updateLight);
  fCam.add(state, 'lightEl', 5, 90, 1).name('light height (°)').onChange(updateLight);
  fCam.add(U.shadowSoft, 'value', 0.02, 1, 0.01).name('shadow softness');
  fCam.add(U.shadowStrength, 'value', 0, 1, 0.05).name('shadow strength');

  // ---- Advanced ------------------------------------------------------------------------------
  const fAdv = gui.addFolder('Advanced (tuning and experiments)').close();
  const fPar = fAdv.addFolder('Tracer limits').close();
  fPar.add(U.steps, 'value', 4, 128, 1).name('linear steps (2, 3)');
  fPar.add(U.coneSteps, 'value', 4, 64, 1).name('cone steps (4, 4b, 4c)');
  fPar.add(U.relax, 'value', 1, 8, 0.1).name('cone relax ×');
  fPar.add(U.maxIter, 'value', 8, 128, 1).name('max-mip iterations (5, 5b)');
  fPar.add(state, 'coneRadius', 4, 48, 1).name('cone bake search radius (texels)').onFinishChange(reloadAll);

  const fLod = fAdv.addFolder('Level of detail').close();
  fLod.add(OPT_DEFAULT, 'lod').name('height LOD (4b cone)').onChange(() => invalidateMaterials());
  fLod.add(OPT_DEFAULT, 'lodMip').name('height LOD (5b max-mip)').onChange(() => invalidateMaterials());
  fLod.add(U.lodBias, 'value', -3, 3, 0.25).name('height LOD bias');
  fLod.add({ get v() { return U.lodOn.value > 0.5; }, set v(x) { U.lodOn.value = x ? 1 : 0; } }, 'v').name('fade out sub-pixel parallax');
  fLod.add(U.fadeLo, 'value', 0, 4, 0.1).name('fade: gone below (px)');
  fLod.add(U.fadeHi, 'value', 0.5, 16, 0.1).name('fade: full above (px)');

  const fFar = fAdv.addFolder('Distance falloff (4c)').close();
  // the settings measured with the CLI benchmark; picking one moves the sliders below
  const FAR_PRESETS = {
    'low cost (default), 1–8 m, flatten to 0': { farStart: 1, farEnd: 8, farLod: 4, farSteps: 3, farRefine: 1, farDisp: 0 },
    'off (no falloff, same as 4b)': { farStart: 30, farEnd: 60, farLod: 0, farSteps: 24, farRefine: 6, farDisp: 1 },
    'gentle, 2–10 m': { farStart: 2, farEnd: 10, farLod: 2, farSteps: 6, farRefine: 1, farDisp: 1 },
    '1–5 m': { farStart: 1, farEnd: 5, farLod: 2, farSteps: 6, farRefine: 1, farDisp: 1 },
    '1–5 m, harsher limits': { farStart: 1, farEnd: 5, farLod: 3, farSteps: 4, farRefine: 0, farDisp: 1 },
    '0–3 m, harsher limits': { farStart: 0, farEnd: 3, farLod: 3, farSteps: 4, farRefine: 0, farDisp: 1 },
    '1–5 m, harsher + flatten to 0': { farStart: 1, farEnd: 5, farLod: 3, farSteps: 4, farRefine: 0, farDisp: 0 },
    '0–3 m, harsher + flatten to 0': { farStart: 0, farEnd: 3, farLod: 3, farSteps: 4, farRefine: 0, farDisp: 0 },
  };
  if (!FAR_PRESETS[state.farPreset]) state.farPreset = Object.keys(FAR_PRESETS)[0];
  fFar.add(state, 'farPreset', Object.keys(FAR_PRESETS)).name('preset').onChange((name) => {
    for (const [k, v] of Object.entries(FAR_PRESETS[name])) U[k].value = v;
    fFar.controllers.forEach((c) => c.updateDisplay());
  });
  fFar.add(U.farStart, 'value', 0, 30, 0.25).name('starts at (m)');
  fFar.add(U.farEnd, 'value', 0.5, 60, 0.25).name('full at (m)');
  fFar.add(U.farLod, 'value', 0, 4, 0.25).name('extra height LOD');
  fFar.add(U.farSteps, 'value', 1, 24, 1).name('min march steps');
  fFar.add(U.farRefine, 'value', 0, 6, 1).name('min refine taps');
  fFar.add(U.farDisp, 'value', 0, 1, 0.05).name('displacement at full (×)');

  fLod.add(U.terrPx, 'value', 1, 64, 1).name('follow terrain while depth > (px)');
  const fMesh = fAdv.addFolder('Mesh LOD and hybrids (M1, H1, H2)').close();
  fMesh.add(U.cdPx, 'value', 0.5, 8, 0.25).name('mesh quad size (px)');
  fMesh.add(U.hybR, 'value', 0, 20, 0.1).name('hybrid: mesh radius (m)');
  fMesh.add(U.hybBand, 'value', 0, 3, 0.05).name('hybrid: blend band (m)');

  only(fFeat.add(U.edgeRound, 'value', 0.005, 0.3, 0.005).name('edge rounding (m)'), (sh) => sh === 'cube' || sh === 'cylinder');
  const fSeam = only(fAdv.addFolder('Cube-sphere seams').close(), (sh) => sh === 'sphere');
  fSeam.add(U.seamBand, 'value', 0, 0.5, 0.01).name('blend width').listen();
  fSeam.add({ get v() { return U.seamHeight.value > 0.5; }, set v(x) { U.seamHeight.value = x ? 1 : 0; } }, 'v').name('height-based blend');

  const fCache = fAdv.addFolder('Directional cache (7, 8, 9)').close();
  fCache.add(state, 'Nc', [64, 128, 256]).name('spatial res');
  fCache.add(state, 'K', [4, 6, 8, 12, 16]).name('dirs per axis');
  fCache.add(state, 'maxAngle', 40, 87, 1).name('max view angle');
  fCache.add(U.refineDelta, 'value', 0.005, 0.2, 0.005).name('refine bracket');
  fCache.add(actions, 'rebake').name('bake cache');

  const fDbg = fAdv.addFolder('Comparison tools').close();
  fDbg.add(state, 'blind').name('blind test (shuffle sides, hide labels)').onChange((on) => {
    if (on && Math.random() < 0.5) { [state.modeA, state.modeB] = [state.modeB, state.modeA]; }
    if (!on) refresh();
    layoutSplit();
  });
  fDbg.add(U.iterScale, 'value', 4, 128, 1).name('iteration heat scale');
  fDbg.add(U.errScalePx, 'value', 0.25, 16, 0.25).name('error heat scale (px)');
  fDbg.add(state, 'gtMaxSegs', [256, 512, 1024, 2048]).name('true-geometry mesh density cap').onFinishChange(() => { gtBuiltFor = ''; });

  const fB = fAdv.addFolder('In-app benchmark').close();
  fB.add(state.bench, 'r1080').name('1080p'); fB.add(state.bench, 'r1440').name('1440p'); fB.add(state.bench, 'r4k').name('4K');
  fB.add(state.bench, 'scoreRes', ['1080p', '1440p', '4K']).name('score at');
  fB.add(state.bench, 'frames', 5, 200, 1); fB.add(state.bench, 'repeat', 1, 8, 1).name('stacked draws');
  fB.add(state.bench, 'wQ', 0, 1, 0.05).name('quality weight');
  fB.add(state.bench, 'budgetMs', 0.25, 5, 0.05).name('budget ms');
  fB.add(actions, 'runBench').name('run benchmark');
  syncShape();

  // ---- split view ----------------------------------------------------------------------------
  const label = (id) => MODES.find((m) => m.id === id).label;
  function layoutSplit() {
    divider.style.display = lblA.style.display = lblB.style.display = state.split ? 'block' : 'none';
    divider.style.left = `${state.splitPos * 100}%`;
    // blind test: the two sides are shown in a random order and the labels hidden until it is switched off
    lblA.textContent = state.blind ? 'left: ?' : 'A: ' + label(state.modeA); lblB.textContent = state.blind ? 'right: ?' : 'B: ' + label(state.modeB);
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
    const modes = opts.modes ? opts.modes.map((id) => {
      const m = MODES.find((x) => x.id === id.split('@')[0]);
      return m && { id, label: id.includes('@') ? `${m.label} [${id.split('@')[1] || 'none'}]` : m.label };
    }).filter(Boolean) : MODES;
    benchRunning = true;
    try {
      state.silhouette = false;
      pxHeight = opts.height || 0;
      if (opts.lodBias != null) U.lodBias.value = opts.lodBias;
      if (opts.coneSteps != null) U.coneSteps.value = opts.coneSteps;
      for (const [k, v] of Object.entries(opts.set || {})) if (U[k]) U[k].value = v;   // --set farEnd=5,farLod=3
      // the CLI benchmark covers the plane; --shape cube|cylinder (orbit scene, timing only) is for measuring edge wrap
      const shape = opts.shape || 'plane';
      state.wrapEdges = !!opts.wrap; state.selfShadow = !!opts.shadow; invalidateMaterials();
      if (opts.set?.amp != null) state.terrainAmp = opts.set.amp;      // --shape terrain --set amp=2,wave=4,tiles=16
      if (opts.set?.wave != null) state.terrainWave = opts.set.wave;
      state.terrainTrace = !!opts.set?.terrTrace;
      if (shape === 'terrain') state.tiles = opts.set?.tiles || 16;
      if (state.shape !== shape || shape === 'terrain') { state.shape = shape; rebuildPlane(); }
      const tSetup = performance.now();
      // skip the reload + re-bake when the page already holds this texture with a baked cache (e.g. straight after boot)
      const loaded = !urls.height && !urls.albedo && !urls.normal && state.procedural === opts.texture && res.cacheInfo;
      if (opts.texture && !loaded) { state.procedural = opts.texture; urls = {}; await reloadAll(); await bakeCache(); }
      let views, setView;
      if (opts.scene === 'orbit') {
        views = CAMERAS; setView = (i) => setCamera(shape === 'plane' ? CAMERAS[i] : { elev: CAMERAS[i].elev, dist: 1.6 });
        // --set camH=40: straight down from that height instead (terrain timing from far above)
        if (opts.set?.camH) setView = () => { camera.position.set(0.02, opts.set.camH, 0.478); controls.target.set(0.02, -0.02, 0.4778); camera.lookAt(controls.target); controls.update(); };
      } else {
        // horizon stress scene: a large tiled plane seen from standing/crouching height, pitched so the surface
        // fills the frame and runs out to the horizon near the top edge.
        state.tiles = opts.tiles || 64; rebuildPlane();
        // the uncapped ground-truth tiles are one instance per tile: only built for planes of modest size
        if (state.tiles <= 128) buildGtTiles(opts.gtSegs || src.N);
        else if (gtTiles) { scene.remove(gtTiles); gtTiles.geometry.dispose(); gtTiles = null; }
        camera.far = Math.max(200, planeSize() * 1.5); camera.updateProjectionMatrix();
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
        if (cdMesh.visible) return cdCount * CD_B * CD_B * 2 + (pomMesh.visible ? 2 : 0) + (cdEff / Math.max(cdCount, 1)) * 0.999;   // fraction = share of those triangles inside the band (bench --bands)
        if (!gtMesh.visible && !(gtTiles && gtTiles.visible)) return 2;
        return gtTiles ? gtTiles.count * gtTileSegs * gtTileSegs * 2 : gtMesh.geometry.index.count / 3;
      };
      const setupMs = performance.now() - tSetup;
      const out = await runIsolated({ renderer, scene, camera, U, applyMode, setRepeat, views, setView, triangles, setHistory: (tex) => { HIST.value = tex; }, log: setStatus }, { ...opts, modes });
      const info = renderer.backend.device.adapterInfo || {};
      return {
        ...out, setupMs, scene: opts.scene === 'orbit' ? 'orbit' : 'horizon', tiles: state.tiles, tileSize: state.tileSize, gtTileSegs: gtTiles ? gtTileSegs : null,
        source: `${src.name} ${src.N}²`, cache: res.cacheInfo, gpu: [info.vendor, info.architecture, info.description].filter(Boolean).join(' '),
      };
    } finally { benchRunning = false; pxHeight = 0; }
  };
  window.pompomRenderer = renderer; window.pompomU = U; window.pompomState = state;
  window.pompomCamera = camera; window.pompomControls = controls;   // for debugging from the console
  window.pompomReady = true;

  // ---- WASD fly controls ---------------------------------------------------------------------
  // W/S forward/back and A/D strafe along the ground, Q/E down/up, Shift = 4x. The orbit target moves with the
  // camera, so mouse orbit / zoom keep working from wherever you end up.
  const keys = new Set();
  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  addEventListener('keydown', (e) => { if (!typing(e) && !e.metaKey && !e.ctrlKey) keys.add(e.code); });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _move = new THREE.Vector3();
  // 'orb': a dome that turns so its top always points at the camera, so its rim (and the back) is never seen. To
  // keep the texture from riding along, the dome ROLLS: its rotation follows the camera direction without twisting,
  // and the texture offset moves by the arc the centre travelled, like a ball rolling on the texture without
  // slipping. The texture is then exactly still under the centre of view; towards the outline it creeps a little.
  const orbQ = new THREE.Quaternion(), orbC = new THREE.Vector3(0, 1, 0), orbOff = new THREE.Vector2();
  const _dq = new THREE.Quaternion(), _c = new THREE.Vector3(), _x = new THREE.Vector3(), _z = new THREE.Vector3(), _m4 = new THREE.Matrix4();
  function orbStep() {
    if (state.shape !== 'orb') { pomMesh.quaternion.identity(); gtMesh.quaternion.identity(); return; }
    const target = _c.copy(camera.position); if (target.lengthSq() < 1e-8) return; target.normalize();
    const R = (2 * state.tileSize) / Math.PI, n = Math.max(1, Math.ceil(orbC.angleTo(target) / 0.03));
    const goal = target.clone();
    for (let i = 0; i < n; i++) {
      const c1 = orbC.clone().lerp(goal, 1 / (n - i)).normalize();
      _dq.setFromUnitVectors(orbC, c1); orbQ.premultiply(_dq).normalize();
      _x.set(1, 0, 0).applyQuaternion(orbQ); _z.set(0, 0, 1).applyQuaternion(orbQ);
      const d = c1.clone().sub(orbC);
      orbOff.x += R * d.dot(_x); orbOff.y -= R * d.dot(_z);
      orbC.copy(c1);
    }
    const T = texSize(); orbOff.x = ((orbOff.x % T) + T) % T; orbOff.y = ((orbOff.y % T) + T) % T;
    pomMesh.quaternion.copy(orbQ); gtMesh.quaternion.copy(orbQ);
    U.orbRotT.value.setFromMatrix4(_m4.makeRotationFromQuaternion(orbQ)); U.orbRot.value.copy(U.orbRotT.value).transpose();
    U.orbOff.value.copy(orbOff); U.orbAxis.value.copy(orbC);
  }
  function flyStep(dt) {
    const f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0), r = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const u = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    if (!f && !r && !u) return;
    camera.getWorldDirection(_fwd); _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
    _fwd.normalize(); _right.set(-_fwd.z, 0, _fwd.x);
    const speed = state.flySpeed * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1) * dt;
    _move.set(0, 0, 0).addScaledVector(_fwd, f).addScaledVector(_right, r);
    if (_move.lengthSq() > 0) _move.normalize();
    _move.y = u; _move.multiplyScalar(speed);
    if (camera.position.y + _move.y < 0.02) _move.y = 0.02 - camera.position.y;      // stay above the surface
    camera.position.add(_move); controls.target.add(_move);
  }

  // ---- loop ----------------------------------------------------------------------------------
  let last = performance.now(), ema = 16, frameNo = 0, gpuMs = null;
  renderer.setAnimationLoop(() => {
    if (benchRunning || !res) return;
    const now = performance.now(); const dt = Math.min((now - last) / 1000, 0.1); ema = ema * 0.95 + (now - last) * 0.05; last = now;
    flyStep(dt);
    orbStep();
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

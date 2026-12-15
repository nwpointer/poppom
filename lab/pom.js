// TSL implementation of all intersection methods + shared shading. One material per mode so each compiled shader
// carries only its own code (keeps register pressure / incremental-cost measurements honest).
import * as THREE from 'three/webgpu';
import { ATLAS6, ATLASCYL } from './procedural.js';
import {
  Fn, float, int, uint, bool, vec2, vec3, vec4, uvec2, ivec2, uniform, texture, storage, attribute, cross,
  positionWorld, positionLocal, cameraPosition,
  normalize, dot, length, max, min, abs, floor, fract, clamp, mix, sqrt, pow,
  select, smoothstep, exp2, log2, atan, screenUV, screenCoordinate, screenSize, mod, Continue, varying, If, Loop, Break, Discard, dFdx, dFdy,
} from 'three/tsl';

export const MODES = [
  { id: 'normal', label: '0 Normal map only (baseline)' },
  { id: 'parallax', label: '1 Parallax offset (1 tap)' },
  { id: 'linear', label: '2 Linear POM' },
  { id: 'linear-refine', label: '3 Linear POM + binary refine' },
  { id: 'cone', label: '4 Cone stepping (relaxed scale)' },
  { id: 'cone-opt', label: '4b Cone stepping (optimised)' },
  { id: 'cone-far', label: '4c Cone (low cost: distance falloff)' },
  { id: 'maxmip', label: '5 Max-mip hierarchical (exact patch)' },
  { id: 'maxmip-opt', label: '5b Max-mip (optimised)' },
  { id: 'reference', label: '6 Reference (max-mip, high cap)' },
  { id: 'cache-nearest', label: '7 Directional cache: nearest' },
  { id: 'cache-bilinear', label: '8 Directional cache: bilinear' },
  { id: 'cache-refine', label: '9 Directional cache + local refine' },
  { id: 'cache-start', label: '10 Directional cache: conservative start + max-mip' },
  { id: 'clip', label: 'M1 Mesh, detail fades with distance (LOD blocks)' },
  { id: 'hybrid', label: 'H1 Mesh near + 4b cone far' },
  { id: 'hybrid-far', label: 'H2 Mesh near + 4c cone far' },
  { id: 'geometry', label: 'GT Dense displaced mesh' },
];
export const CD_B = 32;          // quads per side of a distance-LOD mesh block
export const DEBUGS = ['shaded', 'iterations', 'depth', 'error', 'fallback', 'falloff'];

export const U = {
  frame: uniform(0),            // frame counter (benchmark; OPT.refresh)
  prevVP: uniform(new THREE.Matrix4()),   // previous frame's view-projection (OPT.reproj)
  // 4c: quality falls off between farStart and farEnd metres from the camera. At full falloff the tracer uses a
  // height LOD farLod levels coarser, at most farSteps march steps and farRefine refine taps, and the
  // displacement depth is scaled by farDisp.
  // Defaults are the low-cost setting chosen by eye: ~17-19% cheaper than 4b at 2880x1864 on the horizon scene.
  farStart: uniform(1), farEnd: uniform(8), farLod: uniform(4), farSteps: uniform(3), farRefine: uniform(1), farDisp: uniform(0),
  // M1 / H1 / H2 (distance-LOD mesh, see main.js selectCd): level k blocks are used out to cdR0 * 2^k metres and
  // their vertices morph to the level k+1 grid over the last (1 - cdMorph) of that range. cdPx = target quad size in
  // pixels (CPU side). Hybrids draw the mesh within hybR metres (horizontal) of the camera and POM beyond, with the
  // switch dithered over the last hybBand metres.
  terrR: uniform(20),   // terrain option: distance (m) within which the ray follows the terrain exactly (main.js: where the depth is terrPx pixels)
  terrPx: uniform(8),
  cdCamY: uniform(1),   // camera height above the ground under it (LOD distance = horizontal distance + this)
  cdR0: uniform(2), cdMorph: uniform(0.75), cdPx: uniform(2), hybR: uniform(3), hybBand: uniform(0.5),
  bandLo: uniform(0), bandHi: uniform(1e9),   // OPT.band: only ground this far (m, horizontal) from the camera is drawn
  histSnap: uniform(0.1),       // temporal: lookups this close (pixels) to a history texel centre read it alone
  tempMargin: uniform(2),       // temporal: start this many quarter-pixels above last frame's hit
  scale: uniform(0.05),          // displacement depth in metres
  uvScale: uniform(1),           // 1 / tileSize
  uvOffset: uniform(0),
  shadowSoft: uniform(0.25),        // self-shadow edge width, in tan(elevation) of the light
  shadowStrength: uniform(1),
  lightDir: uniform(new THREE.Vector3(0.45, 0.7, 0.3).normalize()),
  steps: uniform(32),            // linear POM steps
  coneSteps: uniform(24),
  relax: uniform(2),             // cone-ratio multiplier (1 = conservative)
  maxIter: uniform(64),          // max-mip iteration cap
  cacheK: uniform(8),
  cacheSmax: uniform(0.3),
  cacheNc: uniform(1),
  refineDelta: uniform(0.04),
  fadeLo: uniform(0.5),          // projected parallax (pixels) below which displacement fades out
  fadeHi: uniform(3),
  lodOn: uniform(1),
  // 'orb' shape (a dome that turns to face the camera): rotation world -> dome-local and back, the texture offset in
  // metres that keeps the texture still under the centre of view, and the dome's axis in world space
  orbRot: uniform(new THREE.Matrix3()), orbRotT: uniform(new THREE.Matrix3()), orbOff: uniform(new THREE.Vector2()), orbAxis: uniform(new THREE.Vector3(0, 1, 0)),
  seamHeight: uniform(1),            // sphere wrap: 1 = height-based blend across face boundaries, 0 = linear cross-fade
  tile: uniform(1),                  // width of one cube / sphere face or cylinder band (m); the texture period unless atlasOn
  atlasOn: uniform(0),               // 1 = six-face texture (cobble6): every cube / cube-sphere face reads its own cell
  cylOn: uniform(0),                 // 1 = cylinder texture (cobbleCyl): side and caps read their own parts of it
  edgeRound: uniform(0.1),           // cube with continuous edges: rounding radius of its edges and corners (m)
  seamBand: uniform(0.15),          // sphere wrap: share of a cube-sphere face (towards its edge) over which neighbours blend in
  lodBias: uniform(0),           // height LOD for 4b/5b: level = floor(log2(texels per pixel) + bias)
  iterScale: uniform(64),
  errScalePx: uniform(2),
  planeHalf: uniform(1),         // half the plane's side in metres (silhouette edge clipping)
  accThrPx: uniform(0.5),        // CLI benchmark: a pixel counts as accurate below this reprojected error
};

// Switches for the optimised variants (4b / 5b), so each one can be measured on its own (CLI: --opts a,b,...).
export const OPT = {
  plane: true,    // max-mip: before descending, jump the ray to the cell's max-height plane
  ascent: true,   // max-mip: after leaving a cell, go up a level only if the parent's boundary was crossed too
  patch: true,    // max-mip: leaf patch coefficients from one storage-buffer load instead of 4 texture samples
  // The two cone switches trade accuracy for speed, so they are off unless asked for (cone-opt@tol, cone-opt@secant+tol).
  secant: false,  // cone: 3-tap secant/bisection refine instead of a 6-tap binary search once the surface is bracketed
  // relaxed / dir / mul: measured slower AND less accurate than conservative x relax on both test textures (the
  // cones come out barely wider, and the 8-byte texel costs more than it saves), so they are off. They need the
  // relaxed bake: load the page with ?relaxed=1 (the CLI adds it when a mode asks for `relaxed`).
  relaxed: false, // cone: properly relaxed cone map (buildRelaxedCones) instead of conservative cones x the relax slider
  dir: false,     // cone: with relaxed, use the cone of the ray's azimuth sector (3 sectors) instead of the narrowest
  // exact / cap: measured. exact is slower and less accurate than the 6-tap binary (the root is often outside the
  // cells tried, and the buffer load costs more than taps of an already-cached texture). cap saves ~3% for ~0.2 pt.
  exact: false,   // cone: after overshooting, 2 binary taps then an analytic bilinear-patch solve (1 buffer load) instead of 6 taps
  cap: false,     // cone: step budget = 4 + max parallax in pixels (capped by the cone steps slider)
  capHalf: false, // (experiment) with cap: 4 + half the parallax in pixels
  // filt: measured ~8% faster on cobble at equal accuracy WITH the relax multiplier; without it (x1) it needs more
  // steps than the budget allows and accuracy drops, so both are on.
  filt: true,     // cone: noise-tolerant cones (bumps below the bake's coneEps = 0.04 ignored)
  filtMul: true,  // cone: with filt, still apply the relax multiplier
  // temporal (CLI benchmark only; needs a history target, see bench.js): start the cone march just above last
  // frame's hit depth, kept in the previous frame's alpha. Use as temporal+reproj+hmin. Measured at 2880x1864:
  // accuracy within ~0.4 pt of no-temporal on cobble still or moving; 12-28% faster with a still camera, but
  // 3-14% SLOWER on cobble once the camera moves (depth-edge pixels march from the shallower neighbour and those
  // scattered long marches cost more than the short ones save). Off.
  band: false,    // (measurement) draw only the distance band U.bandLo..U.bandHi; see `bench --bands`
  temporal: false,
  reproj: false,  // with temporal: look the history up where this pixel's hit was on screen last frame (U.prevVP)
  hmin: false,    // with temporal: guess = shallowest of the history texels around the lookup (safe at depth edges)
  bracket: false, // (experiment) with temporal: the first prototype's bracket-and-bisect shortcut; lands on any crossing
  refreshPx: false, // (experiment) with refresh: stagger per pixel instead of per 16x16 block (much slower: divergence)
  refresh: false, // with temporal: every pixel ignores its history on 1 frame in 8 (staggered), so a wrong lock cannot persist
  f16: false,     // (benchmark) render this mode to the same RGBA16F target temporal needs, for a fair ms comparison
  taps4: false,   // cone: 4 binary refine taps instead of 6
  compact: true,  // cone: 8-bit height + sqrt-encoded 8-bit cone (2 bytes per texel instead of 4)
  mul: false,     // cone: with relaxed, also apply the relax slider's multiplier
  lod: true,      // cone: trace the height field's mip level that matches the pixel footprint (see U.lodBias)
  lodMip: false,  // max-mip: same. Off by default: measured no speed-up on the minor axis and it costs accuracy
  lodMinor: true, // LOD from the pixel footprint's minor axis (like anisotropic filtering); off = major axis: faster, blurrier
  // max-mip experiments (all off by default until measured):
  pyrTex: false,  // max-mip: pyramid from an 8-bit mip-chain texture instead of a float storage buffer
  patchTex: false, // max-mip: leaf patch from an RGBA16F texture instead of the storage buffer
  coneStart: false, // max-mip: first 8 conservative cone steps (cone map x 1, never crosses the surface), then the hierarchy from there at level 1
  coneStart4: false, // the same with 4 steps
  coneStart16: false, // the same with 16 steps
  capT: true,     // max-mip: at the step cap, report where the ray has got to (still above the surface) instead of the bottom
  asc2: false,    // max-mip: after leaving a cell, go up two levels when the grandparent's boundary was crossed too
  // flat: a cell the ray is certain to hit inside (it is still in the cell at the depth of the cell's LOWEST point)
  // and whose height range is under a quarter pixel of parallax is taken as hit at its max plane: flat tops and
  // distant ground end high up the hierarchy. flat2: half a pixel.
  flat: false, flat2: false, flat4: false,
  // farCone: pixels whose footprint (short axis) is 2 texels or more are traced by the optimised cone march (4b)
  // instead: far away the hierarchy is at its most expensive and thin features are under a pixel anyway.
  // farCone2: from 4 texels. farCone0: from 1.4 texels. Needs the cone switches too (filt+filtMul+compact+lod+lodMinor).
  farCone: false, farCone2: false, farCone0: false,
  noSolve: false, // (measurement) max-mip: at a leaf take the cell's max plane as the hit, no patch solve
  pix: false,     // max-mip: stop descending at cells of half a pixel and take the cell's max plane as the hit
  pix1: false,    // max-mip: the same at cells of a whole pixel
  tol: false,     // cone: stop once the ray is within a quarter pixel of the surface (then extrapolate to it)
};
export const OPT_DEFAULT = { ...OPT };

// previous frame (rgb = colour, a = hit depth t) for OPT.temporal; the benchmark swaps .value every frame
export const HIST = texture(new THREE.Texture());

const heat = Fn(([x]) => {
  const v = clamp(x, 0, 1);
  return vec3(
    clamp(float(1.5).sub(abs(v.mul(4).sub(3))), 0, 1),
    clamp(float(1.5).sub(abs(v.mul(4).sub(2))), 0, 1),
    clamp(float(1.5).sub(abs(v.mul(4).sub(1))), 0, 1));
});

const MAXLIN = 128, MAXCONE = 64, MAXMIP_CAP = 128, REF_CAP = 384;

// Methods whose tracer can follow a curved ray (silhouettes on cylinder / sphere). The cache lookups 7/8/9 are baked
// for straight rays and single-tap parallax does not trace, so those only get edge clipping.
export const CURVED_OK = new Set(['linear', 'linear-refine', 'cone', 'cone-opt', 'cone-far', 'maxmip', 'maxmip-opt', 'reference', 'cache-start']);

// curved = true builds tracers that take a curvature coefficient cK and an end parameter tEnd:
//   on a surface with normal curvature k along the ray, the surface falls away from the tangent plane, so the ray's
//   depth below the (curved) top surface after flat-depth parameter t is  D(t) = t - cK t^2  instead of t.
//   The ray reaches the floor (D = 1) only if cK <= 1/4; otherwise it turns around and leaves the shell at t = 1/cK.
// curved = false compiles exactly the original straight-ray code.
// Shading switches read when a material is built (main.js sets them, and keys its material cache on them).
export const SHADE = { shadow: false, terrain: false, terrTrace: false };
export const TERR = texture(new THREE.Texture());   // terrain shape: its height in metres over the plane (main.js swaps .value)
const HORIZON_MAX = 64;   // must match cpuAccel.js

function makeShared(res, curved = false) {
  const D = (t, cK) => (curved ? t.sub(cK.mul(t).mul(t)) : t);
  const TEND = (tEnd) => (curved ? tEnd : float(1));
  const N = res.N;
  const hN = texture(res.heightTex);
  const cN = texture(res.coneTex);
  const aN = texture(res.albedoTex);
  const nN = texture(res.normalTex);
  const Hs = (p) => hN.sample(p).level(float(0)).x;          // bilinear height, explicit LOD 0

  const shade = (hitUV, uvDx, uvDy, V, fr) => {
    const alb = aN.sample(hitUV).grad(uvDx, uvDy).rgb;
    const nt = nN.sample(hitUV).grad(uvDx, uvDy).rgb.mul(2).sub(1);
    const n = normalize(fr.T.mul(nt.x).add(fr.B.mul(nt.y)).add(fr.N.mul(nt.z)));
    const L = U.lightDir;
    let ndl = max(dot(n, L), 0);
    if (SHADE.shadow) {
      // Horizon-map self-shadow: 2 taps, no ray march. The bake stores, per texel and for 8 azimuths, the steepest
      // slope up to anything in that direction; the point is lit if the light stands higher than that horizon in
      // its own azimuth (interpolated between the two nearest baked ones).
      const Lt = vec3(dot(L, fr.T), dot(L, fr.B), dot(L, fr.N));
      const tanL = Lt.z.div(max(length(Lt.xy), 1e-4));
      const sector = atan(Lt.y, Lt.x).mul(4 / Math.PI);                    // azimuth in units of 45 degrees, -4..4
      const wgt = (k) => max(float(1).sub(abs(mod(sector.sub(k).add(12), 8).sub(4))), 0);
      const qa = texture(res.horATex).sample(hitUV).grad(uvDx, uvDy), qb = texture(res.horBTex).sample(hitUV).grad(uvDx, uvDy);
      const sl = dot(qa.mul(qa), vec4(wgt(0), wgt(1), wgt(2), wgt(3))).add(dot(qb.mul(qb), vec4(wgt(4), wgt(5), wgt(6), wgt(7)))).mul(HORIZON_MAX);
      const tanH = sl.mul(U.scale).mul(U.uvScale);
      const lit = smoothstep(U.shadowSoft.mul(-0.25), U.shadowSoft.mul(0.75), tanL.sub(tanH));
      ndl = ndl.mul(mix(float(1), lit, U.shadowStrength));
    }
    const Hh = normalize(L.add(V));
    const spec = pow(max(dot(n, Hh), 0), 48).mul(0.25).mul(ndl);
    // share of sky light: linear for normals facing up, squared below the horizontal, so that a normal tilted a
    // little away from straight down (the bevel round a stone on an underside) picks up almost no sky yet and does
    // not show as a pale ring round the stone's bounce-lit top
    const up = n.y.mul(0.5).add(0.5), hemi = select(n.y.lessThan(0), up.mul(up).mul(2), up);
    // ambient: sky light from above fading to a dim warm bounce from below (not to black, or everything facing down
    // on the underside of a shape, the tops of its stones first, would come out as black holes)
    return alb.mul(vec3(1.0, 0.95, 0.85).mul(ndl).mul(2.2).add(mix(vec3(0.1, 0.095, 0.085), vec3(0.25, 0.3, 0.4), hemi))).add(spec);
  };

  const binary = (uv0, s, lo, hi, n, depth = (t) => t) => {
    Loop(n, () => {
      const mid = lo.add(hi).mul(0.5);
      const gm = depth(mid).add(Hs(uv0.add(s.mul(mid)))).sub(1);
      If(gm.greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
    });
  };

  // ---- 1: single-tap parallax ------------------------------------------------------------------
  const parallax = Fn(([uv0, s]) => vec3(float(1).sub(Hs(uv0)), 1, 0));

  // ---- 2/3: linear march (+ binary refine) -----------------------------------------------------
  const makeLinear = (refine) => Fn(([uv0, s, cK, tEnd]) => {
    const TE = TEND(tEnd), dep = (t) => D(t, cK);
    const dt = TE.div(U.steps);
    const t = float(0).toVar();
    const gPrev = Hs(uv0).sub(1).toVar();
    const lo = float(0).toVar(), hi = float(1).toVar(), fr = float(0).toVar();
    const found = float(0).toVar(), it = float(0).toVar();
    Loop(MAXLIN, ({ i }) => {
      If(float(i).greaterThanEqual(U.steps), () => { Break(); });
      const tn = t.add(dt);
      const g = dep(tn).add(Hs(uv0.add(s.mul(tn)))).sub(1);
      it.addAssign(1);
      If(g.greaterThanEqual(0), () => {
        lo.assign(t); hi.assign(tn); found.assign(1);
        fr.assign(gPrev.negate().div(max(g.sub(gPrev), 1e-6)));
        Break();
      });
      t.assign(tn); gPrev.assign(g);
    });
    const tRes = float(TE).toVar();
    If(found.greaterThan(0.5), () => {
      if (refine) { binary(uv0, s, lo, hi, 6, dep); tRes.assign(lo.add(hi).mul(0.5)); }
      else tRes.assign(lo.add(hi.sub(lo).mul(fr)));
    });
    return vec3(tRes, it, 0);
  });

  // ---- 4: cone stepping with ratio scale + binary refine ---------------------------------------
  const cone = Fn(([uv0, s, cK, tEnd]) => {
    const TE = TEND(tEnd), rayDepth = (t) => D(t, cK);
    const sLen = max(length(s), 1e-5);
    const t = float(0).toVar(), tPrev = float(0).toVar();
    const lo = float(0).toVar(), hi = float(1).toVar(), hit = float(0).toVar(), it = float(0).toVar();
    Loop(MAXCONE, ({ i }) => {
      If(float(i).greaterThanEqual(U.coneSteps), () => { Break(); });
      if (curved) If(t.greaterThanEqual(TE), () => { Break(); });
      const d = cN.sample(uv0.add(s.mul(t))).level(float(0));   // x = height, y = cone ratio
      const dep = float(1).sub(d.x);
      it.addAssign(1);
      If(rayDepth(t).greaterThanEqual(dep), () => { lo.assign(tPrev); hi.assign(t); hit.assign(1); Break(); });
      const c = d.y.mul(U.relax);
      const dtt = max(c.mul(dep.sub(rayDepth(t))).div(sLen.add(c)), 1e-3);   // a slower-descending ray stays in the cone longer, so this stays safe
      tPrev.assign(t);
      t.assign(min(t.add(dtt), TE));
    });
    const tRes = t.toVar();
    If(hit.greaterThan(0.5), () => { binary(uv0, s, lo, hi, 6, rayDepth); tRes.assign(lo.add(hi).mul(0.5)); });
    return vec3(tRes, it, 0);
  });

  // ---- 5/6: hierarchical max-mip traversal with exact bilinear-patch solve ---------------------
  const pyr = storage(res.pyrAttr, 'float', res.pyrCount).toReadOnly();
  const makeMaxMip = (capNode, CAPC) => Fn(([uv0, s, tStart, cK, tEnd]) => {
    const TE = TEND(tEnd);
    const Nf = float(N);
    const q0 = fract(uv0).mul(Nf).sub(0.5);                  // texel space, texel k centre at k
    const st = s.mul(Nf);                                     // texels per unit depth
    const maxAbs = max(abs(st.x), abs(st.y));
    const eps = min(float(1e-3).div(max(maxAbs, 1e-6)), 1e-3);
    const Lmax = float(Math.log2(N));
    const L = clamp(floor(log2(max(maxAbs, 1))), 0, Lmax).toVar();
    const t = float(tStart).toVar(), tRes = float(TE).toVar(), it = float(0).toVar();
    Loop(CAPC, ({ i }) => {
      If(float(i).greaterThanEqual(capNode).or(t.greaterThanEqual(TE)), () => { Break(); });
      it.addAssign(1);
      const q = q0.add(st.mul(t));
      const cs = exp2(L);
      const cell = floor(q.div(cs));
      const S = Nf.div(cs);
      const cw = cell.sub(S.mul(floor(cell.div(S))));
      const off = float(N * N).sub(S.mul(S)).mul(4).div(3);
      const H = pyr.element(off.add(cw.y.mul(S)).add(cw.x).toInt());
      const lo = cell.mul(cs), hi = lo.add(cs);
      const tx = select(st.x.greaterThan(0), hi.x.sub(q0.x).div(st.x),
        select(st.x.lessThan(0), lo.x.sub(q0.x).div(st.x), float(1e9)));
      const ty = select(st.y.greaterThan(0), hi.y.sub(q0.y).div(st.y),
        select(st.y.lessThan(0), lo.y.sub(q0.y).div(st.y), float(1e9)));
      const tEx = max(min(min(tx, ty), TE), t);
      // deepest the ray gets while crossing this cell: D peaks at t = 1/(2 cK), then the ray climbs back out
      const dMax = curved ? D(clamp(select(cK.greaterThan(1e-6), float(0.5).div(max(cK, 1e-6)), float(1e9)), t, tEx), cK) : tEx;
      If(dMax.lessThan(float(1).sub(H)), () => {
        t.assign(tEx.add(eps));
        L.assign(min(L.add(1), Lmax));
      }).ElseIf(L.greaterThan(0.5), () => {
        L.subAssign(1);
      }).Else(() => {
        const px = (dx, dy) => Hs(cell.add(vec2(dx + 0.5, dy + 0.5)).div(Nf));
        const h00 = px(0, 0), h10 = px(1, 0), h01 = px(0, 1), h11 = px(1, 1);
        const xl = q.x.sub(cell.x), yl = q.y.sub(cell.y);
        const dX = h10.sub(h00), dY = h01.sub(h00), dXY = h11.sub(h10).sub(h01).add(h00);
        const a = st.x, b = st.y;
        const A = h00.add(dX.mul(xl)).add(dY.mul(yl)).add(dXY.mul(xl).mul(yl));
        const B = dX.mul(a).add(dY.mul(b)).add(dXY.mul(xl.mul(b).add(yl.mul(a))));
        // height along the ray is quadratic in tau; the curved depth D(t + tau) adds (1 - 2 cK t) tau - cK tau^2
        const C = curved ? dXY.mul(a).mul(b).sub(cK) : dXY.mul(a).mul(b);
        const f0 = D(t, cK).add(A).sub(1), bq = curved ? B.add(1).sub(cK.mul(t).mul(2)) : B.add(1);
        const tau = float(1e9).toVar();
        If(f0.greaterThanEqual(0), () => { tau.assign(0); })
          .ElseIf(abs(C).lessThan(1e-7), () => {
            If(bq.greaterThan(1e-7), () => { tau.assign(f0.negate().div(bq)); });
          })
          .Else(() => {
            const disc = bq.mul(bq).sub(C.mul(f0).mul(4));
            If(disc.greaterThanEqual(0), () => {
              const sq = sqrt(disc);
              const q2 = select(bq.greaterThanEqual(0), bq.add(sq), bq.sub(sq)).mul(-0.5);
              const r1 = q2.div(C);
              const r2 = f0.div(select(abs(q2).lessThan(1e-12), float(1e-12), q2));
              const rLo = min(r1, r2), rHi = max(r1, r2);
              tau.assign(select(rLo.greaterThanEqual(0), rLo, select(rHi.greaterThanEqual(0), rHi, float(1e9))));
            });
          });
        If(tau.lessThanEqual(tEx.sub(t).add(1e-6)), () => { tRes.assign(min(t.add(tau), TE)); Break(); });
        t.assign(tEx.add(eps));
      });
    });
    return vec3(tRes, it, 0);
  });
  const maxmipFrom = makeMaxMip(U.maxIter, MAXMIP_CAP);
  const referenceFrom = makeMaxMip(float(REF_CAP), REF_CAP);
  const maxmip = (uv0, s, cK, tEnd) => maxmipFrom(uv0, s, float(0), cK, tEnd);
  const reference = (uv0, s, cK, tEnd) => referenceFrom(uv0, s, float(0), cK, tEnd);
  const maxmipFlat = (uv0, s) => maxmipFrom(uv0, s, float(0), float(0), float(1));   // straight ray regardless

  // ---- 5b: max-mip, optimised -----------------------------------------------------------------
  // Same hierarchy and exact leaf solve as 5. Differences, line by line:
  //  * reciprocal slope and the entry-side offsets are hoisted out of the loop (no per-iteration divides/selects);
  //    exactly axis-aligned rays are nudged by 1e-6 texel so the reciprocal is finite;
  //  * level, cell and pyramid offset use integer shifts / masks instead of exp2 / floor / divide;
  //  * OPT.plane, OPT.ascent, OPT.patch as described on OPT.
  const patchBuf = storage(res.patchAttr, 'vec4', res.patchAttr.count).toReadOnly();
  const minBuf = storage(res.minAttr, 'float', res.minAttr.count).toReadOnly();
  const maxmipOpt = Fn(([uv0, s, cK, tEnd, tolT, lodF, fpTex]) => {
    const hyb = OPT.farCone || OPT.farCone2 || OPT.farCone0, out = vec3(0).toVar();
    const hierarchy = () => {
    const TE = TEND(tEnd), LMAX = Math.log2(N);
    // OPT.lodMip: trace level kL of the height LOD chain = a field of Nk x Nk texels with its own pyramid and patches
    const kL = OPT.lodMip ? uint(lodF).toVar() : uint(0);
    const Nk = OPT.lodMip ? uint(N).shiftRight(kL).toVar() : uint(N);
    const Nf = OPT.lodMip ? float(Nk).toVar() : float(N);
    const N2 = Nk.mul(Nk);
    const LMAXk = OPT.lodMip ? uint(LMAX).sub(kL).toVar() : uint(LMAX);
    const pyrBase = OPT.lodMip ? uint(N * N).sub(N2).mul(16).sub(kL.mul(3)).div(9).toVar() : uint(0);    // sum of the finer pyramids
    const patchBase = OPT.lodMip ? uint(N * N).sub(N2).mul(4).div(3).toVar() : uint(0);
    const q0 = fract(uv0).mul(Nf).sub(0.5).toVar();
    const st0 = s.mul(Nf);
    const st = vec2(select(abs(st0.x).lessThan(1e-6), float(1e-6), st0.x), select(abs(st0.y).lessThan(1e-6), float(1e-6), st0.y)).toVar();
    const inv = vec2(1).div(st).toVar();
    const hiSide = vec2(select(st.x.greaterThan(0), float(1), float(0)), select(st.y.greaterThan(0), float(1), float(0))).toVar();
    const maxAbs = max(abs(st.x), abs(st.y));
    const eps = min(float(1e-3).div(maxAbs), 1e-3).toVar();
    const L = min(uint(clamp(floor(log2(max(maxAbs, 1))), 0, LMAX)), LMAXk).toVar();
    const t = float(0).toVar(), tRes = float(TE).toVar(), it = float(0).toVar();
    if (!curved && (OPT.coneStart || OPT.coneStart4 || OPT.coneStart16)) {
      const sLen = max(length(s), 1e-5), ct = texture(res.coneTex);
      Loop(OPT.coneStart16 ? 16 : OPT.coneStart4 ? 4 : 8, () => {
        const d = ct.sample(uv0.add(s.mul(t))).level(float(0)), gap = float(1).sub(d.x).sub(t);
        it.addAssign(1);
        If(gap.lessThan(2e-3), () => { Break(); });
        t.addAssign(d.y.mul(gap).div(sLen.add(d.y)).mul(0.98));
      });
      L.assign(min(L, uint(1)));
    }
    // pixel footprint along its long axis, in texels (tolT = a quarter of it in t units): cells no larger than half
    // of it (pix) or all of it (pix1) are not worth descending into
    const Lpix = OPT.pix || OPT.pix1 ? uint(clamp(floor(log2(max(tolT.mul(4).mul(length(s)).mul(Nf), 1))).sub(OPT.pix1 ? 0 : 1), 0, LMAX)).toVar() : null;
    Loop(MAXMIP_CAP, ({ i }) => {
      If(float(i).greaterThanEqual(U.maxIter).or(t.greaterThanEqual(TE)), () => { if (OPT.capT) tRes.assign(min(t, TE)); Break(); });
      it.addAssign(1);
      const q = q0.add(st.mul(t));
      const cs = float(uint(1).shiftLeft(L));
      const cellf = floor(q.div(cs));
      const S = Nk.shiftRight(L);
      const cw = uvec2(ivec2(cellf)).bitAnd(uvec2(S.sub(1)));           // periodic wrap (two's complement)
      const off = pyrBase.add(N2.sub(S.mul(S)).mul(4).div(3));
      const H = OPT.pyrTex ? texture(res.pyrTex).sample(vec2(cw).add(0.5).div(float(S))).level(float(L)).x : pyr.element(off.add(cw.y.mul(S)).add(cw.x));
      const tv = cellf.add(hiSide).mul(cs).sub(q0).mul(inv);             // exit parameter per axis
      const tEx = max(min(min(tv.x, tv.y), TE), t);
      const tPlane = float(1).sub(H);
      // curved ray: deepest point while crossing this cell (D peaks at t = 1/(2 cK), then the ray climbs back out)
      const dMax = curved ? D(clamp(select(cK.greaterThan(1e-6), float(0.5).div(max(cK, 1e-6)), float(1e9)), t, tEx), cK) : tEx;
      If(dMax.lessThan(tPlane), () => {
        t.assign(tEx.add(eps));
        if (OPT.ascent) {
          // moving +: the exit edge is the parent's edge iff this cell is the odd child; moving -: iff the even one
          const exitX = tv.x.lessThanEqual(tv.y);
          const odd = select(exitX, cw.x, cw.y).bitAnd(uint(1)).equal(uint(1));
          const plus = select(exitX, hiSide.x, hiSide.y).greaterThan(0.5);
          if (OPT.asc2) {
            const two = select(exitX, cw.x, cw.y).bitAnd(uint(3)).equal(select(plus, uint(3), uint(0)));
            L.assign(min(L.add(select(odd.equal(plus), select(two, uint(2), uint(1)), uint(0))), LMAXk));
          } else L.assign(min(L.add(select(odd.equal(plus), uint(1), uint(0))), LMAXk));
        } else {
          L.assign(min(L.add(uint(1)), LMAXk));
        }
      }).ElseIf(L.greaterThan(uint(0)), () => {
        // nothing in this cell can be hit above its max: jump to where the ray reaches that depth
        // (curved: first root of D(t) = tPlane, which exists because dMax >= tPlane)
        if (OPT.flat || OPT.flat2 || OPT.flat4) {
          const Hmin = minBuf.element(off.add(cw.y.mul(S)).add(cw.x));
          If(tEx.greaterThanEqual(float(1).sub(Hmin)).and(H.sub(Hmin).lessThanEqual(tolT.mul(OPT.flat4 ? 4 : OPT.flat2 ? 2 : 1))), () => { tRes.assign(min(max(t, tPlane), TE)); Break(); });
        }
        if (OPT.pix || OPT.pix1) If(L.lessThanEqual(Lpix), () => { tRes.assign(min(max(t, tPlane), TE)); Break(); });
        if (OPT.plane) t.assign(max(t, curved ? tPlane.mul(2).div(float(1).add(sqrt(max(float(1).sub(cK.mul(tPlane).mul(4)), 0)))) : tPlane));
        L.subAssign(uint(1));
      }).Else(() => {
        if (OPT.noSolve) { tRes.assign(min(max(t, tPlane), TE)); Break(); }
        let h00, dX, dY, dXY;
        if (OPT.patchTex) {
          const P = texture(res.patchTex).sample(vec2(cw).add(0.5).div(Nf)).level(float(0));
          h00 = P.x; dX = P.y; dY = P.z; dXY = P.w;
        } else if (OPT.patch || OPT.lodMip) {
          const P = patchBuf.element(patchBase.add(cw.y.mul(Nk)).add(cw.x));
          h00 = P.x; dX = P.y; dY = P.z; dXY = P.w;
        } else {
          const px = (dx, dy) => Hs(cellf.add(vec2(dx + 0.5, dy + 0.5)).div(Nf));
          const h10 = px(1, 0), h01 = px(0, 1), h11 = px(1, 1);
          h00 = px(0, 0); dX = h10.sub(h00); dY = h01.sub(h00); dXY = h11.sub(h10).sub(h01).add(h00);
        }
        const xl = q.x.sub(cellf.x), yl = q.y.sub(cellf.y);
        const a = st.x, b = st.y;
        const A = h00.add(dX.mul(xl)).add(dY.mul(yl)).add(dXY.mul(xl).mul(yl));
        const B = dX.mul(a).add(dY.mul(b)).add(dXY.mul(xl.mul(b).add(yl.mul(a))));
        const C = curved ? dXY.mul(a).mul(b).sub(cK) : dXY.mul(a).mul(b);
        const f0 = D(t, cK).add(A).sub(1), bq = curved ? B.add(1).sub(cK.mul(t).mul(2)) : B.add(1);
        const tau = float(1e9).toVar();
        If(f0.greaterThanEqual(0), () => { tau.assign(0); })
          .ElseIf(abs(C).lessThan(1e-7), () => {
            If(bq.greaterThan(1e-7), () => { tau.assign(f0.negate().div(bq)); });
          })
          .Else(() => {
            const disc = bq.mul(bq).sub(C.mul(f0).mul(4));
            If(disc.greaterThanEqual(0), () => {
              const sq = sqrt(disc);
              const q2 = select(bq.greaterThanEqual(0), bq.add(sq), bq.sub(sq)).mul(-0.5);
              const r1 = q2.div(C);
              const r2 = f0.div(select(abs(q2).lessThan(1e-12), float(1e-12), q2));
              const rLo = min(r1, r2), rHi = max(r1, r2);
              tau.assign(select(rLo.greaterThanEqual(0), rLo, select(rHi.greaterThanEqual(0), rHi, float(1e9))));
            });
          });
        If(tau.lessThanEqual(tEx.sub(t).add(1e-6)), () => { tRes.assign(min(t.add(tau), TE)); Break(); });
        t.assign(tEx.add(eps));
      });
    });
      out.assign(vec3(tRes, it, 0));
    };
    if (hyb) If(fpTex.greaterThanEqual(OPT.farCone2 ? 4 : OPT.farCone0 ? 1.4 : 2), () => { out.assign(coneOpt(uv0, s, cK, tEnd, tolT, lodF, float(0), float(0))); }).Else(hierarchy);
    else hierarchy();
    return out;
  });

  // ---- 4b: cone stepping, optimised -------------------------------------------------------------
  // Same cone map and step rule as 4. Differences:
  //  * every tap (march and refine) reads the packed height+cone texture, so the refine stays in the same texels;
  //  * the signed gap g = t - depth is carried between steps, so the refine needs no extra taps to start;
  //  * OPT.tol: stop when the remaining gap projects to under a quarter pixel (tolT, in t units);
  //  * OPT.secant: after overshooting (relaxed cones), 1 extra tap + two secant estimates replace 6 binary taps.
  const makeConeOpt = (far) => Fn(([uv0, s, cK, tEnd, tolT, lodF, tHist, farQ]) => {
    const TE = TEND(tEnd), lvl = OPT.lod ? lodF : float(0);                 // mip k of the cone texture = cone map of LOD k
    const sLen = max(length(s), 1e-5).toVar();
    // texture: packed (height, cone) or, relaxed, (height, cone sector 0..2). The sector is fixed for the whole ray.
    const tex = OPT.relaxed ? texture(res.coneDirTex) : OPT.filt ? texture(res.cone8FTex) : OPT.compact ? texture(res.cone8Tex) : cN;
    const sector = OPT.relaxed && OPT.dir ? floor(fract(atan(s.y, s.x).div(2 * Math.PI).add(1 / 6)).mul(3)).toVar() : null;
    const pick = sector ? vec3(select(sector.lessThan(0.5), float(1), float(0)), select(sector.greaterThan(0.5).and(sector.lessThan(1.5)), float(1), float(0)), select(sector.greaterThan(1.5), float(1), float(0))).toVar() : null;
    const ratio = (d) => {
      if (!OPT.relaxed && OPT.filt) return OPT.filtMul ? d.y.mul(d.y).mul(U.relax.mul(16)) : d.y.mul(d.y).mul(16);
      if (!OPT.relaxed) return OPT.compact ? d.y.mul(d.y).mul(U.relax.mul(16)) : d.y.mul(U.relax);
      const c = sector ? dot(d.yzw, pick) : min(d.y, min(d.z, d.w));
      return OPT.mul ? c.mul(U.relax) : c;
    };
    const tol = OPT.tol ? tolT : float(0);
    const t = float(0).toVar(), tPrev = float(0).toVar(), g = float(-1).toVar(), gPrev = float(-1).toVar(), it = float(0).toVar();
    const tRes = float(0).toVar(), done = float(0).toVar();
    const gapTap = (tt) => D(tt, cK).add(tex.sample(uv0.add(s.mul(tt))).level(lvl).x).sub(1);
    // OPT.temporal: start the same cone march a little above last frame's hit instead of at the top. The march finds
    // the first crossing after its start, so nothing is skipped as long as the start is above the surface; if the
    // first tap is already inside the surface the guess was stale and the march restarts from the top. While the
    // guess is live the minimum step is a quarter pixel, so the march cannot crawl along a nearby surface.
    const live = float(0).toVar();
    if (OPT.temporal && !OPT.bracket) {
      If(tHist.greaterThan(0), () => {
        const lo = max(tHist.sub(tolT.mul(U.tempMargin)), 0);
        t.assign(lo); tPrev.assign(lo); live.assign(1);
      });
    }
    if (OPT.temporal && OPT.bracket) {
      If(tHist.greaterThan(0), () => {
        const lo = max(tHist.sub(tolT.mul(2)), 0).toVar(), hi = min(tHist.add(tolT.mul(2)), TE).toVar();
        const gl = gapTap(lo).toVar(), gh = gapTap(hi).toVar();
        it.addAssign(2);
        If(gl.lessThan(0).and(gh.greaterThanEqual(0)), () => {
          Loop(3, () => {
            const mid = lo.add(hi).mul(0.5).toVar();
            If(gapTap(mid).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          });
          tRes.assign(lo.add(hi).mul(0.5)); it.addAssign(3); done.assign(1);
        }).ElseIf(gl.lessThan(0), () => { t.assign(hi); tPrev.assign(hi); gPrev.assign(gh); });
      });
    }
    // OPT.cap: a pixel whose whole parallax range is a few pixels cannot use 24 steps' worth of precision.
    // 0.25 / tolT = |slope| / footprint = the largest possible parallax shift for this pixel, in pixels.
    const budget0 = OPT.cap ? min(U.coneSteps, float(0.25).div(max(tolT, 1e-6)).mul(OPT.capHalf ? 0.5 : 1).add(4)) : U.coneSteps;
    const budget = far ? min(budget0, floor(mix(U.coneSteps, U.farSteps, farQ).add(0.5))).toVar() : OPT.cap ? budget0.toVar() : budget0;
    const refineN = far ? floor(mix(float(6), U.farRefine, farQ).add(0.5)).toVar() : null;   // 4c: fewer refine taps far away
    Loop(MAXCONE, ({ i }) => {
      If(float(i).greaterThanEqual(budget).or(done.greaterThan(0.5)), () => { Break(); });
      if (curved) If(t.greaterThanEqual(TE), () => { Break(); });
      const d = tex.sample(uv0.add(s.mul(t))).level(lvl);
      it.addAssign(1);
      g.assign(D(t, cK).add(d.x).sub(1));                       // < 0 above the surface
      if (OPT.temporal && !OPT.bracket) {
        If(live.greaterThan(0.5).and(g.greaterThanEqual(0)).and(t.lessThanEqual(tPrev)), () => {   // stale guess
          live.assign(0); t.assign(0); tPrev.assign(0); g.assign(-1); Continue();
        });
      }
      If(g.greaterThanEqual(tol.negate()), () => { Break(); });
      const c = ratio(d);
      tPrev.assign(t); gPrev.assign(g);
      t.assign(min(t.add(max(c.mul(g.negate()).div(sLen.add(c)), OPT.temporal && !OPT.bracket ? select(live.greaterThan(0.5), max(tolT, 1e-3), float(1e-3)) : 1e-3)), TE));
    });
    If(done.lessThan(0.5), () => { tRes.assign(t); });
    If(done.greaterThan(0.5), () => {}).ElseIf(g.greaterThan(0).and(t.greaterThan(tPrev)), () => {       // overshot: root is in (tPrev, t]
      if (OPT.exact) {
        const lo = tPrev.toVar(), hi = t.toVar();
        Loop(2, () => {
          const mid = lo.add(hi).mul(0.5).toVar();
          If(gapTap(mid).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
        });
        it.addAssign(3);
        // analytic hit inside one bilinear patch of the traced LOD level (same solve as max-mip's leaf). Tried in
        // the cell under the bracket's start, then under its end; if the root is in neither, keep the midpoint.
        const kL = OPT.lod ? uint(lodF) : uint(0);
        const Nk = uint(N).shiftRight(kL).toVar(), Nkf = float(Nk).toVar();
        const patchBase = uint(N * N).sub(Nk.mul(Nk)).mul(4).div(3);
        const q0 = fract(uv0).mul(Nkf).sub(0.5).toVar(), st = s.mul(Nkf).toVar();
        const qLo = q0.add(st.mul(lo)).toVar(), span = hi.sub(lo).toVar();
        const found = float(0).toVar();
        tRes.assign(lo.add(hi).mul(0.5));
        const tryCell = (tc) => {
          const cellf = floor(q0.add(st.mul(tc))).toVar();
          const cw = uvec2(ivec2(cellf)).bitAnd(uvec2(Nk.sub(1)));
          const P = patchBuf.element(patchBase.add(cw.y.mul(Nk)).add(cw.x));
          const xl = qLo.x.sub(cellf.x), yl = qLo.y.sub(cellf.y), a = st.x, b = st.y;
          const A = P.x.add(P.y.mul(xl)).add(P.z.mul(yl)).add(P.w.mul(xl).mul(yl));
          const B = P.y.mul(a).add(P.z.mul(b)).add(P.w.mul(xl.mul(b).add(yl.mul(a))));
          const C = curved ? P.w.mul(a).mul(b).sub(cK) : P.w.mul(a).mul(b);
          const f0 = D(lo, cK).add(A).sub(1), bq = curved ? B.add(1).sub(cK.mul(lo).mul(2)) : B.add(1);
          const tau = float(-1).toVar();
          If(abs(C).lessThan(1e-7), () => {
            If(abs(bq).greaterThan(1e-7), () => { tau.assign(f0.negate().div(bq)); });
          }).Else(() => {
            const disc = bq.mul(bq).sub(C.mul(f0).mul(4));
            If(disc.greaterThanEqual(0), () => {
              const sq = sqrt(disc);
              const q2 = select(bq.greaterThanEqual(0), bq.add(sq), bq.sub(sq)).mul(-0.5);
              const r1 = q2.div(C), r2 = f0.div(select(abs(q2).lessThan(1e-12), float(1e-12), q2));
              const rLo = min(r1, r2), rHi = max(r1, r2);
              tau.assign(select(rLo.greaterThanEqual(-1e-4), rLo, rHi));
            });
          });
          // accept only a root inside the bracket whose hit point lies inside this cell
          const hx = xl.add(a.mul(tau)), hy = yl.add(b.mul(tau));
          const ok = tau.greaterThanEqual(-1e-4).and(tau.lessThanEqual(span.add(1e-4)))
            .and(min(hx, hy).greaterThanEqual(-0.02)).and(max(hx, hy).lessThanEqual(1.02));
          If(ok, () => { tRes.assign(lo.add(clamp(tau, 0, span))); found.assign(1); });
        };
        tryCell(lo);
        If(found.lessThan(0.5), () => { tryCell(hi); });
      } else if (OPT.secant) {
        // bracket (lo, hi) with gaps (gl < 0 <= gh): secant tap, bisection tap (robust on cliffs), secant tap, then
        // a final secant estimate from the remaining bracket
        const lo = tPrev.toVar(), hi = t.toVar(), gl = gPrev.toVar(), gh = g.toVar();
        const narrow = (tm) => {
          const gm = gapTap(tm).toVar();
          If(gm.greaterThanEqual(0), () => { hi.assign(tm); gh.assign(gm); }).Else(() => { lo.assign(tm); gl.assign(gm); });
        };
        const secantPt = () => lo.add(hi.sub(lo).mul(gl.negate()).div(max(gh.sub(gl), 1e-6)));
        narrow(secantPt().toVar());
        narrow(lo.add(hi).mul(0.5).toVar());
        narrow(secantPt().toVar());
        tRes.assign(secantPt()); it.addAssign(3);
      } else {
        const lo = tPrev.toVar(), hi = t.toVar(), nTaps = OPT.taps4 ? 4 : 6;
        Loop(nTaps, ({ i }) => {
          if (far) If(float(i).greaterThanEqual(refineN), () => { Break(); });
          // temporal: brackets are often already tiny, so stop bisecting below 1/8 pixel
          if (OPT.temporal) If(hi.sub(lo).lessThan(tolT.mul(0.5)), () => { Break(); });
          const mid = lo.add(hi).mul(0.5).toVar();
          If(gapTap(mid).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          if (OPT.temporal || far) it.addAssign(1);
        });
        tRes.assign(lo.add(hi).mul(0.5)); if (!(OPT.temporal || far)) it.addAssign(nTaps);
      }
    }).ElseIf(g.lessThan(0).and(t.greaterThan(tPrev)), () => {
      // stopped just above the surface (tolerance or step cap): the surface may still fall away along the ray, so
      // extrapolate the gap's trend to zero instead of reporting t itself (no extra tap)
      if (OPT.tol) tRes.assign(min(t.add(clamp(g.negate().mul(t.sub(tPrev)).div(max(g.sub(gPrev), 1e-6)), 0, tolT.mul(8))), TE));
    });
    return vec3(tRes, it, 0);
  });

  const coneOpt = makeConeOpt(false), coneFar = makeConeOpt(true);

  // ---- 7/8/9: directional intersection cache (Experiment A / F-lite) --------------------------
  const cacheN = res.cacheTex ? texture(res.cacheTex) : null;
  const cacheDepth = (p, layer) => cacheN.sample(p).depth(layer.toInt()).level(float(0)).x;
  const makeCache = (variant) => Fn(([uv0, s]) => {
    const K = U.cacheK, Sm = U.cacheSmax;
    const inRange = abs(s.x).lessThanEqual(Sm).and(abs(s.y).lessThanEqual(Sm));
    const tRes = float(1).toVar(), it = float(0).toVar(), fb = float(0).toVar();
    const fallback = () => { const r = maxmipFlat(uv0, s); tRes.assign(r.x); it.assign(r.y); fb.assign(1); };
    If(inRange, () => {
      const qd = clamp(s.add(Sm).div(Sm.mul(2)).mul(K.sub(1)), 0, K.sub(1));
      if (variant === 'nearest') {
        const idx = floor(qd.add(0.5));
        tRes.assign(cacheDepth(uv0, idx.y.mul(K).add(idx.x)));
        it.assign(1);
      } else {
        const i0 = min(floor(qd), K.sub(2)), f = qd.sub(i0);
        const d00 = cacheDepth(uv0, i0.y.mul(K).add(i0.x));
        const d10 = cacheDepth(uv0, i0.y.mul(K).add(i0.x).add(1));
        const d01 = cacheDepth(uv0, i0.y.add(1).mul(K).add(i0.x));
        const d11 = cacheDepth(uv0, i0.y.add(1).mul(K).add(i0.x).add(1));
        const d = mix(mix(d00, d10, f.x), mix(d01, d11, f.x), f.y);
        tRes.assign(d); it.assign(4);
        if (variant === 'refine') {
          const lo = max(d.sub(U.refineDelta), 0).toVar(), hi = min(d.add(U.refineDelta), 1).toVar();
          const gLo = lo.add(Hs(uv0.add(s.mul(lo)))).sub(1);
          const gHi = hi.add(Hs(uv0.add(s.mul(hi)))).sub(1);
          it.assign(6);
          If(gLo.lessThan(0).and(gHi.greaterThanEqual(0)), () => {
            binary(uv0, s, lo, hi, 6); tRes.assign(lo.add(hi).mul(0.5)); it.addAssign(6);
          }).Else(fallback);
        }
      }
    }).Else(fallback);
    return vec3(tRes, it, fb);
  });

  // ---- 10: cache as a conservative start depth, exact max-mip traversal from there ---------------
  // startTex texel = strict lower bound on first-hit depth for every ray in that spatial cell x slope cell
  // (see bakeStartCache), so the result is identical to plain max-mip; only the iteration count changes.
  const startN = res.startTex ? texture(res.startTex) : null;
  // The baked bound is for straight rays; a curved ray descends more slowly, so it is still a valid lower bound.
  const cacheStart = Fn(([uv0, s, cK, tEnd]) => {
    const K = U.cacheK, Sm = U.cacheSmax, Nc = U.cacheNc;
    const inRange = abs(s.x).lessThanEqual(Sm).and(abs(s.y).lessThanEqual(Sm));
    const tRes = float(1).toVar(), it = float(0).toVar(), fb = float(0).toVar();
    If(inRange, () => {
      const KC = K.sub(1);
      const ci = clamp(floor(s.add(Sm).div(Sm.mul(2)).mul(KC)), 0, KC.sub(1));
      const cellUV = floor(uv0.mul(Nc)).add(0.5).div(Nc);               // texel centre: exact value under linear filter
      const t0 = startN.sample(cellUV).depth(ci.y.mul(KC).add(ci.x).toInt()).level(float(0)).x;
      const r = maxmipFrom(uv0, s, t0, cK, tEnd);
      tRes.assign(r.x); it.assign(r.y.add(1));
    }).Else(() => { const r = maxmip(uv0, s, cK, tEnd); tRes.assign(r.x); it.assign(r.y); fb.assign(1); });
    return vec3(tRes, it, fb);
  });

  const tracers = {
    parallax,
    linear: makeLinear(false),
    'linear-refine': makeLinear(true),
    cone, maxmip, reference,
    'cone-opt': coneOpt, 'cone-far': coneFar, 'maxmip-opt': maxmipOpt,
    'cache-nearest': cacheN && makeCache('nearest'),
    'cache-bilinear': cacheN && makeCache('bilinear'),
    'cache-refine': cacheN && makeCache('refine'),
    'cache-start': startN && cacheStart,
  };
  return { shade, tracers, reference };
}

// Surface parameterisation. T = direction of +u, B = direction of +v, N = outward normal (world space, B = N x T).
//  'plane': the lab's XZ test plane; uv comes from world position so any number of tiles line up.
//  'mesh' : any mesh carrying `uv` in METRES along the surface (scaled by U.uvScale like the plane), `normal` and a
//           vec3 `tangent` attribute (see makeShape). Standard POM: the surface is treated as locally flat, so
//           curvature and rays leaving through a face edge are not modelled.
function surfaceFrame(surf) {
  if (surf === 'mesh') {
    const orb = ORB, w = (v) => (orb ? U.orbRotT.mul(v) : v);      // orb: the mesh is rotated, its texture offset
    const N = normalize(w(attribute('normal', 'vec3'))), T = normalize(w(attribute('tangent', 'vec3')));
    return {
      T, B: cross(N, T), N, uv: () => (orb ? attribute('uv', 'vec2').add(U.orbOff) : attribute('uv', 'vec2')).mul(U.uvScale).add(U.uvOffset),
      curv: () => attribute('curv', 'vec2'), twist: () => attribute('curvTwist', 'float'),                 // normal curvature (1/m) along T and along B
      // hm = hit position in surface metres; outside the patch's rectangle or disc = the ray left through an edge
      outside: (hm) => {
        if (orb) hm = hm.sub(U.orbOff);
        const r = attribute('clipRect', 'vec4'), d = attribute('clipDisc', 'vec3');
        return hm.x.lessThan(r.x).or(hm.y.lessThan(r.y)).or(hm.x.greaterThan(r.z)).or(hm.y.greaterThan(r.w))
          .or(length(hm.sub(d.xy)).greaterThan(d.z));
      },
    };
  }
  return {
    T: vec3(1, 0, 0), B: vec3(0, 0, -1), N: vec3(0, 1, 0), uv: () => vec2(positionWorld.x, positionWorld.z.negate()).mul(U.uvScale).add(U.uvOffset),
    curv: null,
    outside: (hm) => max(abs(hm.x), abs(hm.y)).greaterThan(U.planeHalf),
  };
}

// ---- displacement wrapped around hard edges (cube, cylinder) -------------------------------------
// Plain POM treats each face on its own, so at a hard edge the two faces' displaced surfaces just stop. With "wrap"
// the solid is the INTERSECTION of every face's displaced volume (each face's height field carves into its
// neighbours), which is watertight and gives the edges a bumpy outline. A point is solid when, for every face,
// depth below the face / scale + height - 1 >= 0. Only the nearest face per axis can matter (cube: 3, cylinder: 2).
// Sphere: the six cube-sphere faces cannot agree on the texture along every shared edge, so with wrap on the height
// (and the shading) near a face boundary is a blend of the two or three faces that meet there, each face's own
// mapping simply continued past its edge. Weights depend only on the direction of p: 1 for the face the point lies
// under, rising from 0 to 1 for a neighbour over the last U.seamBand of the way to the boundary; equal at the
// boundary itself, so the result is continuous everywhere. Returns the three candidate faces (one per axis).
// Six-face texture: where face (axis, sign) starts in the texture, in metres. Zero for an ordinary tile.
// axis 0 = x faces, 1 = z faces, 2 = y faces (the order of CUBE_FACES).
const faceOff = (axis, s) => select(s.greaterThan(0), vec2(...ATLAS6.off[axis * 2]), vec2(...ATLAS6.off[axis * 2 + 1])).mul(U.tile).mul(U.atlasOn);
// The same for the cylinder texture (cobbleCyl): part 0 = side band, 1 = cap (top or bottom by the sign).
const cylOff = (part, s) => (part === 0 ? vec2(...ATLASCYL.side) : select(s.greaterThan(0), vec2(...ATLASCYL.top), vec2(...ATLASCYL.bottom))).mul(U.tile).mul(U.cylOn);
function sphereAxes(p) {
  const tile = U.tile;
  const sg = (v) => select(v.greaterThanEqual(0), float(1), float(-1));
  const sx = sg(p.x), sy = sg(p.y), sz = sg(p.z), a = abs(p), m = max(max(a.x, a.y), max(a.z, 1e-6));
  const N = normalize(p);
  const raw = [a.x, a.y, a.z].map((v) => smoothstep(float(1).sub(max(U.seamBand, 1e-4)), 1, v.div(m)).toVar());
  const sum = raw[0].add(raw[1]).add(raw[2]);
  const mk = (pn, Tf, Bf, w, off) => {
    const q = (v) => atan(v.div(max(pn, 1e-6))).mul(2 / Math.PI).add(0.5).mul(tile);
    return { w: w.div(sum).toVar(), uv: vec2(q(dot(p, Tf)), q(dot(p, Bf))).add(off).mul(U.uvScale).add(U.uvOffset), Tf, N };
  };
  return [mk(a.x, vec3(0, 0, sx.negate()), vec3(0, 1, 0), raw[0], faceOff(0, sx)), mk(a.y, vec3(1, 0, 0), vec3(0, 0, sy.negate()), raw[1], faceOff(2, sy)), mk(a.z, vec3(sz, 0, 0), vec3(0, 1, 0), raw[2], faceOff(1, sz))];
}
// Blend weights per face. Linear (U.seamHeight = 0): the direction weights themselves, so heights cross-fade and
// stones smear inside the band. Height-based (1, default): each face scores height + 1.1 x weight and only faces
// within 0.1 of the best score contribute, so a tall stone of one face stands over a low part of the other and
// stones stay whole; still continuous, because the scores are.
function sphereBlend(res, p) {
  const fs = sphereAxes(p);
  const hs = fs.map(() => float(0).toVar()), cs = fs.map(() => float(0).toVar()), sc = fs.map(() => float(-10).toVar());
  fs.forEach((f, i) => If(f.w.greaterThan(0), () => {
    const hc = texture(res.coneTex).sample(f.uv).level(float(0));   // x = height, y = cone ratio (uv per unit depth)
    hs[i].assign(hc.x); cs[i].assign(hc.y);
    // score with a smoothed height (mip 3), so fine surface grain does not make the winner flicker texel by texel
    sc[i].assign(texture(res.coneTex).sample(f.uv).level(float(min(3, res.lodMax))).x.add(f.w.mul(1.1)));
  }));
  const top = max(max(sc[0], sc[1]), sc[2]);
  const raw = sc.map((v) => max(v.sub(top.sub(0.1)), 0).toVar());
  const sum = raw[0].add(raw[1]).add(raw[2]);
  const b = fs.map((f, i) => mix(f.w, raw[i].div(sum), U.seamHeight).toVar());
  return {
    fs, b, h: b[0].mul(hs[0]).add(b[1].mul(hs[1])).add(b[2].mul(hs[2])),
    cone: b[0].mul(cs[0]).add(b[1].mul(cs[1])).add(b[2].mul(cs[2])),      // only meaningful where one face has all the weight
    single: max(max(b[0], b[1]), b[2]).greaterThan(0.999),
  };
}
// The face a point lies under, alone: the cheap path for every point outside a blend band (one atan pair, one tap).
let SPH_MAP = 'cube', SPH_DOME = false, ORB = false;   // set per material build (see buildModeMaterial)
// local = p is already in the mesh's own space (vertex stage); otherwise p is a world position
function sphereDom(p, local = false) {
  if (SPH_MAP === 'azi') {
    const back = (v) => (ORB && !local ? U.orbRotT.mul(v) : v);
    if (ORB && !local) p = U.orbRot.mul(p);
    // dome / globe: one chart for the whole surface, azimuthal equidistant about the top (+y). uv (metres) =
    // R x angle-from-top x (cos, -sin)(azimuth) + half a tile: no face boundaries at all, so any tileable texture
    // is seamless. Stretch is 1 along meridians and angle / sin(angle) around them: 1 at the top, 1.57 at the
    // equator, unbounded at the bottom pole of the globe (the one bad spot, a pinch).
    const N = normalize(p), sn = max(length(N.xz), 1e-5), th = atan(sn, N.y), k = th.div(sn);   // k = angle / sin
    const c = N.x.div(sn), sphi = N.z.div(sn), R = U.tile.mul(2 / Math.PI);
    const eT = vec3(N.y.mul(c), sn.negate(), N.y.mul(sphi)), eP = vec3(sphi.negate(), 0, c);
    let uvM = vec2(R.mul(th).mul(c), R.mul(th).mul(sphi).negate()).add(U.tile.mul(0.5));
    if (ORB) uvM = uvM.add(U.orbOff);
    return { uv: uvM.mul(U.uvScale).add(U.uvOffset), N: back(N),
      Gu: back(eT.mul(c).sub(eP.mul(k.mul(sphi)))), Gv: back(eT.mul(sphi).add(eP.mul(k.mul(c))).negate()),
      edge: float(0), single: bool(true), rate: clamp(k, 1, 4) };
  }
  const tile = U.tile;
  const sg = (v) => select(v.greaterThanEqual(0), float(1), float(-1));
  const sx = sg(p.x), sy = sg(p.y), sz = sg(p.z), a = abs(p);
  const isX = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z)), isY = a.y.greaterThanEqual(a.z);
  const pick = (x, y, z) => select(isX, x, select(isY, y, z));
  const Tf = pick(vec3(0, 0, sx.negate()), vec3(1, 0, 0), vec3(sz, 0, 0)), Bf = pick(vec3(0, 1, 0), vec3(0, 0, sy.negate()), vec3(0, 1, 0));
  const hi = max(max(a.x, a.y), max(a.z, 1e-6)), mid = max(min(a.x, a.y), min(max(a.x, a.y), a.z));   // largest and second largest |component|
  const q = (v) => atan(v.div(hi)).mul(2 / Math.PI).add(0.5).mul(tile);
  // Shading frame. The cube-sphere mapping is not conformal (u and v lines are not perpendicular away from a face
  // centre), so the normal map is applied with the mapping's gradient vectors Gu, Gv (the dual of dP/du, dP/dv), not
  // with T and N x T; otherwise the lighting steps along face boundaries even where the texture agrees.
  const N = normalize(p), ta = dot(p, Tf).div(hi), tb = dot(p, Bf).div(hi), ql = length(p).div(hi);
  const eu = Tf.sub(N.mul(dot(Tf, N))).mul(ta.mul(ta).add(1).div(ql)), ev = Bf.sub(N.mul(dot(Bf, N))).mul(tb.mul(tb).add(1).div(ql));
  const det = max(dot(N, cross(eu, ev)), 1e-4);
  return { uv: vec2(q(dot(p, Tf)), q(dot(p, Bf))).add(pick(faceOff(0, sx), faceOff(2, sy), faceOff(1, sz))).mul(U.uvScale).add(U.uvOffset), Tf, N, Gu: cross(ev, N).div(det), Gv: cross(N, eu).div(det),
    edge: mid.div(hi), rate: float(1.45),
    single: mid.div(hi).lessThanEqual(float(1).sub(max(U.seamBand, 1e-4))) };
}
// height + cone ratio at a point of the shell: one tap outside the blend bands, the full blend inside them
function sphereSample(res, p, local = false) {
  const dm = sphereDom(p, local), h = float(0).toVar(), cone = float(0).toVar(), single = dm.single.toVar();
  If(single, () => { const hc = texture(res.coneTex).sample(dm.uv).level(float(0)); h.assign(hc.x); cone.assign(hc.y); })
  .Else(() => { const sb = sphereBlend(res, p); h.assign(sb.h); cone.assign(sb.cone); });
  return { h, cone, single, rate: dm.rate };
}
function sphereHeight(res, p, local = false) { return sphereSample(res, p, local).h; }
function sphereShade(res, shade, p, uvDx, uvDy, V) {
  const c = vec3(0).toVar(), dm = sphereDom(p);
  const one = (f, w) => {
    if (f.Gu) { c.addAssign(shade(f.uv, uvDx, uvDy, V, { T: f.Gu, B: f.Gv, N: f.N }).mul(w)); return; }
    const T = normalize(f.Tf.sub(f.N.mul(dot(f.Tf, f.N))));
    c.addAssign(shade(f.uv, uvDx, uvDy, V, { T, B: cross(f.N, T), N: f.N }).mul(w));
  };
  If(dm.single, () => { one(dm, 1); }).Else(() => {
    const { fs, b } = sphereBlend(res, p);
    fs.forEach((f, i) => If(b[i].greaterThan(0), () => { one(f, b[i]); }));
  });
  return c;
}
const SHELL = (wrap) => wrap === 'cube' || wrap === 'cylinder';   // traced as one shell around the rounded shape
function wrapFaces(kind, p) {
  const tile = U.tile, hs = tile.mul(0.5);
  const sg = (v) => select(v.greaterThanEqual(0), float(1), float(-1));
  if (kind === 'cube') {
    // One shell around a ROUNDED cube (edges and corners of radius edgeRound): depth is measured along the rounded
    // surface's normal and the texture is read at the surface point above p, on the face that point belongs to.
    // Stones then bend around an edge instead of creasing at 90 degrees, and where the texture's borders agree
    // (cobble4) they run on from face to face. exit = depth below the real (sharp) cube the pixel is drawn on.
    const r = min(U.edgeRound, hs.mul(0.9)), core = hs.sub(r), a = abs(p), q = a.sub(core).toVar(), qp = max(q, 0).toVar(), lq = length(qp).toVar();
    const depth = lq.add(min(max(q.x, max(q.y, q.z)), 0)).sub(r).negate().toVar();
    const axis = (v) => select(v.x.greaterThanEqual(max(v.y, v.z)), vec3(1, 0, 0), select(v.z.greaterThanEqual(v.y), vec3(0, 0, 1), vec3(0, 1, 0)));
    const sgn = vec3(sg(p.x), sg(p.y), sg(p.z)).toVar();
    const N = select(lq.greaterThan(1e-5), qp.div(max(lq, 1e-5)), axis(a)).mul(sgn).toVar();
    // Where the surface point above p reads the texture: a face's texture has to run right up to the middle of the
    // rounded edge (45 degrees round it) and to the middle of the rounded corner, or the stones along the tile's
    // border would never be reached. So the part round the bend is stretched from r sin(angle) to r tan(angle):
    // lateral = core + r * n_lateral / n_dominant, which is half a tile exactly where two faces meet.
    const nA = abs(N).toVar(), nMax = max(nA.x, max(nA.y, nA.z));
    const pf = min(a, core).add(nA.div(nMax).mul(r)).mul(sgn).toVar(), dom = axis(nA).toVar();
    const exit = hs.sub(max(a.x, max(a.y, a.z)));
    // texture distance per metre travelled sideways, at most: 1 on the flats; round a bend the stretch above
    // (1 / n_dominant^2) times the shrinking radius below the surface
    const rate = select(lq.greaterThan(1e-5), float(1).div(nMax.mul(nMax)).mul(r.div(max(r.sub(max(depth, 0)), r.mul(0.25)))), float(1));
    const fr = (T0) => { const T = normalize(T0.sub(N.mul(dot(T0, N)))).toVar(); return { N, T, B: cross(N, T), rate }; };
    return [
      { depth, exit, pick: dom.x.greaterThan(0.5), uv: vec2(sgn.x.negate().mul(pf.z).add(hs), pf.y.add(hs)).add(faceOff(0, sgn.x)), ...fr(vec3(0, 0, sgn.x.negate())) },
      { depth, exit, pick: dom.z.greaterThan(0.5), uv: vec2(sgn.z.mul(pf.x).add(hs), pf.y.add(hs)).add(faceOff(1, sgn.z)), ...fr(vec3(sgn.z, 0, 0)) },
      { depth, exit, pick: dom.y.greaterThan(0.5), uv: vec2(pf.x.add(hs), sgn.y.negate().mul(pf.z).add(hs)).add(faceOff(2, sgn.y)), ...fr(vec3(1, 0, 0)) },
    ];
  }
  if (kind === 'sphere') {
    // one radial shell whose height is blended across the cube-sphere face boundaries (see sphereAxes)
    return [{ depth: tile.mul(2 / Math.PI).sub(length(p)), h: (res) => sphereHeight(res, p) }];
  }
  // Cylinder: the same idea as the cube, one shell around a cylinder whose top and bottom rims are rounded
  // (radius edgeRound). In the (distance from the axis, |y|) half-plane that is a rounded rectangle: depth along
  // its normal, texture read at the surface point above p, from the side or the cap that point belongs to, with the
  // part round the bend stretched so the side's texture runs to the middle of the rim and the cap's to its edge.
  const R = tile.div(Math.PI), r = min(U.edgeRound, min(R, hs).mul(0.9));
  const rad = max(length(p.xz), 1e-6), dir = p.xz.div(rad).toVar(), sy = sg(p.y);
  const a = vec2(rad, abs(p.y)), core = vec2(R.sub(r), hs.sub(r)), q = a.sub(core).toVar(), qp = max(q, 0).toVar(), lq = length(qp).toVar();
  const depth = lq.add(min(max(q.x, q.y), 0)).sub(r).negate().toVar();
  const n2 = select(lq.greaterThan(1e-5), qp.div(max(lq, 1e-5)), select(q.x.greaterThanEqual(q.y), vec2(1, 0), vec2(0, 1))).toVar();
  const pf = min(a, core).add(n2.div(max(n2.x, n2.y)).mul(r)).toVar();      // (distance from the axis, |y|) of the texture point
  const side = n2.x.greaterThanEqual(n2.y);
  const N = vec3(dir.x.mul(n2.x), sy.mul(n2.y), dir.y.mul(n2.x)).toVar();
  const exit = min(R.sub(rad), hs.sub(a.y));
  const nM = max(n2.x, n2.y);
  const rate = select(lq.greaterThan(1e-5), float(1).div(nM.mul(nM)).mul(r.div(max(r.sub(max(depth, 0)), r.mul(0.25)))), float(1)).mul(1.25);   // 1.25: the side's smaller radius below the surface
  const fr = (T0) => { const T = normalize(T0.sub(N.mul(dot(T0, N)))).toVar(); return { N, T, B: cross(N, T), rate }; };
  return [
    { depth, exit, pick: side, uv: vec2(atan(p.z, p.x).div(-2 * Math.PI).mul(2).mul(tile), sy.mul(pf.y).add(hs)).add(cylOff(0, sy)), ...fr(vec3(dir.y, 0, dir.x.negate())) },
    { depth, exit, pick: side.not(), uv: vec2(dir.x.mul(pf.x).add(tile), sy.negate().mul(dir.y).mul(pf.x).add(tile)).add(cylOff(1, sy)), ...fr(vec3(1, 0, 0)) },
  ];
}
// g = the worst face's (depth / S + h - 1): >= 0 solid. face = index of that face, minDepth < 0 = outside the shape.
function wrapEval(kind, res, p, S) {
  const faces = wrapFaces(kind, p);
  const g = float(1e9).toVar(), face = float(0).toVar(), minDepth = float(1e9).toVar();
  // cube: one shell, read from the single face a point belongs to (f.pick)
  faces.forEach((f, i) => {
    const d = f.depth.toVar();
    minDepth.assign(min(minDepth, f.exit || d));
    If(f.pick ? d.lessThan(S).and(f.pick) : d.lessThan(S), () => {
      const gf = d.div(S).add(f.h ? f.h(res) : texture(res.heightTex).sample(f.uv.mul(U.uvScale).add(U.uvOffset)).level(float(0)).x).sub(1);
      If(gf.lessThan(g), () => { g.assign(gf); face.assign(i); });
    });
  });
  return { g, face, minDepth, faces };
}

// sil = optional silhouettes: pixels whose ray leaves the displacement volume without hitting are discarded.
//  * edge clipping (every method): the hit lies outside the face / plane the ray entered through;
//  * curvature (methods in CURVED_OK, on cylinder side / sphere): the ray is traced as a curved ray and discarded
//    if it climbs back out of the shell. Second-order (osculating) model of the surface, not exact geometry.
const DBG_GONE = !!globalThis.location?.search.includes('gonedbg');   // ?gonedbg: paint silhouette discards magenta instead
function pomFragment(modeId, debug, res, surf, sil, wrap = null) {
  // wrap also traces curved rays where the method can: the first hit then lands close to the true surface
  const curved = (!!sil || wrap === 'sphere') && surf === 'mesh' && CURVED_OK.has(modeId);
  const { shade, tracers, reference } = makeShared(res, curved);
  // H1 / H2: the plane traces as 4b / 4c but gives up the pixels whose hit is inside the mesh radius
  const hyb = (surf === 'plane' || SHADE.terrain) && (modeId === 'hybrid' || modeId === 'hybrid-far');
  if (modeId === 'hybrid') modeId = 'cone-opt';
  if (modeId === 'hybrid-far') modeId = 'cone-far';
  const trace = tracers[modeId];
  return Fn(() => {
    const wp = positionWorld;
    const fr = surfaceFrame(surf);
    const uvBase = fr.uv().toVar();
    // derivatives captured before any divergent control flow
    const uvDx = dFdx(uvBase).toVar(), uvDy = dFdy(uvBase).toVar();
    const V = normalize(cameraPosition.sub(wp)).toVar();
    // ray slope in uv per unit normalised depth: ray goes from the eye into the surface
    const slope0 = vec2(dot(V, fr.T), dot(V, fr.B)).negate().div(max(dot(V, fr.N), 0.04)).mul(U.scale).mul(U.uvScale);
    const footprint = max(max(length(uvDx), length(uvDy)), 1e-9);
    const px = length(slope0).div(footprint);                // max parallax shift in pixels
    // 4c: 0 near the camera, 1 at full quality falloff
    const farQ = modeId === 'cone-far' ? smoothstep(U.farStart, max(U.farEnd, U.farStart.add(1e-3)), length(cameraPosition.sub(wp))).toVar() : float(0);
    const fade0 = mix(float(1), smoothstep(U.fadeLo, U.fadeHi, px), U.lodOn);
    // 4c: displacement itself shrinks to farDisp x its depth at full falloff (0 = flat, normal map only)
    const fade = (modeId === 'cone-far' ? fade0.mul(mix(float(1), U.farDisp, farQ)) : fade0).toVar();
    const slope = slope0.mul(fade).toVar();
    const tHit = float(0).toVar(), iters = float(0).toVar(), fb = float(0).toVar();
    let histT = float(0);
    if (OPT.temporal) {
      let hUV = screenUV, ok = null;
      if (OPT.reproj) {
        // Where was this pixel's hit on screen last frame? Rays of consecutive frames are nearly parallel, so every
        // point of this ray lands within about a pixel of the same place: reproject its mid-depth point.
        const Xw = wp.sub(V.mul(U.scale.mul(0.5).mul(fade).div(max(dot(V, fr.N), 0.04))));
        const clip = U.prevVP.mul(vec4(Xw, 1)).toVar();
        hUV = clip.xy.div(max(clip.w, 1e-6)).mul(vec2(0.5, -0.5)).add(0.5).toVar();
        ok = clip.w.greaterThan(0).and(min(hUV.x, hUV.y).greaterThan(0)).and(max(hUV.x, hUV.y).lessThan(1));
      }
      let h;
      if (OPT.hmin) {
        // Shallowest of the history texels the lookup falls between: at a depth edge the nearer surface wins, so
        // the march never starts beyond a crossing. Per axis, a lookup within U.histSnap of a texel centre (a still
        // or barely moving camera) reads that texel alone, which keeps such frames on the short path.
        const p = fract(hUV.mul(screenSize)).sub(0.5);
        const o = vec2(select(abs(p.x).lessThan(U.histSnap), float(0), float(0.5)), select(abs(p.y).lessThan(U.histSnap), float(0), float(0.5))).div(screenSize).toVar();
        const tap = (sx, sy) => HIST.sample(hUV.add(o.mul(vec2(sx, sy)))).level(float(0)).a;
        h = min(min(tap(-1, -1), tap(1, -1)), min(tap(-1, 1), tap(1, 1)));
      } else h = HIST.sample(hUV).level(float(0)).a;
      if (ok) h = select(ok, h, float(0));
      if (OPT.refresh) {
        // every pixel re-traces from the top on 1 frame in 8, in 16x16 blocks so neighbours take the same path
        const cell = OPT.refreshPx ? floor(screenCoordinate.xy) : floor(screenCoordinate.xy.div(16));
        h = select(mod(cell.x.add(cell.y.mul(3)).add(U.frame), 8).lessThan(0.5), float(0), h);
      }
      histT = h.toVar();
    }
    const temporal = OPT.temporal;            // captured now: OPT is mutated per material build
    let cK = float(0), tEnd = float(1);
    if (curved) {
      const k = fr.curv(), sm = slope.div(U.uvScale);                    // tangential metres per unit t
      cK = k.x.mul(sm.x).mul(sm.x).add(k.y.mul(sm.y).mul(sm.y)).add(fr.twist().mul(sm.x).mul(sm.y).mul(2)).div(U.scale.mul(2)).toVar();
      tEnd = select(cK.greaterThan(0.25), float(1).div(max(cK, 0.25)),
        select(cK.greaterThan(1e-5), float(1).sub(sqrt(max(float(1).sub(cK.mul(4)), 0))).div(max(cK.mul(2), 1e-5)), float(1))).toVar();
    }
    // hybrid: the hit is |slope| * t further from the camera (horizontally) than the pixel's point on the plane, so
    // a pixel whose deepest possible hit is still inside the radius is given to the mesh without tracing at all
    const d0 = hyb ? length(wp.xz.sub(cameraPosition.xz)).toVar() : null;
    const slopeM = hyb ? length(slope).div(U.uvScale).toVar() : null;
    const traceIt0 = hyb ? fade.greaterThan(0.002).and(d0.add(slopeM).greaterThanEqual(U.hybR.sub(U.hybBand))) : fade.greaterThan(0.002);
    const dBand = OPT.band ? length(wp.xz.sub(cameraPosition.xz)).toVar() : null;
    const inBand = OPT.band ? dBand.greaterThanEqual(U.bandLo).and(dBand.lessThan(U.bandHi)) : null;
    const traceIt = OPT.band ? traceIt0.and(inBand) : traceIt0;
    const shellExact = SHELL(wrap) && SHADE.terrTrace;   // rounded cube / cylinder marched exactly: the method's own trace is not needed
    const terrOn = SHADE.terrain && SHADE.terrTrace && surf === 'mesh' && !!trace;   // the terrain march below replaces the method's own trace
    // ... but only where it can matter: within terrR of the camera (the displacement depth is still several pixels
    // there). Beyond it the method's own trace runs. The switch is dithered over the last 15% of the radius.
    const terrNear = terrOn ? length(cameraPosition.sub(wp)).lessThan(U.terrR.mul(float(0.85).add(fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189)).mul(0.15)))).toVar() : null;
    if (trace) {
      If(shellExact ? bool(false) : terrOn ? traceIt.and(terrNear.not()) : traceIt, () => {
        // height LOD for the optimised tracers: the mip whose texels are about one pixel wide
        const fpLod = OPT.lodMinor ? max(min(length(uvDx), length(uvDy)), 1e-9) : footprint;
        const lodF = clamp(floor(log2(max(fpLod.mul(res.N), 1)).add(U.lodBias).add(farQ.mul(U.farLod))), 0, res.lodMax);
        const r = modeId === 'maxmip-opt' ? trace(uvBase, slope, cK, tEnd, footprint.mul(0.25).div(max(length(slope), 1e-9)), lodF, fpLod.mul(res.N))
          : trace(uvBase, slope, cK, tEnd, footprint.mul(0.25).div(max(length(slope), 1e-9)), lodF, histT, farQ);
        tHit.assign(r.x); iters.assign(r.y); fb.assign(r.z);
      });
    }
    const hitUV = uvBase.add(slope.mul(tHit)).toVar();
    let frS = fr, shadeHit = () => shade(hitUV, uvDx, uvDy, V, frS);
    if (wrap) {
      // The trace above found where the ray goes under THIS face's surface. If a neighbouring face's height field
      // has carved that point away, keep going: a linear march (steps of a third of the displacement depth) + 5
      // binary taps against all faces, then shade with the face whose surface was actually reached.
      // (the rounded cube's shape does not shrink when the parallax fades out head-on or far away, so it is always
      // traced at full depth: a faded depth would make the steps too short to cross the air round its edges)
      const Sf = max(U.scale.mul(fade), 1e-6), S = SHELL(wrap) ? U.scale : Sf, D = V.negate(), wp0 = wp;
      const dist = tHit.mul(Sf).div(max(dot(V, fr.N), 0.04)).toVar();
      const gone = float(0).toVar(), wface = float(-1).toVar(), found = float(0).toVar();
      const fT = vec3(fr.T).toVar(), fB = vec3(fr.B).toVar(), fN = vec3(fr.N).toVar();
      if (wrap === 'sphere') If(fade.greaterThan(0.002), () => {
        // Sphere: cone-step the ray through the TRUE spherical shell from where it enters, for every method. The
        // per-face trace assumes a flat (or osculating) surface with an undistorted texture, which is wrong towards
        // the outline and makes the texture slide over the stones there. A point of the shell maps exactly to
        // (texture uv, depth), so the cone map still applies: a step is safe while depth gained + uv travelled /
        // cone ratio stays under the gap to the surface. uv per metre is at most 1.45 x (cube-sphere stretch) x
        // R / radius. Inside a seam blend band the cone is not valid: fixed steps of a third of the depth there.
        const Rs = U.tile.mul(2 / Math.PI), lo = float(0).toVar();
        // Facing the camera the per-face trace is nearly right, so its hit is only corrected against the true shell:
        // a Newton-like step along the ray towards the surface (back if the hit is inside the stone, on if it is
        // short of it), growing until the surface is bracketed, then 4 binary taps. Towards the outline (and where
        // the per-face hit already lies outside the sphere) the full march below runs instead.
        const gAt = (dd) => { const p = wp0.add(D.mul(dd)).toVar(); return Rs.sub(length(p)).div(S).add(sphereHeight(res, p)).sub(1); };
        const cosV = dot(V, fr.N);
        // also where the ray can cross a face boundary inside the shell (it travels up to S * tan(view angle) sideways):
        // beyond the boundary the per-face trace follows its own face's texture, not the neighbour's
        const reach = S.mul(sqrt(max(float(1).sub(cosV.mul(cosV)), 0))).div(max(cosV, 0.35)).div(Rs).mul(1.5);
        const exact = cosV.lessThan(0.35).or(sphereDom(wp0).edge.greaterThan(float(1).sub(reach))).or(Rs.sub(length(wp0.add(D.mul(dist)))).lessThan(0)).toVar();
        If(exact.not(), () => {
          const g0 = gAt(dist).toVar();
          If(abs(g0).greaterThan(0.02), () => {
            const fwd = g0.lessThan(0), sgn = select(fwd, float(1), float(-1));
            const stepM = clamp(abs(g0).mul(S).div(max(cosV, 0.3)), S.mul(0.05), S.mul(0.75)).toVar();
            const a = dist.toVar(), b = dist.toVar(), ok = float(0).toVar();
            Loop(4, () => {
              b.assign(max(a.add(sgn.mul(stepM)), 0));
              const gb = gAt(b);
              iters.addAssign(1);
              If(gb.lessThan(0).notEqual(fwd), () => { ok.assign(1); Break(); });
              If(b.lessThanEqual(0), () => { Break(); });
              a.assign(b); stepM.mulAssign(1.5);
            });
            const vo = select(fwd, a, b).toVar(), so = select(fwd, b, a).toVar();   // void side, solid side
            If(ok.greaterThan(0.5), () => {
              Loop(4, () => {
                const mid = vo.add(so).mul(0.5);
                If(gAt(mid).greaterThanEqual(0), () => { so.assign(mid); }).Else(() => { vo.assign(mid); });
              });
              dist.assign(so);
            }).Else(() => { dist.assign(b); });
          });
        }).Else(() => {
        dist.assign(0);
        Loop(MAXCONE, ({ i }) => {
          If(float(i).greaterThanEqual(U.coneSteps.mul(1.5)), () => { Break(); });
          const p = wp0.add(D.mul(dist)).toVar(), rad = length(p), d = Rs.sub(rad);
          If(d.lessThan(S.mul(-0.002)), () => { gone.assign(1); Break(); });
          if (SPH_DOME) If((ORB ? dot(p, U.orbAxis) : p.y).lessThan(0), () => { gone.assign(1); Break(); });   // left through the dome's open rim
          const sm = sphereSample(res, p);
          const gap = float(1).sub(sm.h).sub(d.div(S));
          iters.addAssign(1);
          If(gap.lessThanEqual(0), () => { found.assign(1); Break(); });
          const dn = dot(D, p.div(rad));
          const rT = max(dn.negate(), 0).div(S), rUV = sqrt(max(float(1).sub(dn.mul(dn)), 0)).mul(sm.rate).mul(U.uvScale).mul(Rs).div(rad);
          const stepM = select(sm.single, max(gap.div(rT.add(rUV.div(max(sm.cone.mul(U.relax), 1e-3)))), S.mul(0.02)), S.div(3));
          lo.assign(dist); dist.addAssign(stepM);
        });
        If(found.greaterThan(0.5), () => {
          const hi = dist.toVar();
          Loop(6, () => {
            const mid = lo.add(hi).mul(0.5), p = wp0.add(D.mul(mid)).toVar();
            const g = Rs.sub(length(p)).div(S).add(sphereHeight(res, p)).sub(1);
            If(g.greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          });
          dist.assign(hi);
        });
        });
        if (SPH_DOME) { const pe = wp0.add(D.mul(dist)); If((ORB ? dot(pe, U.orbAxis) : pe.y).lessThan(0), () => { gone.assign(1); }); }
        tHit.assign(dist.mul(max(dot(V, fr.N), 0.04)).div(S));
      });
      else if (SHELL(wrap) && SHADE.terrTrace) {
        // "Follow surface exactly" on a rounded cube / cylinder: cone-step the ray through the true rounded shell
        // from where it enters, instead of the per-face trace plus fixed steps (which shows as layers on stones
        // round a bend, where the per-face trace is wrong and the fixed steps are a third of the depth). A point of
        // the shell maps to (texture point, depth), so the cone map applies as on the sphere: a step is safe while
        // depth gained + texture distance travelled / cone ratio stays under the gap to the surface. In the air
        // between the sharp shape and the shell the ray also strides by its clearance.
        const lo = float(0).toVar();
        const at = (dd) => {
          const p = wp0.add(D.mul(dd)).toVar(), fs = wrapFaces(wrap, p), uvm = vec2(0).toVar();
          fs.forEach((f) => { If(f.pick, () => { uvm.assign(f.uv); }); });
          return { f: fs[0], hc: texture(res.coneTex).sample(uvm.mul(U.uvScale).add(U.uvOffset)).level(float(0)) };
        };
        dist.assign(0);
        Loop(MAXCONE, ({ i }) => {
          If(float(i).greaterThanEqual(U.coneSteps.mul(2)), () => { Break(); });
          const a = at(dist), d = a.f.depth;
          If(a.f.exit.lessThan(S.mul(-0.002)), () => { gone.assign(1); Break(); });
          const gap = float(1).sub(a.hc.x).sub(d.div(S));
          iters.addAssign(1);
          If(gap.lessThanEqual(0), () => { found.assign(1); Break(); });
          const dn = dot(D, a.f.N);
          const rT = max(dn.negate(), 0).div(S), rUV = sqrt(max(float(1).sub(dn.mul(dn)), 0)).mul(a.f.rate).mul(U.uvScale);
          const stepM = max(max(gap.div(rT.add(rUV.div(max(a.hc.y.mul(U.relax), 1e-3)))), S.mul(0.02)), d.negate());
          lo.assign(dist); dist.addAssign(stepM);
        });
        If(found.greaterThan(0.5), () => {
          const hi = dist.toVar();
          Loop(6, () => {
            const mid = lo.add(hi).mul(0.5), a = at(mid);
            If(a.f.depth.div(S).add(a.hc.x).sub(1).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          });
          dist.assign(hi);
        }).ElseIf(gone.lessThan(0.5), () => { gone.assign(1); });
        tHit.assign(dist.mul(max(dot(V, fr.N), 0.04)).div(S));
        const pe = wp0.add(D.mul(dist)).toVar();
        wrapFaces(wrap, pe).forEach((f) => { If(f.pick, () => { hitUV.assign(f.uv.mul(U.uvScale).add(U.uvOffset)); fT.assign(f.T); fB.assign(f.B); fN.assign(f.N); }); });
      }
      else If(SHELL(wrap) ? bool(true) : fade.greaterThan(0.002), () => {
        if (false) {
          // inside a blend band the per-face trace above followed the wrong height field: march from the top instead
          const dom = (q) => { const f = sphereAxes(q); return max(max(f[0].w, f[1].w), f[2].w); };
          If(min(dom(wp0), dom(wp0.add(D.mul(dist)))).lessThan(0.999), () => { dist.assign(0); });
        }
        if (wrap === 'cube') {
          // the per-face trace is only right while the ray stays under its own face: restart from the surface if
          // the hit lies under a neighbour
          const dom = (q) => { const a = abs(q); return select(a.x.greaterThanEqual(max(a.y, a.z)), float(0), select(a.z.greaterThanEqual(a.y), float(1), float(2))); };
          If(abs(dom(wp0.add(D.mul(dist))).sub(dom(wp0.add(D.mul(S.mul(0.01)))))).greaterThan(0.5), () => { dist.assign(0); });
        }
        if (wrap === 'cylinder') {   // the same: side against cap
          const dom = (q) => select(U.tile.div(Math.PI).sub(length(q.xz)).lessThan(U.tile.mul(0.5).sub(abs(q.y))), float(0), float(1));
          If(abs(dom(wp0.add(D.mul(dist))).sub(dom(wp0.add(D.mul(S.mul(0.01)))))).greaterThan(0.5), () => { dist.assign(0); });
        }
        const st = wrapEval(wrap, res, wp0.add(D.mul(dist)), S);
        If(st.minDepth.lessThan(S.mul(-0.02)), () => { gone.assign(1); })
        .ElseIf(st.g.lessThan(-0.02), () => {
          const lo = dist.toVar(), hi = dist.toVar(), stepM = S.div(3);
          wface.assign(st.face);
          // cube: a ray can run a long way through the air between the sharp cube and its rounded edge (almost the
          // whole edge when it is seen end-on), so it gets more steps, strides by its clearance from the rounded
          // surface while in that air, and is dropped if it still finds nothing
          const stride = float(0).toVar();
          Loop(SHELL(wrap) ? 64 : 24, () => {
            hi.assign(lo.add(max(stepM, stride)));
            const e = wrapEval(wrap, res, wp0.add(D.mul(hi)), S);
            iters.addAssign(1);
            If(e.minDepth.lessThan(0), () => { gone.assign(1); Break(); });
            If(e.g.greaterThanEqual(0), () => { found.assign(1); Break(); });
            lo.assign(hi); wface.assign(e.face);
            if (SHELL(wrap)) stride.assign(e.faces[0].depth.negate());
          });
          if (SHELL(wrap)) If(found.lessThan(0.5), () => { gone.assign(1); });
          If(found.greaterThan(0.5), () => {
            Loop(5, () => {
              const mid = lo.add(hi).mul(0.5);
              const e = wrapEval(wrap, res, wp0.add(D.mul(mid)), S);
              If(e.g.greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); wface.assign(e.face); });
            });
          });
          dist.assign(hi);
          // texture coordinates and tangent frame of the face that was hit
          const pe = wp0.add(D.mul(dist)).toVar();
          if (wrap !== 'sphere') wrapFaces(wrap, pe).forEach((f, i) => {
            If(abs(wface.sub(i)).lessThan(0.5), () => { hitUV.assign(f.uv.mul(U.uvScale).add(U.uvOffset)); fT.assign(f.T); fB.assign(f.B); fN.assign(f.N); });
          });
          tHit.assign(dist.mul(max(dot(V, fr.N), 0.04)).div(S));
        });
        if (SHELL(wrap)) {   // always shade with the rounded shell's own frame and texture coordinates
          const pe = wp0.add(D.mul(dist)).toVar();
          wrapFaces(wrap, pe).forEach((f) => { If(f.pick, () => { hitUV.assign(f.uv.mul(U.uvScale).add(U.uvOffset)); fT.assign(f.T); fB.assign(f.B); fN.assign(f.N); }); });
        }
      });
      Discard(gone.greaterThan(0.5));
      frS = { T: fT, B: fB, N: fN };
      if (wrap === 'sphere') { const pe = wp0.add(D.mul(dist)).toVar(); shadeHit = () => sphereShade(res, shade, pe, uvDx, uvDy, V); }
    }
    let terrGone = null;
    if (terrOn) {
      // Terrain option "trace true surface": cone-march against the terrain itself instead of the method's own
      // trace. A per-pixel trace assumes the ground is flat (or bends with the curvature at the entry point) all
      // along the ray, but a grazing ray runs a metre or more across hills whose slope changes on that scale, so
      // its hit lands in the wrong place and the stones squash and slide along crests. TERR gives the ground
      // height and slope under any point of the ray, so the point maps to (depth below the ground along its
      // normal, texture uv of the ground point above it) and the cone map applies as on the sphere.
      const S = max(U.scale.mul(fade), 1e-6), D = V.negate(), wp0 = wp, cosV = dot(V, fr.N);
      const dist = float(0).toVar(), gone = float(0).toVar(), found = float(0).toVar(), lo = float(0).toVar();
      // height LOD as in 4b: the mip whose texels are about a pixel wide. Without it a distant view reads level 0
      // at scattered texels, which is slow (cache misses) and aliases.
      const lodT = clamp(floor(log2(max(footprint.mul(res.N), 1)).add(U.lodBias).add(farQ.mul(U.farLod))), 0, res.lodMax).toVar();
      const at = (dd) => {
        const p = wp0.add(D.mul(dd)).toVar();
        const tr = TERR.sample(p.xz.div(U.planeHalf.mul(2)).add(0.5)).level(float(0)).toVar();
        const W = sqrt(tr.y.mul(tr.y).add(tr.z.mul(tr.z)).add(1)).toVar();
        const d = tr.x.sub(p.y).div(W).toVar();                         // metres below the ground, along its normal
        const N = vec3(tr.y.negate(), 1, tr.z.negate()).div(W).toVar();
        const q = p.xz.add(N.xz.mul(d));                                 // the ground point above p
        const uv = vec2(q.x, q.y.negate()).mul(U.uvScale).add(U.uvOffset).toVar();
        const hc = texture(res.coneTex).sample(uv).level(lodT).toVar();
        return { d, N, uv, h: hc.x, cone: hc.y, g: d.div(S).add(hc.x).sub(1), gx: tr.y };
      };
      terrGone = gone;
      const fT = vec3(fr.T).toVar(), fB = vec3(fr.B).toVar(), fN = vec3(fr.N).toVar();
      If(fade.greaterThan(0.002).and(terrNear), () => {
        Loop(MAXCONE, ({ i }) => {
          If(float(i).greaterThanEqual(U.coneSteps.mul(1.5)), () => { Break(); });
          const e = at(dist), dn = dot(D, e.N).toVar();
          // back above the ground and still climbing: the ray has left this hillside
          If(e.d.lessThan(S.mul(-0.3)).and(dn.greaterThan(0)), () => { gone.assign(1); Break(); });
          const gap = float(1).sub(e.h).sub(e.d.div(S));
          iters.addAssign(1);
          If(gap.lessThanEqual(0), () => { found.assign(1); Break(); });
          const rT = max(dn.negate(), 0).div(S), rUV = sqrt(max(float(1).sub(dn.mul(dn)), 0)).mul(U.uvScale).mul(1.1);
          lo.assign(dist); dist.addAssign(max(gap.div(rT.add(rUV.div(max(e.cone.mul(U.relax), 1e-3)))), S.mul(0.02)));
        });
        If(found.greaterThan(0.5), () => {
          const hi = dist.toVar();
          Loop(6, () => {
            const mid = lo.add(hi).mul(0.5);
            If(at(mid).g.greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          });
          dist.assign(hi);
        });
        const e = at(dist);
        hitUV.assign(e.uv); fN.assign(e.N); fT.assign(normalize(vec3(1, e.gx, 0))); fB.assign(cross(e.N, fT));
        tHit.assign(dist.mul(max(cosV, 0.04)).div(S));
      });
      frS = { T: fT, B: fB, N: fN };
    }
    if (OPT.band) Discard(inBand.not());
    if (hyb) {
      const noise = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189));
      Discard(d0.add(slopeM.mul(tHit)).lessThan(U.hybR.sub(U.hybBand.mul(noise))));
    }
    let goneDbg = null;
    if (sil) {
      let gone = wrap ? bool(false) : fr.outside(hitUV.sub(U.uvOffset).div(U.uvScale));
      if (curved) {
        let left = cK.greaterThan(0.25).and(tHit.greaterThanEqual(tEnd.sub(1e-4)));
        if (terrNear) left = left.and(terrNear.not());   // marched pixels decide for themselves (terrGone)
        if (SHADE.terrain) {
          // The curved-ray model only knows the curvature at the entry point. On a hill's shoulder the ground looks
          // as if it falls away but flattens again a little further on, so the real ray never leaves the stones;
          // discarding it leaves a hole with nothing behind. So check the predicted exit point against the terrain
          // itself, and only discard when the ray really is back above the ground there.
          // Checked a little beyond the predicted exit (1, 3 and 7 displacement depths further on): if the ray is
          // back under the ground at any of them, it re-enters this same slope and the pixel is kept.
          const S = U.scale.mul(fade), d0 = tEnd.mul(S).div(max(dot(V, fr.N), 0.04));
          let under = bool(false);
          for (const k of [1, 3, 7]) {
            const pe = wp.sub(V.mul(d0.add(U.scale.mul(k))));
            under = under.or(pe.y.lessThan(TERR.sample(pe.xz.div(U.planeHalf.mul(2)).add(0.5)).level(float(0)).x.sub(U.scale.mul(0.1))));
          }
          left = left.and(under.not());
        }
        gone = gone.or(left);
      }
      if (terrGone) gone = gone.or(terrGone.greaterThan(0.5));
      if (DBG_GONE) goneDbg = gone.toVar(); else Discard(gone);
    }
    let color;
    if (debug === 'falloff') color = mix(shadeHit(), hyb ? vec3(1, 0.45, 0) : heat(farQ), hyb ? 0.45 : 0.6);   // hybrid: POM pixels orange, mesh pixels tinted by LOD level
    else if (debug === 'iterations') color = heat(iters.div(U.iterScale));
    else if (debug === 'depth') color = vec3(tHit);
    else if (debug === 'error' && trace) {
      const ref = reference(uvBase, slope, cK, tEnd);
      color = heat(abs(tHit.sub(ref.x)).mul(length(slope)).div(footprint).div(U.errScalePx));
    } else if (debug === 'errpx') {
      // machine-readable error for the CLI benchmark: r = error / 8 px, g = within threshold, b = plane-pixel marker
      const ref = reference(uvBase, slope, cK, tEnd);
      const e = abs(tHit.sub(ref.x)).mul(length(slope)).div(footprint);
      color = vec3(clamp(e.div(8), 0, 1), select(e.lessThan(U.accThrPx), float(1), float(0)), 1);
    } else {
      color = shadeHit();
      if (debug === 'fallback') color = mix(color, vec3(1, 0, 1), fb);
    }
    // the CLI benchmark reads the iteration / tap count back through alpha (count / 128)
    if (goneDbg) color = select(goneDbg, vec3(1, 0, 1), color);
    return vec4(color, debug === 'errpx' ? clamp(iters.div(128), 0, 1) : temporal ? tHit : float(1));
  })();
}

export function buildModeMaterial(modeId, debug, res, surf = 'plane', sil = false, wrap = null, orb = false) {
  ORB = orb;
  // the orb's dome shares the sphere's true-shell code with a different texture mapping
  SPH_MAP = wrap === 'dome' ? 'azi' : 'cube'; SPH_DOME = wrap === 'dome';
  if (SPH_MAP === 'azi') wrap = 'sphere';
  const mat = new THREE.MeshBasicNodeMaterial();
  if (modeId === 'cd-mesh') {
    // distance-LOD mesh block. Geometry = B x B quads with integer grid coordinates; per instance cdNode =
    // (x0, z0, block size in metres, level). Odd vertices slide onto their even neighbours as the block nears the end
    // of its level's range, and heights blend to the next coarser height LOD, so levels meet without cracks or pops.
    const { shade } = makeShared(res);
    const node = attribute('cdNode', 'vec4');
    const B = float(CD_B), stepM = node.z.div(B);
    const g = positionLocal.xz;
    const flat0 = node.xy.add(g.mul(stepM));
    const range = U.cdR0.mul(exp2(node.w));
    const dist = length(vec3(flat0.sub(cameraPosition.xz), U.cdCamY));
    const m = clamp(dist.sub(range.mul(U.cdMorph)).div(range.mul(float(1).sub(U.cdMorph))), 0, 1).toVar();
    const wxz = flat0.sub(fract(g.mul(0.5)).mul(2).mul(stepM).mul(m)).toVar();
    const uvV = vec2(wxz.x, wxz.y.negate()).mul(U.uvScale).add(U.uvOffset).toVar();
    const hAt = (l) => texture(res.coneTex).sample(uvV).level(min(l, float(res.lodMax))).x;
    const h = mix(hAt(node.w), hAt(node.w.add(1)), m);
    const terr = SHADE.terrain;
    // terrain: the block follows the ground, and the stones stand along the ground's normal
    const terrAt = (xz) => { const tr = TERR.sample(xz.div(U.planeHalf.mul(2)).add(0.5)).level(float(0)); return { y: tr.x, N: normalize(vec3(tr.y.negate(), 1, tr.z.negate())), gx: tr.y }; };
    if (terr) { const t = terrAt(wxz); mat.positionNode = vec3(wxz.x, t.y, wxz.y).add(t.N.mul(h.sub(1).mul(U.scale))); }
    else mat.positionNode = vec3(wxz.x, h.sub(1).mul(U.scale), wxz.y);
    const uvVar = terr ? varying(uvV) : null;
    const lvl = varying(node.w.add(m));
    const band = OPT.band;
    mat.fragmentNode = Fn(() => {
      if (band) { const dB = length(positionWorld.xz.sub(cameraPosition.xz)); Discard(dB.lessThan(U.bandLo).or(dB.greaterThanEqual(U.bandHi))); }
      if (debug === 'errpx') return vec4(0, 0, 0, 0);        // not a POM pixel: keep it out of the accuracy readout
      let fr = surfaceFrame('plane');
      const uvBase = (terr ? uvVar : fr.uv()).toVar();
      if (terr) {
        const q = uvBase.sub(U.uvOffset).div(U.uvScale), t = terrAt(vec2(q.x, q.y.negate()));
        const N = t.N.toVar(), T = normalize(vec3(1, t.gx, 0)).toVar();
        fr = { T, B: cross(N, T), N };
      }
      const uvDx = dFdx(uvBase).toVar(), uvDy = dFdy(uvBase).toVar();
      const V = normalize(cameraPosition.sub(positionWorld)).toVar();
      const c = shade(uvBase, uvDx, uvDy, V, fr);
      return vec4(debug === 'falloff' ? mix(c, heat(lvl.div(8)), 0.6) : c, 1);
    })();
    mat.side = THREE.DoubleSide;
  } else if (modeId === 'geometry') {
    const { shade } = makeShared(res);
    const hAt = (uv) => texture(res.heightTex).sample(uv).level(float(0)).x;
    if (surf === 'mesh') {
      const uvV = (ORB ? attribute('uv', 'vec2').add(U.orbOff) : attribute('uv', 'vec2')).mul(U.uvScale).add(U.uvOffset);
      if (wrap === 'sphere') mat.positionNode = Fn(() => positionLocal.add(normalize(positionLocal).mul(sphereHeight(res, positionLocal, true).sub(1).mul(U.scale))))();
      else if (wrap === 'cube') mat.positionNode = Fn(() => {
        // onto the rounded cube, then down along its normal by the height read there (the same shell as the POM trace)
        const hs = U.tile.mul(0.5), r = min(U.edgeRound, hs.mul(0.9)), c = clamp(positionLocal, hs.sub(r).negate(), hs.sub(r));
        const n = normalize(positionLocal.sub(c)).toVar(), ps = c.add(n.mul(r)).toVar();
        const h = float(0).toVar();
        wrapFaces('cube', ps.sub(n.mul(1e-4))).forEach((f) => { If(f.pick, () => { h.assign(hAt(f.uv.mul(U.uvScale).add(U.uvOffset))); }); });
        return ps.add(n.mul(h.sub(1).mul(U.scale)));
      })();
      else if (wrap === 'cylinder') mat.positionNode = Fn(() => {   // the same, onto the cylinder with rounded rims
        const hs = U.tile.mul(0.5), R = U.tile.div(Math.PI), r = min(U.edgeRound, min(R, hs).mul(0.9));
        const rad = max(length(positionLocal.xz), 1e-6), dir = positionLocal.xz.div(rad), cr = min(rad, R.sub(r));
        const c = vec3(dir.x.mul(cr), clamp(positionLocal.y, hs.sub(r).negate(), hs.sub(r)), dir.y.mul(cr));
        const n = normalize(positionLocal.sub(c)).toVar(), ps = c.add(n.mul(r)).toVar();
        const h = float(0).toVar();
        wrapFaces('cylinder', ps.sub(n.mul(1e-4))).forEach((f) => { If(f.pick, () => { h.assign(hAt(f.uv.mul(U.uvScale).add(U.uvOffset))); }); });
        return ps.add(n.mul(h.sub(1).mul(U.scale)));
      })();
      else mat.positionNode = positionLocal.add(attribute('normal', 'vec3').mul(hAt(uvV).sub(1).mul(U.scale)));
    } else {
      const uvV = vec2(positionLocal.x, positionLocal.z.negate()).mul(U.uvScale).add(U.uvOffset);
      mat.positionNode = vec3(positionLocal.x, hAt(uvV).sub(1).mul(U.scale), positionLocal.z);
    }
    mat.fragmentNode = Fn(() => {
      const fr = surfaceFrame(surf);
      const uvBase = fr.uv().toVar();
      const uvDx = dFdx(uvBase).toVar(), uvDy = dFdy(uvBase).toVar();
      const V = normalize(cameraPosition.sub(positionWorld)).toVar();
      // wrapped edges: drop the parts of this face's surface that a neighbouring face's height field carves away
      if (SHELL(wrap)) {   // the mesh already is the rounded shell: shade with its frame and texture coordinates
        const c = vec3(0).toVar();
        wrapFaces(wrap, positionWorld).forEach((f) => { If(f.pick, () => { c.assign(shade(f.uv.mul(U.uvScale).add(U.uvOffset), uvDx, uvDy, V, f)); }); });
        return vec4(c, 1);
      }
      if (wrap && wrap !== 'sphere') Discard(wrapEval(wrap, res, positionWorld, U.scale).g.lessThan(-0.03));   // the sphere mesh is already this solid
      if (wrap === 'sphere') return vec4(sphereShade(res, shade, positionWorld, uvDx, uvDy, V), 1);
      return vec4(shade(uvBase, uvDx, uvDy, V, fr), 1);
    })();
  } else {
    mat.fragmentNode = pomFragment(modeId, debug, res, surf, sil, wrap);
  }
  return mat;
}

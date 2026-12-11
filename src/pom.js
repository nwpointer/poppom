// TSL implementation of all intersection methods + shared shading. One material per mode so each compiled shader
// carries only its own code (keeps register pressure / incremental-cost measurements honest).
import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, texture, storage, attribute, cross,
  positionWorld, positionLocal, cameraPosition,
  normalize, dot, length, max, min, abs, floor, fract, clamp, mix, sqrt, pow,
  select, smoothstep, exp2, log2, If, Loop, Break, Discard, dFdx, dFdy,
} from 'three/tsl';

export const MODES = [
  { id: 'normal', label: '0 Normal map only (baseline)' },
  { id: 'parallax', label: '1 Parallax offset (1 tap)' },
  { id: 'linear', label: '2 Linear POM' },
  { id: 'linear-refine', label: '3 Linear POM + binary refine' },
  { id: 'cone', label: '4 Cone stepping (relaxed scale)' },
  { id: 'maxmip', label: '5 Max-mip hierarchical (exact patch)' },
  { id: 'reference', label: '6 Reference (max-mip, high cap)' },
  { id: 'cache-nearest', label: '7 Directional cache: nearest' },
  { id: 'cache-bilinear', label: '8 Directional cache: bilinear' },
  { id: 'cache-refine', label: '9 Directional cache + local refine' },
  { id: 'cache-start', label: '10 Directional cache: conservative start + max-mip' },
  { id: 'geometry', label: 'GT Dense displaced mesh' },
];
export const DEBUGS = ['shaded', 'iterations', 'depth', 'error', 'fallback'];

export const U = {
  scale: uniform(0.05),          // displacement depth in metres
  uvScale: uniform(1),           // 1 / tileSize
  uvOffset: uniform(0),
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
  iterScale: uniform(64),
  errScalePx: uniform(2),
  planeHalf: uniform(1),         // half the plane's side in metres (silhouette edge clipping)
  accThrPx: uniform(0.5),        // CLI benchmark: a pixel counts as accurate below this reprojected error
};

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
export const CURVED_OK = new Set(['linear', 'linear-refine', 'cone', 'maxmip', 'reference', 'cache-start']);

// curved = true builds tracers that take a curvature coefficient cK and an end parameter tEnd:
//   on a surface with normal curvature k along the ray, the surface falls away from the tangent plane, so the ray's
//   depth below the (curved) top surface after flat-depth parameter t is  D(t) = t - cK t^2  instead of t.
//   The ray reaches the floor (D = 1) only if cK <= 1/4; otherwise it turns around and leaves the shell at t = 1/cK.
// curved = false compiles exactly the original straight-ray code.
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
    const ndl = max(dot(n, L), 0);
    const Hh = normalize(L.add(V));
    const spec = pow(max(dot(n, Hh), 0), 48).mul(0.25).mul(ndl);
    const hemi = n.y.mul(0.5).add(0.5);
    return alb.mul(vec3(1.0, 0.95, 0.85).mul(ndl).mul(2.2).add(vec3(0.25, 0.3, 0.4).mul(hemi))).add(spec);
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
    const N = normalize(attribute('normal', 'vec3')), T = normalize(attribute('tangent', 'vec3'));
    return {
      T, B: cross(N, T), N, uv: () => attribute('uv', 'vec2').mul(U.uvScale).add(U.uvOffset),
      curv: () => attribute('curv', 'vec2'),                 // normal curvature (1/m) along T and along B
      // hm = hit position in surface metres; outside the patch's rectangle or disc = the ray left through an edge
      outside: (hm) => {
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

// sil = optional silhouettes: pixels whose ray leaves the displacement volume without hitting are discarded.
//  * edge clipping (every method): the hit lies outside the face / plane the ray entered through;
//  * curvature (methods in CURVED_OK, on cylinder side / sphere): the ray is traced as a curved ray and discarded
//    if it climbs back out of the shell. Second-order (osculating) model of the surface, not exact geometry.
function pomFragment(modeId, debug, res, surf, sil) {
  const curved = !!sil && surf === 'mesh' && CURVED_OK.has(modeId);
  const { shade, tracers, reference } = makeShared(res, curved);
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
    const fade = mix(float(1), smoothstep(U.fadeLo, U.fadeHi, px), U.lodOn).toVar();
    const slope = slope0.mul(fade).toVar();
    const tHit = float(0).toVar(), iters = float(0).toVar(), fb = float(0).toVar();
    let cK = float(0), tEnd = float(1);
    if (curved) {
      const k = fr.curv(), sm = slope.div(U.uvScale);                    // tangential metres per unit t
      cK = k.x.mul(sm.x).mul(sm.x).add(k.y.mul(sm.y).mul(sm.y)).div(U.scale.mul(2)).toVar();
      tEnd = select(cK.greaterThan(0.25), float(1).div(max(cK, 0.25)),
        select(cK.greaterThan(1e-5), float(1).sub(sqrt(max(float(1).sub(cK.mul(4)), 0))).div(max(cK.mul(2), 1e-5)), float(1))).toVar();
    }
    if (trace) {
      If(fade.greaterThan(0.002), () => {
        const r = trace(uvBase, slope, cK, tEnd);
        tHit.assign(r.x); iters.assign(r.y); fb.assign(r.z);
      });
    }
    const hitUV = uvBase.add(slope.mul(tHit));
    if (sil) {
      let gone = fr.outside(hitUV.sub(U.uvOffset).div(U.uvScale));
      if (curved) gone = gone.or(cK.greaterThan(0.25).and(tHit.greaterThanEqual(tEnd.sub(1e-4))));
      Discard(gone);
    }
    let color;
    if (debug === 'iterations') color = heat(iters.div(U.iterScale));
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
      color = shade(hitUV, uvDx, uvDy, V, fr);
      if (debug === 'fallback') color = mix(color, vec3(1, 0, 1), fb);
    }
    return vec4(color, 1);
  })();
}

export function buildModeMaterial(modeId, debug, res, surf = 'plane', sil = false) {
  const mat = new THREE.MeshBasicNodeMaterial();
  if (modeId === 'geometry') {
    const { shade } = makeShared(res);
    const hAt = (uv) => texture(res.heightTex).sample(uv).level(float(0)).x;
    if (surf === 'mesh') {
      const uvV = attribute('uv', 'vec2').mul(U.uvScale).add(U.uvOffset);
      mat.positionNode = positionLocal.add(attribute('normal', 'vec3').mul(hAt(uvV).sub(1).mul(U.scale)));
    } else {
      const uvV = vec2(positionLocal.x, positionLocal.z.negate()).mul(U.uvScale).add(U.uvOffset);
      mat.positionNode = vec3(positionLocal.x, hAt(uvV).sub(1).mul(U.scale), positionLocal.z);
    }
    mat.fragmentNode = Fn(() => {
      const fr = surfaceFrame(surf);
      const uvBase = fr.uv().toVar();
      const uvDx = dFdx(uvBase).toVar(), uvDy = dFdy(uvBase).toVar();
      const V = normalize(cameraPosition.sub(positionWorld)).toVar();
      return vec4(shade(uvBase, uvDx, uvDy, V, fr), 1);
    })();
  } else {
    mat.fragmentNode = pomFragment(modeId, debug, res, surf, sil);
  }
  return mat;
}

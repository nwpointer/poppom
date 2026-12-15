// The tracer as TSL nodes (three.js WebGPURenderer), and a ready-made material built from them.
import * as THREE from 'three/webgpu';
import { PomBake, bakeHeightMap, HORIZON_MAX } from './bake.js';
import {
  Fn, If, Loop, Break, Discard, float, vec2, vec3, vec4, uniform, texture, uv as meshUV, positionWorld, normalWorldGeometry,
  cameraPosition, cameraViewMatrix, cameraWorldMatrix, dFdx, dFdy, cross, dot, max, min, clamp, floor, log2, length, normalize, smoothstep,
  mix, select, atan, abs, mod, sqrt, fract, exp2, step, screenCoordinate, modelWorldMatrix, modelWorldMatrixInverse,
} from 'three/tsl';

const MAX_STEPS = 64, MAX_MIP_STEPS = 160;

// ---- shapes: a rounded box or cylinder traced as one shell ------------------------------------------
// For a point p inside the shape (object space): depth below the ROUNDED surface along its normal, the texture
// point above it (metres, on the face / side / cap that point belongs to) and the frame there. `exit` = depth
// below the sharp mesh the pixels are drawn on; `rate` = most texture distance per metre travelled sideways.
function shellPoint(kind, su, p, v = (x) => x) {
  const sg = (x) => select(x.greaterThanEqual(0), float(1), float(-1));
  const frame = (N, T0) => { const T = v(normalize(T0.sub(N.mul(dot(T0, N))))); return { N, T, B: cross(N, T) }; };
  if (kind === 'box') {
    const hs = su.half, r = min(su.round, min(hs.x, min(hs.y, hs.z)).mul(0.9)), core = hs.sub(r), a = abs(p);
    const q = v(a.sub(core)), qp = v(max(q, 0)), lq = v(length(qp));
    const depth = v(lq.add(min(max(q.x, max(q.y, q.z)), 0)).sub(r).negate());
    const axis = (w) => select(w.x.greaterThanEqual(max(w.y, w.z)), vec3(1, 0, 0), select(w.z.greaterThanEqual(w.y), vec3(0, 0, 1), vec3(0, 1, 0)));
    const sgn = v(vec3(sg(p.x), sg(p.y), sg(p.z)));
    const N = v(select(lq.greaterThan(1e-5), qp.div(max(lq, 1e-5)), axis(q)).mul(sgn));
    // a face's texture runs to the middle of the rounded edge: round the bend, r sin(angle) is stretched to r tan(angle)
    const nA = v(abs(N)), nMax = max(nA.x, max(nA.y, nA.z));
    const pf = v(min(a, core).add(nA.div(nMax).mul(r)).mul(sgn)), dom = v(axis(nA));
    const px = dom.x.greaterThan(0.5), pz = dom.z.greaterThan(0.5);
    const rate = select(lq.greaterThan(1e-5), float(1).div(nMax.mul(nMax)).mul(r.div(max(r.sub(max(depth, 0)), r.mul(0.25)))), float(1));
    return {
      depth, rate, exit: min(hs.x.sub(a.x), min(hs.y.sub(a.y), hs.z.sub(a.z))),
      uv: select(px, vec2(sgn.x.negate().mul(pf.z).add(hs.z), pf.y.add(hs.y)), select(pz, vec2(sgn.z.mul(pf.x).add(hs.x), pf.y.add(hs.y)), vec2(pf.x.add(hs.x), sgn.y.negate().mul(pf.z).add(hs.z)))),
      ...frame(N, select(px, vec3(0, 0, 1).mul(sgn.x.negate()), select(pz, vec3(1, 0, 0).mul(sgn.z), vec3(1, 0, 0)))),
    };
  }
  // cylinder (axis y): a rounded rectangle in the (distance from the axis, |y|) half-plane
  const R = su.half.x, hy = su.half.y, r = min(su.round, min(R, hy).mul(0.9));
  const rad = max(length(p.xz), 1e-6), dir = v(p.xz.div(rad)), sy = sg(p.y);
  const a = vec2(rad, abs(p.y)), core = vec2(R.sub(r), hy.sub(r)), q = v(a.sub(core)), qp = v(max(q, 0)), lq = v(length(qp));
  const depth = v(lq.add(min(max(q.x, q.y), 0)).sub(r).negate());
  const n2 = v(select(lq.greaterThan(1e-5), qp.div(max(lq, 1e-5)), select(q.x.greaterThanEqual(q.y), vec2(1, 0), vec2(0, 1))));
  const nM = max(n2.x, n2.y), pf = v(min(a, core).add(n2.div(nM).mul(r))), side = n2.x.greaterThanEqual(n2.y);
  const N = v(vec3(dir.x.mul(n2.x), sy.mul(n2.y), dir.y.mul(n2.x)));
  return {
    depth, exit: min(R.sub(rad), hy.sub(a.y)),
    rate: select(lq.greaterThan(1e-5), float(1).div(nM.mul(nM)).mul(r.div(max(r.sub(max(depth, 0)), r.mul(0.25)))), float(1)).mul(1.25),
    uv: select(side, vec2(atan(p.z, p.x).negate().mul(R), sy.mul(pf.y).add(hy)), vec2(dir.x.mul(pf.x).add(R), sy.negate().mul(dir.y).mul(pf.x).add(R))),
    ...frame(N, select(side, vec3(dir.y, 0, dir.x.negate()), vec3(1, 0, 0))),
  };
}

/**
 * Parallax occlusion mapping for any mesh with uvs: cone stepping through a baked height map, with optional
 * self-shadowing. Works out the tangent frame and the uv scale from screen-space derivatives, so the mesh needs no
 * tangents and `depth` is simply the displacement depth in world units.
 *
 * Returns nodes to build a material from (see PomMaterial for the ready-made one):
 *   uv            where the view ray meets the displaced surface, in texture coordinates
 *   sample(tex)   that texture read there, with the right mip level
 *   normal        surface normal there from the baked height map, view space (for material.normalNode)
 *   normalWorld   the same in world space
 *   shadowFor(L)  1 = lit, 0 = in the relief's own shadow, for light from world direction L (a node, towards the light)
 *   height        surface height at the hit, 0 (deepest) .. 1 (the mesh's own surface)
 *   ready         promise of the PomBake in use;  setBake(bake) swaps in another one
 *   uniforms      { depth, repeat, steps, relax, shadowSoftness }: change `.value` at any time
 *
 * @param source  a height map (url, image, canvas, THREE.Texture, or { data, size }; white = high): baked
 *                automatically, once per height map, and the surface is flat until that is done (`ready` resolves
 *                then). Or a PomBake, to bake ahead of time or control the bake yourself.
 * @param {object} [options]
 * @param {object} [options.bakeOptions]       { size, channel, invert } for the automatic bake
 * @param {number} [options.depth=0.05]        displacement depth, world units (the surface is pushed IN by up to this)
 * @param {number|THREE.Vector2} [options.repeat=1]  texture repeats per unit of uv
 * @param {Node} [options.uv]                  texture coordinates to use instead of the mesh's uv attribute
 * @param {'cone'|'maxMip'|'auto'} [options.method='cone']  'maxMip': hierarchical trace with an exact hit; finds thin
 *                                             features that cone stepping can skip, at about 3x the tracing cost.
 *                                             'auto': maxMip only where it is needed and works best, near (a texel of
 *                                             the bake about a pixel or more: uniforms.maxMipLod) and seen at a low
 *                                             angle (the relief's parallax over uniforms.maxMipParallax pixels), cone
 *                                             stepping elsewhere (its mips keep far relief from aliasing). Dithered
 *                                             across both limits, so there is no line where they meet
 * @param {object} [options.shape]             { type: 'box', size, edgeRadius, tile } or { type: 'cylinder', radius,
 *                                             height, edgeRadius, tile }: the relief continues around the edges of a
 *                                             rounded box / cylinder and follows its surface exactly (cone method)
 * @param {number} [options.steps=24]          most steps per pixel (64 for maxMip)
 * @param {number} [options.relax=2]           cone width multiplier: higher = faster, may skip thin features
 * @param {number} [options.shadowSoftness=0.25]
 * @param {boolean} [options.clip=false]       discard pixels whose hit lies outside uv 0..1 (a true outline at the
 *                                             mesh's borders; for a single patch whose uv spans 0..1)
 * @param {THREE.Vector3|Node} [options.normalMapScale]  unused unless you sample your own normal map: see tangentToWorld
 */
// Until a bake is ready the material shows the flat surface: a 1 x 1 bake at full height.
let flat = null;
const flatBake = () => flat || (flat = new PomBake({ format: 1, size: 1, lodMax: 0, slopeRef: 8, horizonMax: HORIZON_MAX,
  cone: [new Uint8Array([255, 255])], horizonA: new Uint8Array(4), horizonB: new Uint8Array(4), slope: new Uint8Array([128, 128, 255, 255]) }));
// one automatic bake per height map, however many materials use it
const autoBakes = new WeakMap(), autoBakesByUrl = new Map();
function autoBake(source, bakeOptions) {
  const cache = typeof source === 'string' ? autoBakesByUrl : autoBakes;
  if (!cache.has(source)) cache.set(source, bakeHeightMap(source, bakeOptions));
  return cache.get(source);
}

export function parallaxOcclusion(source, options = {}) {
  if (!source) throw new Error('poppom: pass a height map (url, image, texture or { data, size }) or a PomBake');
  const first = source instanceof PomBake ? source : flatBake();
  const coneT = texture(first.coneTexture), horAT = texture(first.horizonTextureA), horBT = texture(first.horizonTextureB), slopeT = texture(first.slopeTexture);
  const maxT = texture(first.maxTexture);
  const bakeSize = uniform(first.size), bakeLodMax = uniform(first.lodMax), bakeLevels = uniform(Math.log2(first.size)), slopeRef = uniform(first.slopeRef);
  const out = { bake: null };
  const setBake = (b) => {
    out.bake = b;
    coneT.value = b.coneTexture; horAT.value = b.horizonTextureA; horBT.value = b.horizonTextureB; slopeT.value = b.slopeTexture;
    maxT.value = b.maxTexture;
    bakeSize.value = b.size; bakeLodMax.value = b.lodMax; bakeLevels.value = Math.log2(b.size); slopeRef.value = b.slopeRef;
    return b;
  };
  const ready = source instanceof PomBake ? Promise.resolve(setBake(source)) : autoBake(source, options.bakeOptions).then(setBake);
  const rep = options.repeat ?? 1;
  const uniforms = {
    depth: uniform(options.depth ?? 0.05),
    repeat: uniform(rep.isVector2 ? rep.clone() : new THREE.Vector2(rep, rep)),
    steps: uniform(options.steps ?? (options.method === 'maxMip' ? 64 : 24)),
    relax: uniform(options.relax ?? 2),
    shadowSoftness: uniform(options.shadowSoftness ?? 0.25),
    maxMipSteps: uniform(options.maxMipSteps ?? 64),      // 'auto': steps for the maxMip pixels (steps is the cone pixels')
    maxMipLod: uniform(options.maxMipLod ?? 1),           // 'auto': maxMip where the bake's mip level would be under this
    maxMipParallax: uniform(options.maxMipParallax ?? 24),   // 'auto': ... and the relief's full parallax over this many pixels
  };
  const maxMip = options.method === 'maxMip', auto = options.method === 'auto';
  const shape = options.shape || null;
  if (shape && shape.type !== 'box' && shape.type !== 'cylinder') throw new Error("poppom: shape.type must be 'box' or 'cylinder'");
  let uv, uvDx, uvDy, N, Gu, Gv, hitDepth;
  if (shape) {
    // ---- a rounded box / cylinder, traced as one shell in object space: the relief runs on around the edges and
    // follows the rounded surface exactly. The mesh is the plain sharp box / cylinder of the same size (it only
    // supplies the pixels); its uvs are not used.
    const sz = shape.size ?? 1;
    const half = shape.type === 'box'
      ? (sz.isVector3 ? sz.clone().multiplyScalar(0.5) : new THREE.Vector3(sz / 2, sz / 2, sz / 2))
      : new THREE.Vector3(shape.radius ?? 0.5, (shape.height ?? 1) / 2, 0);
    const su = { half: uniform(half), round: uniform(shape.edgeRadius ?? 0.1) };
    uniforms.edgeRadius = su.round; uniforms.shapeHalf = su.half;
    // world size of one texture repeat: by default a box face (its x size), or half the way round a cylinder
    const tile = uniform(shape.tile ?? (shape.type === 'box' ? half.x * 2 : Math.PI * half.x));
    uniforms.tile = tile;
    const uvScale = uniforms.repeat.div(tile), S = uniforms.depth;
    const p0 = modelWorldMatrixInverse.mul(vec4(positionWorld, 1)).xyz, eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const dpx = dFdx(p0), dpy = dFdy(p0);
    const dist = Fn(() => {
      const o = p0.toVar(), D = normalize(p0.sub(eye)).toVar(), d = float(0).toVar(), lo = float(0).toVar(), found = float(0).toVar(), gone = float(0).toVar();
      const at = (dd) => { const f = shellPoint(shape.type, su, o.add(D.mul(dd)).toVar(), (x) => x.toVar()); return { f, hc: coneT.sample(f.uv.mul(uvScale)).level(0) }; };
      const rs = max(uvScale.x, uvScale.y);
      // cone-step through the shell: a step is safe while depth gained + texture distance / cone ratio stays under
      // the gap to the surface; in the air between the sharp mesh and the rounded shell, stride by the clearance
      Loop(MAX_MIP_STEPS, ({ i }) => {
        If(float(i).greaterThanEqual(uniforms.steps.mul(2)), () => { Break(); });
        const a = at(d), dep = a.f.depth;
        If(a.f.exit.lessThan(S.mul(-0.002)), () => { gone.assign(1); Break(); });
        const gap = float(1).sub(a.hc.x).sub(dep.div(S));
        If(gap.lessThanEqual(0), () => { found.assign(1); Break(); });
        const dn = dot(D, a.f.N), c = a.hc.y.mul(a.hc.y).mul(uniforms.relax.mul(16));
        const rT = max(dn.negate(), 0).div(S), rUV = sqrt(max(float(1).sub(dn.mul(dn)), 0)).mul(a.f.rate).mul(rs);
        lo.assign(d);
        d.addAssign(max(max(gap.div(rT.add(rUV.div(max(c, 1e-3)))), S.mul(0.02)), dep.negate()));
      });
      If(found.greaterThan(0.5), () => {
        const hi = d.toVar();
        Loop(6, () => {
          const mid = lo.add(hi).mul(0.5).toVar(), a = at(mid);
          If(a.f.depth.div(S).add(a.hc.x).sub(1).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
        });
        d.assign(hi);
      });
      Discard(found.lessThan(0.5));                      // the ray left the shape: this is its outline
      return d;
    })();
    const pe = p0.add(normalize(p0.sub(eye)).mul(dist)), f = shellPoint(shape.type, su, pe);
    const toWorld = (x) => modelWorldMatrix.transformDirection(x);
    N = toWorld(f.N); const T = toWorld(f.T), B = toWorld(f.B);
    Gu = T.mul(uvScale.x); Gv = B.mul(uvScale.y);
    uv = f.uv.mul(uvScale);
    uvDx = vec2(dot(dpx, f.T), dot(dpx, f.B)).mul(uvScale); uvDy = vec2(dot(dpy, f.T), dot(dpy, f.B)).mul(uvScale);
    hitDepth = f.depth.div(S);
  } else {
  const uv0 = (options.uv || meshUV()).mul(uniforms.repeat);
  const uvDx0 = dFdx(uv0), uvDy0 = dFdy(uv0);
  // gradients of u and v over the surface (world units): d(uv) along a world direction X is (X . Gu, X . Gv)
  const G = options._ground || null, near = !!G && G.mode === 'near', far = !!G && G.mode === 'far';   // PomGround's two halves
  const up = (x) => modelWorldMatrix.transformDirection(vec3(...x));
  const N0 = near ? up([0, 1, 0]) : normalize(normalWorldGeometry);   // the mesh's own normal (normalWorld would be the one this material outputs)
  const dp1 = dFdx(positionWorld), dp2 = dFdy(positionWorld), p2 = cross(dp2, N0), p1 = cross(N0, dp1), det = dot(dp1, p2);
  const inv = select(abs(det).greaterThan(1e-20), float(1).div(det), float(0));
  const Gu0 = near ? up([1, 0, 0]).div(G.tile) : p2.mul(uvDx0.x).add(p1.mul(uvDy0.x)).mul(inv), Gv0 = near ? up([0, 0, -1]).div(G.tile) : p2.mul(uvDx0.y).add(p1.mul(uvDy0.y)).mul(inv);

  // xy = texture coordinates of the hit, z = its depth 0..1 along the ray's way through the relief
  const hit = near ? vec3(uv0, 0) : Fn(() => {
    const u0 = uv0.toVar(), dx = uvDx0.toVar(), dy = uvDy0.toVar();       // derivatives before any branching
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    // uv travelled per unit of normalised depth: the ray runs from the eye into the surface
    const slope0 = vec2(dot(V, Gu0), dot(V, Gv0)).negate().div(max(dot(V, N0), 0.04)).mul(uniforms.depth).toVar();
    const footprint = max(max(length(dx), length(dy)), 1e-9);
    // the relief fades out where its whole parallax is under a few pixels (far away or seen head-on): nothing to trace
    const fade = smoothstep(0.5, 3, length(slope0).div(footprint)).toVar();
    const s = slope0.mul(fade).toVar(), t = float(0).toVar();
    // ground: the hit lies |s| t further from the camera (horizontally) than this pixel's point on the plane. A pixel
    // whose deepest possible hit is still inside the mesh radius belongs to the mesh: not traced at all.
    const d0 = far ? length(positionWorld.xz.sub(cameraPosition.xz)).toVar() : null, sM = far ? length(s).mul(G.tile).toVar() : null;
    If(far ? fade.greaterThan(0.002).and(d0.add(sM).greaterThanEqual(G.radius.sub(G.band))) : fade.greaterThan(0.002), () => {
      const traceMax = (stepsMax) => {
        // Max-mip hierarchy: walk a quadtree of cell maxima (skip a cell whose highest point the ray passes above,
        // otherwise descend), then solve the hit with the bilinear patch of the leaf cell exactly. Finds thin
        // features that cone stepping can step over; costs about 3x.
        const Nf = bakeSize, q0 = fract(u0).mul(Nf).sub(0.5).toVar(), st0 = s.mul(Nf);
        const st = vec2(select(abs(st0.x).lessThan(1e-6), float(1e-6), st0.x), select(abs(st0.y).lessThan(1e-6), float(1e-6), st0.y)).toVar();
        const inv = vec2(1).div(st).toVar();
        const hiSide = vec2(select(st.x.greaterThan(0), float(1), float(0)), select(st.y.greaterThan(0), float(1), float(0))).toVar();
        const maxAbs = max(abs(st.x), abs(st.y)), eps = min(float(1e-3).div(maxAbs), 1e-3).toVar();
        const L = clamp(floor(log2(max(maxAbs, 1))), 0, bakeLevels).toVar(), tRes = float(1).toVar();
        const hAt = (c) => coneT.sample(c.add(0.5).div(Nf)).level(0).x;
        Loop(MAX_MIP_STEPS, ({ i }) => {
          // out of steps: report where the ray has got to (still above the surface), not the bottom
          If(float(i).greaterThanEqual(stepsMax).or(t.greaterThanEqual(1)), () => { tRes.assign(min(t, 1)); Break(); });
          const q = q0.add(st.mul(t)), cs = exp2(L), cellf = floor(q.div(cs)).toVar();
          const H = maxT.sample(cellf.add(0.5).mul(cs).div(Nf)).level(L).x;
          const tv = cellf.add(hiSide).mul(cs).sub(q0).mul(inv);            // where the ray leaves the cell, per axis
          const tEx = max(min(min(tv.x, tv.y), 1), t), tPlane = float(1).sub(H);
          If(tEx.lessThan(tPlane), () => {                                  // passes above everything in the cell
            t.assign(tEx.add(eps));
            // go up a level only if the edge just crossed is the parent's edge too
            const exitX = tv.x.lessThanEqual(tv.y);
            const odd = fract(select(exitX, cellf.x, cellf.y).mul(0.5)).greaterThan(0.25);
            const plus = select(exitX, hiSide.x, hiSide.y).greaterThan(0.5);
            L.assign(min(L.add(select(odd.equal(plus), float(1), float(0))), bakeLevels));
          }).ElseIf(L.greaterThan(0.5), () => {
            t.assign(max(t, tPlane));                                       // nothing here can be hit before that depth
            L.subAssign(1);
          }).Else(() => {
            const h00 = hAt(cellf), h10 = hAt(cellf.add(vec2(1, 0))), h01 = hAt(cellf.add(vec2(0, 1))), h11 = hAt(cellf.add(vec2(1, 1)));
            const dX = h10.sub(h00), dY = h01.sub(h00), dXY = h11.sub(h10).sub(h01).add(h00);
            const xl = q.x.sub(cellf.x), yl = q.y.sub(cellf.y);
            const A = h00.add(dX.mul(xl)).add(dY.mul(yl)).add(dXY.mul(xl).mul(yl));
            const B = dX.mul(st.x).add(dY.mul(st.y)).add(dXY.mul(xl.mul(st.y).add(yl.mul(st.x))));
            const C = dXY.mul(st.x).mul(st.y), f0 = t.add(A).sub(1), bq = B.add(1), tau = float(1e9).toVar();
            If(f0.greaterThanEqual(0), () => { tau.assign(0); })
              .ElseIf(abs(C).lessThan(1e-7), () => { If(bq.greaterThan(1e-7), () => { tau.assign(f0.negate().div(bq)); }); })
              .Else(() => {
                const disc = bq.mul(bq).sub(C.mul(f0).mul(4));
                If(disc.greaterThanEqual(0), () => {
                  const q2 = select(bq.greaterThanEqual(0), bq.add(sqrt(disc)), bq.sub(sqrt(disc))).mul(-0.5);
                  const r1 = q2.div(C), r2 = f0.div(select(abs(q2).lessThan(1e-12), float(1e-12), q2));
                  const rLo = min(r1, r2), rHi = max(r1, r2);
                  tau.assign(select(rLo.greaterThanEqual(0), rLo, select(rHi.greaterThanEqual(0), rHi, float(1e9))));
                });
              });
            If(tau.lessThanEqual(tEx.sub(t).add(1e-6)), () => { tRes.assign(min(t.add(tau), 1)); Break(); });
            t.assign(tEx.add(eps));
          });
        });
        t.assign(tRes);
      };
      const traceCone = () => {
        // trace the mip of the height field whose texels are about a pixel wide (each mip has its own cone map)
        // (the level chosen per pixel, dithered between the two nearest: a plain floor switched the whole surface to the next
        // mip at one distance, a faint line that moved with the camera)
        const ign = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189));
        const lod = clamp(floor(log2(max(max(min(length(dx), length(dy)), 1e-9).mul(bakeSize), 1)).add(ign)), 0, bakeLodMax).toVar();
        const tex = coneT, sLen = max(length(s), 1e-5).toVar();
        const tPrev = float(0).toVar(), g = float(-1).toVar();
        const gap = (tt) => tt.add(tex.sample(u0.add(s.mul(tt))).level(lod).x).sub(1);   // < 0 above the surface
        Loop(MAX_STEPS, ({ i }) => {
          If(float(i).greaterThanEqual(uniforms.steps), () => { Break(); });
          const d = tex.sample(u0.add(s.mul(t))).level(lod);
          g.assign(t.add(d.x).sub(1));
          If(g.greaterThanEqual(0), () => { Break(); });
          const c = d.y.mul(d.y).mul(uniforms.relax.mul(16));             // cone ratio: uv per unit of depth
          tPrev.assign(t);
          t.assign(min(t.add(max(c.mul(g.negate()).div(sLen.add(c)), 1e-3)), 1));
        });
        If(g.greaterThan(0).and(t.greaterThan(tPrev)), () => {            // stepped inside: the surface is in (tPrev, t]
          const lo = tPrev.toVar(), hi = t.toVar();
          Loop(6, () => {
            const mid = lo.add(hi).mul(0.5).toVar();
            If(gap(mid).greaterThanEqual(0), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
          });
          t.assign(lo.add(hi).mul(0.5));
        });
      };
      if (auto) {
        const ign = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189));
        const lodF = log2(max(min(length(dx), length(dy)), 1e-9).mul(bakeSize));
        const parallaxPx = length(s).div(footprint);
        // both tests as a product of steps (0 / 1)
        const nearK = step(lodF.add(ign), uniforms.maxMipLod.sub(1e-4)), lowK = step(uniforms.maxMipParallax.mul(ign.mul(0.5).add(0.75)), parallaxPx);
        If(nearK.mul(lowK).greaterThan(0.5), () => { traceMax(uniforms.maxMipSteps); })
          .Else(traceCone);
      } else if (maxMip) traceMax(uniforms.steps);
      else traceCone();
    });
    if (far) {     // hand over to the mesh, dithered across the band so there is no visible line
      const noise = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189));
      Discard(d0.add(sM.mul(t)).lessThan(G.radius.sub(G.band.mul(noise))));
    }
    const at = u0.add(s.mul(t)).toVar();
    if (options.clip) { const q = at.div(uniforms.repeat); Discard(min(q.x, q.y).lessThan(0).or(max(q.x, q.y).greaterThan(1))); }
    return vec3(at, t);
  })();

  uv = hit.xy; uvDx = uvDx0; uvDy = uvDy0; N = N0; Gu = Gu0; Gv = Gv0; hitDepth = hit.z;
  }
  const sample = (tex) => (tex.isNode ? tex : texture(tex)).sample(uv).grad(uvDx, uvDy);
  // tangent-space vector (your own normal map) -> world space, in the mesh's uv frame
  const tangentToWorld = (n) => normalize(normalize(Gu).mul(n.x).add(normalize(Gv).mul(n.y)).add(N.mul(n.z)));
  // baked slope -> world normal: n ~ N - depth * (dh/du Gu + dh/dv Gv)
  const sl = sample(slopeT).xyz.mul(2).sub(1);
  const grad = sl.xy.div(max(sl.z, 0.02)).div(slopeRef.negate());
  const nWorld = normalize(N.sub(Gu.mul(grad.x).add(Gv.mul(grad.y)).mul(uniforms.depth)));
  const toView = (n) => cameraViewMatrix.transformDirection(n);

  // Horizon-map self-shadow, 2 samples: the bake holds, per texel and for 8 directions, the steepest slope up to
  // anything in that direction; the point is lit if the light stands above that horizon.
  const horA = sample(horAT), horB = sample(horBT);
  const shadowFor = (dir) => Fn(() => {
    const L = normalize(dir).toVar(), lu = vec2(dot(L, Gu), dot(L, Gv)), ln = dot(L, N);
    const lt = max(sqrt(max(float(1).sub(ln.mul(ln)), 0)), 1e-4);                   // tangential part of L
    const sector = atan(lu.y, lu.x).mul(4 / Math.PI);                              // azimuth in units of 45 degrees
    const w = (k) => max(float(1).sub(abs(mod(sector.sub(k).add(12), 8).sub(4))), 0);
    const a = horA, b = horB;
    const hor = dot(a.mul(a), vec4(w(0), w(1), w(2), w(3))).add(dot(b.mul(b), vec4(w(4), w(5), w(6), w(7)))).mul(HORIZON_MAX);
    const tanH = hor.mul(uniforms.depth).mul(length(lu)).div(lt), tanL = ln.div(lt);
    return smoothstep(uniforms.shadowSoftness.mul(-0.25), uniforms.shadowSoftness.mul(0.75), tanL.sub(tanH));
  })();

  return Object.assign(out, {
    ready, setBake, _coneT: coneT, _lodMax: bakeLodMax,
    uv, sample, tangentToWorld, shadowFor, uniforms,
    normalWorld: nWorld, normal: toView(nWorld), toView,
    height: coneT.sample(uv).level(0).x,
    depth: hitDepth,
  });
}

/**
 * A MeshStandardNodeMaterial with parallax occlusion mapping: use it like the standard material.
 *
 *   new PomMaterial({ heightMap, map, depth: 0.05, repeat: 4 })
 *
 * Takes every `parallaxOcclusion` option, the usual standard-material parameters, and:
 * @param params.heightMap                       url, image, canvas, THREE.Texture or { data, size }: baked automatically
 * @param {PomBake} [params.bake]                instead of heightMap: a bake you made or loaded yourself
 * @param {THREE.Texture} [params.map]           colour, read at the displaced position
 * @param {THREE.Texture} [params.normalMap]     your own tangent-space normal map; default: normals from the height map
 * @param {THREE.Texture} [params.roughnessMap]  (green channel) / [params.metalnessMap] (blue) / [params.aoMap] (red)
 * @param {boolean} [params.selfShadow=true]     the relief shadows itself from every directional, point and spot light in the scene
 * @param {number} [params.shadowStrength=0.7]   0 = no effect, 1 = that light fully blocked
 *
 * `material.pom` holds the nodes and uniforms; `material.depth`, `.repeat`, `.shadowStrength`
 * read and write the uniforms.
 */
export class PomMaterial extends THREE.MeshStandardNodeMaterial {
  constructor({ heightMap, bake, bakeOptions, map, normalMap, roughnessMap, metalnessMap, aoMap, selfShadow = true, shadowStrength = 0.7,
    depth, repeat, uv, steps, relax, shadowSoftness, clip, method, shape, _ground, ...standard } = {}) {
    super(standard);
    if (!bake && !heightMap) throw new Error('poppom: PomMaterial needs { heightMap } (or { bake })');
    const pom = parallaxOcclusion(bake || heightMap, { bakeOptions, depth, repeat, uv, steps, relax, shadowSoftness, clip, method, shape, _ground });
    this.pom = pom;
    this.ready = pom.ready.then(() => this);      // resolves once the relief is showing
    this._shadowStrength = uniform(selfShadow ? shadowStrength : 0);
    const base = map ? pom.sample(map) : vec4(1);
    this.colorNode = vec4(base.rgb.mul(vec3(this.color.r, this.color.g, this.color.b)), base.a);
    this.normalNode = normalMap ? pom.toView(pom.tangentToWorld(pom.sample(normalMap).xyz.mul(2).sub(1))) : pom.normal;
    if (roughnessMap) this.roughnessNode = pom.sample(roughnessMap).g.mul(this.roughness);
    if (metalnessMap) this.metalnessNode = pom.sample(metalnessMap).b.mul(this.metalness);
    if (aoMap) this.aoNode = pom.sample(aoMap).r;
  }
  // Self-shadow: each light's direct contribution is scaled by the relief's shadow for that light's own direction
  // (2 texture reads, shared by all lights), so nothing has to be told where the lights are.
  setupLightingModel(builder) {
    const model = super.setupLightingModel(builder), direct = model.direct.bind(model), pom = this.pom, k = this._shadowStrength;
    model.direct = (input, ...rest) => {
      const lit = mix(float(1), pom.shadowFor(cameraWorldMatrix.transformDirection(input.lightDirection)), k);
      return direct({ ...input, lightColor: input.lightColor.mul(lit) }, ...rest);
    };
    return model;
  }
  get bake() { return this.pom.bake; }
  set bake(b) { this.pom.setBake(b); }
  get edgeRadius() { return this.pom.uniforms.edgeRadius?.value; }
  set edgeRadius(v) { if (this.pom.uniforms.edgeRadius) this.pom.uniforms.edgeRadius.value = v; }
  get steps() { return this.pom.uniforms.steps.value; }
  set steps(v) { this.pom.uniforms.steps.value = v; }
  get depth() { return this.pom.uniforms.depth.value; }
  set depth(v) { this.pom.uniforms.depth.value = v; }
  get repeat() { return this.pom.uniforms.repeat.value; }
  set repeat(v) { if (v.isVector2) this.pom.uniforms.repeat.value.copy(v); else this.pom.uniforms.repeat.value.set(v, v); }
  get shadowStrength() { return this._shadowStrength.value; }
  set shadowStrength(v) { this._shadowStrength.value = v; }
}

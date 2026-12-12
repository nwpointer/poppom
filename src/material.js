// The tracer as TSL nodes (three.js WebGPURenderer), and a ready-made material built from them.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Break, Discard, float, vec2, vec3, vec4, uniform, texture, uv as meshUV, positionWorld, normalWorldGeometry,
  cameraPosition, cameraViewMatrix, dFdx, dFdy, cross, dot, max, min, clamp, floor, log2, length, normalize, smoothstep,
  mix, select, atan, abs, mod, sqrt,
} from 'three/tsl';

const MAX_STEPS = 64;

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
 *   shadow        1 = lit, 0 = in the shadow of the relief (for options.lightDirection)
 *   height        surface height at the hit, 0 (deepest) .. 1 (the mesh's own surface)
 *   uniforms      { depth, repeat, steps, relax, lightDirection, shadowSoftness }: change `.value` at any time
 *
 * @param {PomBake} bake
 * @param {object} [options]
 * @param {number} [options.depth=0.05]        displacement depth, world units (the surface is pushed IN by up to this)
 * @param {number|THREE.Vector2} [options.repeat=1]  texture repeats per unit of uv
 * @param {Node} [options.uv]                  texture coordinates to use instead of the mesh's uv attribute
 * @param {number} [options.steps=24]          most cone steps per pixel
 * @param {number} [options.relax=2]           cone width multiplier: higher = faster, may skip thin features
 * @param {THREE.Vector3} [options.lightDirection]  world direction TOWARDS the light, for `shadow`
 * @param {number} [options.shadowSoftness=0.25]
 * @param {boolean} [options.clip=false]       discard pixels whose hit lies outside uv 0..1 (a true outline at the
 *                                             mesh's borders; for a single patch whose uv spans 0..1)
 * @param {THREE.Vector3|Node} [options.normalMapScale]  unused unless you sample your own normal map: see tangentToWorld
 */
export function parallaxOcclusion(bake, options = {}) {
  const rep = options.repeat ?? 1;
  const uniforms = {
    depth: uniform(options.depth ?? 0.05),
    repeat: uniform(rep.isVector2 ? rep.clone() : new THREE.Vector2(rep, rep)),
    steps: uniform(options.steps ?? 24),
    relax: uniform(options.relax ?? 2),
    lightDirection: uniform((options.lightDirection || new THREE.Vector3(0.45, 0.7, 0.3)).clone().normalize()),
    shadowSoftness: uniform(options.shadowSoftness ?? 0.25),
  };
  const uv0 = (options.uv || meshUV()).mul(uniforms.repeat);
  const uvDx = dFdx(uv0), uvDy = dFdy(uv0);
  // gradients of u and v over the surface (world units): d(uv) along a world direction X is (X . Gu, X . Gv)
  const N = normalize(normalWorldGeometry);   // the mesh's own normal (normalWorld would be the one this material outputs)
  const dp1 = dFdx(positionWorld), dp2 = dFdy(positionWorld), p2 = cross(dp2, N), p1 = cross(N, dp1), det = dot(dp1, p2);
  const inv = select(abs(det).greaterThan(1e-20), float(1).div(det), float(0));
  const Gu = p2.mul(uvDx.x).add(p1.mul(uvDy.x)).mul(inv), Gv = p2.mul(uvDx.y).add(p1.mul(uvDy.y)).mul(inv);

  // xy = texture coordinates of the hit, z = its depth 0..1 along the ray's way through the relief
  const hit = Fn(() => {
    const u0 = uv0.toVar(), dx = uvDx.toVar(), dy = uvDy.toVar();       // derivatives before any branching
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    // uv travelled per unit of normalised depth: the ray runs from the eye into the surface
    const slope0 = vec2(dot(V, Gu), dot(V, Gv)).negate().div(max(dot(V, N), 0.04)).mul(uniforms.depth).toVar();
    const footprint = max(max(length(dx), length(dy)), 1e-9);
    // the relief fades out where its whole parallax is under a few pixels (far away or seen head-on): nothing to trace
    const fade = smoothstep(0.5, 3, length(slope0).div(footprint)).toVar();
    const s = slope0.mul(fade).toVar(), t = float(0).toVar();
    If(fade.greaterThan(0.002), () => {
      // trace the mip of the height field whose texels are about a pixel wide (each mip has its own cone map)
      const lod = clamp(floor(log2(max(max(min(length(dx), length(dy)), 1e-9).mul(bake.size), 1))), 0, bake.lodMax).toVar();
      const tex = texture(bake.coneTexture), sLen = max(length(s), 1e-5).toVar();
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
    });
    const at = u0.add(s.mul(t)).toVar();
    if (options.clip) { const q = at.div(uniforms.repeat); Discard(min(q.x, q.y).lessThan(0).or(max(q.x, q.y).greaterThan(1))); }
    return vec3(at, t);
  })();

  const uv = hit.xy;
  const sample = (tex) => texture(tex).sample(uv).grad(uvDx, uvDy);
  // tangent-space vector (your own normal map) -> world space, in the mesh's uv frame
  const tangentToWorld = (n) => normalize(normalize(Gu).mul(n.x).add(normalize(Gv).mul(n.y)).add(N.mul(n.z)));
  // baked slope -> world normal: n ~ N - depth * (dh/du Gu + dh/dv Gv)
  const sl = sample(bake.slopeTexture).xyz.mul(2).sub(1);
  const grad = sl.xy.div(max(sl.z, 0.02)).div(-bake.slopeRef);
  const nWorld = normalize(N.sub(Gu.mul(grad.x).add(Gv.mul(grad.y)).mul(uniforms.depth)));
  const toView = (n) => cameraViewMatrix.transformDirection(n);

  // Horizon-map self-shadow, 2 samples: the bake holds, per texel and for 8 directions, the steepest slope up to
  // anything in that direction; the point is lit if the light stands above that horizon.
  const shadow = Fn(() => {
    const L = normalize(uniforms.lightDirection), lu = vec2(dot(L, Gu), dot(L, Gv)), ln = dot(L, N);
    const lt = max(sqrt(max(float(1).sub(ln.mul(ln)), 0)), 1e-4);                   // tangential part of L
    const sector = atan(lu.y, lu.x).mul(4 / Math.PI);                              // azimuth in units of 45 degrees
    const w = (k) => max(float(1).sub(abs(mod(sector.sub(k).add(12), 8).sub(4))), 0);
    const a = sample(bake.horizonTextureA), b = sample(bake.horizonTextureB);
    const hor = dot(a.mul(a), vec4(w(0), w(1), w(2), w(3))).add(dot(b.mul(b), vec4(w(4), w(5), w(6), w(7)))).mul(bake.horizonMax);
    const tanH = hor.mul(uniforms.depth).mul(length(lu)).div(lt), tanL = ln.div(lt);
    return smoothstep(uniforms.shadowSoftness.mul(-0.25), uniforms.shadowSoftness.mul(0.75), tanL.sub(tanH));
  })();

  return {
    uv, sample, tangentToWorld, shadow, uniforms,
    normalWorld: nWorld, normal: toView(nWorld), toView,
    height: texture(bake.coneTexture).sample(uv).level(0).x,
    depth: hit.z,
  };
}

/**
 * A MeshStandardNodeMaterial with parallax occlusion mapping: use it like the standard material.
 *
 *   new PomMaterial({ bake, map, depth: 0.05, repeat: 4 })
 *
 * Takes every `parallaxOcclusion` option, the usual standard-material parameters, and:
 * @param {PomBake} params.bake
 * @param {THREE.Texture} [params.map]           colour, read at the displaced position
 * @param {THREE.Texture} [params.normalMap]     your own tangent-space normal map; default: normals from the height map
 * @param {THREE.Texture} [params.roughnessMap]  (green channel) / [params.metalnessMap] (blue) / [params.aoMap] (red)
 * @param {boolean} [params.selfShadow=true]     darken what the relief shades from `lightDirection`
 * @param {number} [params.shadowStrength=0.7]   how dark: 0 = no effect, 1 = black
 *
 * `material.pom` holds the nodes and uniforms; `material.depth`, `.repeat`, `.lightDirection`, `.shadowStrength`
 * read and write the uniforms.
 */
export class PomMaterial extends THREE.MeshStandardNodeMaterial {
  constructor({ bake, map, normalMap, roughnessMap, metalnessMap, aoMap, selfShadow = true, shadowStrength = 0.7,
    depth, repeat, uv, steps, relax, lightDirection, shadowSoftness, clip, ...standard } = {}) {
    super(standard);
    if (!bake) throw new Error('poppom: PomMaterial needs { bake } (see bakeHeightMap / loadBake)');
    const pom = parallaxOcclusion(bake, { depth, repeat, uv, steps, relax, lightDirection, shadowSoftness, clip });
    this.pom = pom;
    this._shadowStrength = uniform(selfShadow ? shadowStrength : 0);
    const base = map ? pom.sample(map) : vec4(1);
    const lit = mix(float(1), pom.shadow, this._shadowStrength);
    this.colorNode = vec4(base.rgb.mul(vec3(this.color.r, this.color.g, this.color.b)).mul(lit), base.a);
    this.normalNode = normalMap ? pom.toView(pom.tangentToWorld(pom.sample(normalMap).xyz.mul(2).sub(1))) : pom.normal;
    if (roughnessMap) this.roughnessNode = pom.sample(roughnessMap).g.mul(this.roughness);
    if (metalnessMap) this.metalnessNode = pom.sample(metalnessMap).b.mul(this.metalness);
    if (aoMap) this.aoNode = pom.sample(aoMap).r;
  }
  get depth() { return this.pom.uniforms.depth.value; }
  set depth(v) { this.pom.uniforms.depth.value = v; }
  get repeat() { return this.pom.uniforms.repeat.value; }
  set repeat(v) { if (v.isVector2) this.pom.uniforms.repeat.value.copy(v); else this.pom.uniforms.repeat.value.set(v, v); }
  get lightDirection() { return this.pom.uniforms.lightDirection.value; }
  set lightDirection(v) { this.pom.uniforms.lightDirection.value.copy(v).normalize(); }
  get shadowStrength() { return this._shadowStrength.value; }
  set shadowStrength(v) { this._shadowStrength.value = v; }
}

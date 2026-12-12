import * as A from "three/webgpu";
import { uniform as W, vec4 as Q, mix as xt, float as q, vec3 as dt, uv as wt, dFdx as nt, dFdy as at, normalize as G, normalWorldGeometry as Mt, positionWorld as j, cross as rt, dot as C, select as yt, abs as st, Fn as it, cameraPosition as vt, vec2 as lt, max as F, length as H, smoothstep as ct, If as R, clamp as zt, floor as bt, log2 as At, min as N, texture as tt, Loop as ht, Break as ut, Discard as Tt, sqrt as Ft, atan as Vt, mod as Bt, cameraViewMatrix as Dt } from "three/tsl";
function St(e, t, a, o, s = 0, r = 0, d = t) {
  const p = 2 * a + 1, m = 64, w = t - 1, l = new Float32Array(p * p);
  for (let i = -a; i <= a; i++) for (let n = -a; n <= a; n++) l[(i + a) * p + n + a] = Math.hypot(n, i) / t;
  const h = new Float32Array((d - r) * t), u = s > 0 ? new Float32Array((d - r) * t) : null, x = new Float32Array(t * t), y = new Float32Array(t * t);
  for (let i = 0; i < t; i++) for (let n = 0; n < t; n++) {
    let f = 0;
    for (let c = -a; c <= a; c++) {
      const g = e[i * t + (n + c & w)];
      g > f && (f = g);
    }
    x[i * t + n] = f;
  }
  for (let i = r; i < d; i++) for (let n = 0; n < t; n++) {
    let f = 0;
    for (let c = -a; c <= a; c++) {
      const g = x[(i + c & w) * t + n];
      g > f && (f = g);
    }
    y[i * t + n] = f;
  }
  for (let i = r; i < d; i++) {
    for (let n = 0; n < t; n++) {
      const f = e[i * t + n], c = y[i * t + n] - f;
      let g = a / t / Math.max(1 - f, 1e-3), T = g;
      const D = (M, b) => {
        const v = e[(i + b & w) * t + (n + M & w)] - f;
        if (v > 1e-5) {
          const z = l[(b + a) * p + a + M], S = z / v;
          if (S < g && (g = S), v > s + 1e-5) {
            const E = z / (v - s);
            E < T && (T = E);
          }
        }
      };
      for (let M = 1; M <= a; M++) {
        const b = M / t;
        if (b >= g * c && (c - s <= 0 || b >= T * (c - s))) break;
        for (let v = -M; v <= M; v++)
          D(v, -M), D(v, M);
        for (let v = -M + 1; v < M; v++)
          D(-M, v), D(M, v);
      }
      h[(i - r) * t + n] = g > m ? m : g, u && (u[(i - r) * t + n] = T > m ? m : T);
    }
    o && (i & 7) === 7 && o((i + 1) / t);
  }
  return u && (h.eps = u), h;
}
const et = 64;
function Et(e, t, a = t / 4, o = 0, s = t) {
  const r = new Uint8Array((s - o) * t * 4), d = new Uint8Array((s - o) * t * 4), p = t - 1, m = [];
  for (let l = 1; l <= Math.min(32, a); l++) m.push(l);
  for (let l = 36; l <= a; l += 4) m.push(l);
  let w = 0;
  for (let l = 0; l < t * t; l++) e[l] > w && (w = e[l]);
  for (let l = 0; l < 8; l++) {
    const h = Math.cos(l * Math.PI / 4), u = Math.sin(l * Math.PI / 4), x = l < 4 ? r : d, y = l & 3, i = m.map((c) => Math.round(h * c)), n = m.map((c) => Math.round(u * c)), f = m.map((c, g) => t / Math.hypot(i[g], n[g]));
    for (let c = o; c < s; c++) for (let g = 0; g < t; g++) {
      const T = e[c * t + g], D = w - T;
      let M = 0;
      for (let b = 0; b < m.length && !(D * f[b] <= M); b++) {
        const v = (e[(c + n[b] & p) * t + (g + i[b] & p)] - T) * f[b];
        v > M && (M = v);
      }
      x[((c - o) * t + g) * 4 + y] = Math.round(255 * Math.sqrt(Math.min(M, et) / et));
    }
  }
  return { a: r, b: d };
}
const It = (e) => Math.floor(255 * Math.sqrt(Math.min(e, 16) / 16)), Ct = (e, t) => Math.max(2, Math.min(e, t >> 2)), ot = 1, mt = 1297043536, qt = 16, Lt = 0.04;
function Ot(e, t, { onProgress: a } = {}) {
  if (t & t - 1 || e.length !== t * t) throw new Error("poppom: height must be size x size with size a power of two");
  const o = t, s = Math.max(0, Math.log2(o) - 4), r = [e];
  for (let h = 1; h <= s; h++) {
    const u = o >> h - 1, x = o >> h, y = r[h - 1], i = new Float32Array(x * x);
    for (let n = 0; n < x; n++) for (let f = 0; f < x; f++) i[n * x + f] = 0.25 * (y[2 * n * u + 2 * f] + y[2 * n * u + 2 * f + 1] + y[(2 * n + 1) * u + 2 * f] + y[(2 * n + 1) * u + 2 * f + 1]);
    r.push(i);
  }
  const d = r.map((h, u) => {
    const x = o >> u, y = St(h, x, Ct(qt, x), u === 0 && a ? (n) => a(n * 0.7) : null, Lt).eps, i = new Uint8Array(x * x * 2);
    for (let n = 0; n < x * x; n++)
      i[2 * n] = Math.round(Math.min(Math.max(h[n], 0), 1) * 255), i[2 * n + 1] = It(y[n]);
    return i;
  }), p = Et(e, o);
  a?.(0.95);
  const m = 8 / o, w = new Uint8Array(o * o * 4), l = o - 1;
  for (let h = 0; h < o; h++) for (let u = 0; u < o; u++) {
    const x = (e[h * o + (u + 1 & l)] - e[h * o + (u - 1 & l)]) * 0.5 * o * m, y = (e[(h + 1 & l) * o + u] - e[(h - 1 & l) * o + u]) * 0.5 * o * m, i = 1 / Math.hypot(x, y, 1), n = (h * o + u) * 4;
    w[n] = Math.round((-x * i * 0.5 + 0.5) * 255), w[n + 1] = Math.round((-y * i * 0.5 + 0.5) * 255), w[n + 2] = Math.round((i * 0.5 + 0.5) * 255), w[n + 3] = 255;
  }
  return a?.(1), { format: ot, size: o, lodMax: s, slopeRef: m, horizonMax: et, cone: d, horizonA: p.a, horizonB: p.b, slope: w };
}
function Pt(e) {
  const t = e.data || e, a = [...t.cone, t.horizonA, t.horizonB, t.slope], o = new Float64Array([mt, t.format, t.size, t.lodMax, t.slopeRef, t.horizonMax]), s = new Uint8Array(o.byteLength + a.reduce((d, p) => d + p.length, 0));
  s.set(new Uint8Array(o.buffer), 0);
  let r = o.byteLength;
  for (const d of a)
    s.set(d, r), r += d.length;
  return s.buffer;
}
function Ut(e) {
  const t = new Float64Array(e.slice(0, 48));
  if (t[0] !== mt || t[1] !== ot) throw new Error("poppom: not a bake file, or made by another version: bake again");
  const a = t[2], o = t[3], s = new Uint8Array(e);
  let r = 48;
  const d = (m) => {
    const w = s.slice(r, r + m);
    return r += m, w;
  }, p = [];
  for (let m = 0; m <= o; m++) p.push(d((a >> m) * (a >> m) * 2));
  return { format: ot, size: a, lodMax: o, slopeRef: t[4], horizonMax: t[5], cone: p, horizonA: d(a * a * 4), horizonB: d(a * a * 4), slope: d(a * a * 4) };
}
function K(e, t, a, o) {
  const s = new A.DataTexture(e, t, t, a, A.UnsignedByteType);
  return s.wrapS = s.wrapT = A.RepeatWrapping, s.magFilter = A.LinearFilter, o ? (s.mipmaps = o.map((r, d) => ({ data: r, width: t >> d, height: t >> d })), s.minFilter = A.LinearMipmapNearestFilter, s.generateMipmaps = !1) : (s.minFilter = A.LinearMipmapLinearFilter, s.generateMipmaps = !0), s.colorSpace = A.NoColorSpace, s.needsUpdate = !0, s;
}
class ft {
  constructor(t) {
    this.data = t, this.size = t.size, this.lodMax = t.lodMax, this.slopeRef = t.slopeRef, this.horizonMax = t.horizonMax, this.coneTexture = K(t.cone[0], t.size, A.RGFormat, t.cone), this.horizonTextureA = K(t.horizonA, t.size, A.RGBAFormat), this.horizonTextureB = K(t.horizonB, t.size, A.RGBAFormat), this.slopeTexture = K(t.slope, t.size, A.RGBAFormat);
  }
  dispose() {
    for (const t of [this.coneTexture, this.horizonTextureA, this.horizonTextureB, this.slopeTexture]) t.dispose();
  }
}
async function Gt(e, t, a, o) {
  if (e?.data && e.size && !(e instanceof (globalThis.ImageData || class {
  }))) {
    const l = e.size, h = e.data instanceof Float32Array ? e.data : Float32Array.from(e.data, (u) => u / 255);
    return { height: o ? h.map((u) => 1 - u) : h, N: l };
  }
  let s = e;
  typeof e == "string" && (s = await createImageBitmap(await (await fetch(e)).blob()));
  const r = t || 2 ** Math.round(Math.log2(Math.min(2048, Math.max(64, s.width || 512)))), p = (typeof OffscreenCanvas < "u" ? new OffscreenCanvas(r, r) : Object.assign(document.createElement("canvas"), { width: r, height: r })).getContext("2d", { willReadFrequently: !0 });
  if (s instanceof (globalThis.ImageData || class {
  })) {
    const l = new OffscreenCanvas(s.width, s.height);
    l.getContext("2d").putImageData(s, 0, 0), s = l;
  }
  p.drawImage(s, 0, 0, r, r);
  const m = p.getImageData(0, 0, r, r).data, w = new Float32Array(r * r);
  for (let l = 0; l < r; l++) for (let h = 0; h < r; h++) {
    const u = m[((r - 1 - l) * r + h) * 4 + a] / 255;
    w[l * r + h] = o ? 1 - u : u;
  }
  return { height: w, N: r };
}
async function kt(e, { size: t, channel: a = 0, invert: o = !1, onProgress: s } = {}) {
  const { height: r, N: d } = await Gt(e, t, a, o);
  return new ft(Ot(r, d, { onProgress: s }));
}
async function Rt(e) {
  const t = typeof e == "string" ? await (await fetch(e)).arrayBuffer() : e;
  return new ft(Ut(t));
}
const Ht = 64;
function Wt(e, t = {}) {
  const a = t.repeat ?? 1, o = {
    depth: W(t.depth ?? 0.05),
    repeat: W(a.isVector2 ? a.clone() : new A.Vector2(a, a)),
    steps: W(t.steps ?? 24),
    relax: W(t.relax ?? 2),
    lightDirection: W((t.lightDirection || new A.Vector3(0.45, 0.7, 0.3)).clone().normalize()),
    shadowSoftness: W(t.shadowSoftness ?? 0.25)
  }, s = (t.uv || wt()).mul(o.repeat), r = nt(s), d = at(s), p = G(Mt), m = nt(j), w = at(j), l = rt(w, p), h = rt(p, m), u = C(m, l), x = yt(st(u).greaterThan(1e-20), q(1).div(u), q(0)), y = l.mul(r.x).add(h.mul(d.x)).mul(x), i = l.mul(r.y).add(h.mul(d.y)).mul(x), n = it(() => {
    const z = s.toVar(), S = r.toVar(), E = d.toVar(), _ = G(vt.sub(j)).toVar(), X = lt(C(_, y), C(_, i)).negate().div(F(C(_, p), 0.04)).mul(o.depth).toVar(), B = F(F(H(S), H(E)), 1e-9), k = ct(0.5, 3, H(X).div(B)).toVar(), O = X.mul(k).toVar(), V = q(0).toVar();
    R(k.greaterThan(2e-3), () => {
      const I = zt(bt(At(F(F(N(H(S), H(E)), 1e-9).mul(e.size), 1))), 0, e.lodMax).toVar(), $ = tt(e.coneTexture), pt = F(H(O), 1e-5).toVar(), Y = q(0).toVar(), J = q(-1).toVar(), gt = (L) => L.add($.sample(z.add(O.mul(L))).level(I).x).sub(1);
      ht(Ht, ({ i: L }) => {
        R(q(L).greaterThanEqual(o.steps), () => {
          ut();
        });
        const U = $.sample(z.add(O.mul(V))).level(I);
        J.assign(V.add(U.x).sub(1)), R(J.greaterThanEqual(0), () => {
          ut();
        });
        const P = U.y.mul(U.y).mul(o.relax.mul(16));
        Y.assign(V), V.assign(N(V.add(F(P.mul(J.negate()).div(pt.add(P)), 1e-3)), 1));
      }), R(J.greaterThan(0).and(V.greaterThan(Y)), () => {
        const L = Y.toVar(), U = V.toVar();
        ht(6, () => {
          const P = L.add(U).mul(0.5).toVar();
          R(gt(P).greaterThanEqual(0), () => {
            U.assign(P);
          }).Else(() => {
            L.assign(P);
          });
        }), V.assign(L.add(U).mul(0.5));
      });
    });
    const Z = z.add(O.mul(V)).toVar();
    if (t.clip) {
      const I = Z.div(o.repeat);
      Tt(N(I.x, I.y).lessThan(0).or(F(I.x, I.y).greaterThan(1)));
    }
    return dt(Z, V);
  })(), f = n.xy, c = (z) => tt(z).sample(f).grad(r, d), g = (z) => G(G(y).mul(z.x).add(G(i).mul(z.y)).add(p.mul(z.z))), T = c(e.slopeTexture).xyz.mul(2).sub(1), D = T.xy.div(F(T.z, 0.02)).div(-e.slopeRef), M = G(p.sub(y.mul(D.x).add(i.mul(D.y)).mul(o.depth))), b = (z) => Dt.transformDirection(z), v = it(() => {
    const z = G(o.lightDirection), S = lt(C(z, y), C(z, i)), E = C(z, p), _ = F(Ft(F(q(1).sub(E.mul(E)), 0)), 1e-4), X = Vt(S.y, S.x).mul(4 / Math.PI), B = ($) => F(q(1).sub(st(Bt(X.sub($).add(12), 8).sub(4))), 0), k = c(e.horizonTextureA), O = c(e.horizonTextureB), Z = C(k.mul(k), Q(B(0), B(1), B(2), B(3))).add(C(O.mul(O), Q(B(4), B(5), B(6), B(7)))).mul(e.horizonMax).mul(o.depth).mul(H(S)).div(_), I = E.div(_);
    return ct(o.shadowSoftness.mul(-0.25), o.shadowSoftness.mul(0.75), I.sub(Z));
  })();
  return {
    uv: f,
    sample: c,
    tangentToWorld: g,
    shadow: v,
    uniforms: o,
    normalWorld: M,
    normal: b(M),
    toView: b,
    height: tt(e.coneTexture).sample(f).level(0).x,
    depth: n.z
  };
}
class Xt extends A.MeshStandardNodeMaterial {
  constructor({
    bake: t,
    map: a,
    normalMap: o,
    roughnessMap: s,
    metalnessMap: r,
    aoMap: d,
    selfShadow: p = !0,
    shadowStrength: m = 0.7,
    depth: w,
    repeat: l,
    uv: h,
    steps: u,
    relax: x,
    lightDirection: y,
    shadowSoftness: i,
    clip: n,
    ...f
  } = {}) {
    if (super(f), !t) throw new Error("poppom: PomMaterial needs { bake } (see bakeHeightMap / loadBake)");
    const c = Wt(t, { depth: w, repeat: l, uv: h, steps: u, relax: x, lightDirection: y, shadowSoftness: i, clip: n });
    this.pom = c, this._shadowStrength = W(p ? m : 0);
    const g = a ? c.sample(a) : Q(1), T = xt(q(1), c.shadow, this._shadowStrength);
    this.colorNode = Q(g.rgb.mul(dt(this.color.r, this.color.g, this.color.b)).mul(T), g.a), this.normalNode = o ? c.toView(c.tangentToWorld(c.sample(o).xyz.mul(2).sub(1))) : c.normal, s && (this.roughnessNode = c.sample(s).g.mul(this.roughness)), r && (this.metalnessNode = c.sample(r).b.mul(this.metalness)), d && (this.aoNode = c.sample(d).r);
  }
  get depth() {
    return this.pom.uniforms.depth.value;
  }
  set depth(t) {
    this.pom.uniforms.depth.value = t;
  }
  get repeat() {
    return this.pom.uniforms.repeat.value;
  }
  set repeat(t) {
    t.isVector2 ? this.pom.uniforms.repeat.value.copy(t) : this.pom.uniforms.repeat.value.set(t, t);
  }
  get lightDirection() {
    return this.pom.uniforms.lightDirection.value;
  }
  set lightDirection(t) {
    this.pom.uniforms.lightDirection.value.copy(t).normalize();
  }
  get shadowStrength() {
    return this._shadowStrength.value;
  }
  set shadowStrength(t) {
    this._shadowStrength.value = t;
  }
}
export {
  ft as PomBake,
  Xt as PomMaterial,
  Ot as bakeHeightData,
  kt as bakeHeightMap,
  Ut as deserializeBake,
  Rt as loadBake,
  Wt as parallaxOcclusion,
  Pt as serializeBake
};

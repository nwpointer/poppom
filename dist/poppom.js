import * as V from "three/webgpu";
import { uniform as W, vec4 as Ft, vec3 as j, mix as Ue, float as A, cameraWorldMatrix as Xe, texture as qt, modelWorldMatrixInverse as Ve, positionWorld as It, cameraPosition as ue, dFdx as de, dFdy as he, Fn as ce, normalize as it, max as v, Loop as Ut, If as X, Break as vt, dot as Z, sqrt as Qt, Discard as me, vec2 as C, uv as je, normalWorldGeometry as Ke, cross as ge, select as q, abs as at, length as tt, smoothstep as Be, fract as Lt, min as k, clamp as xe, floor as fe, log2 as Ee, exp2 as Ce, screenCoordinate as qe, atan as Le, modelWorldMatrix as Fe, cameraViewMatrix as Ye, mod as Ze, attribute as $e, positionLocal as Je, varying as Qe } from "three/tsl";
function Ne(n, t, e, s, i = 0, u = 0, f = t) {
  const m = 2 * e + 1, c = 64, x = t - 1, o = new Float32Array(m * m);
  for (let d = -e; d <= e; d++) for (let a = -e; a <= e; a++) o[(d + e) * m + a + e] = Math.hypot(a, d) / t;
  const l = new Float32Array((f - u) * t), r = i > 0 ? new Float32Array((f - u) * t) : null, z = new Float32Array(t * t), B = new Float32Array(t * t);
  for (let d = 0; d < t; d++) for (let a = 0; a < t; a++) {
    let w = 0;
    for (let h = -e; h <= e; h++) {
      const p = n[d * t + (a + h & x)];
      p > w && (w = p);
    }
    z[d * t + a] = w;
  }
  for (let d = u; d < f; d++) for (let a = 0; a < t; a++) {
    let w = 0;
    for (let h = -e; h <= e; h++) {
      const p = z[(d + h & x) * t + a];
      p > w && (w = p);
    }
    B[d * t + a] = w;
  }
  for (let d = u; d < f; d++) {
    for (let a = 0; a < t; a++) {
      const w = n[d * t + a], h = B[d * t + a] - w;
      let p = e / t / Math.max(1 - w, 1e-3), E = p;
      const F = (y, g) => {
        const M = n[(d + g & x) * t + (a + y & x)] - w;
        if (M > 1e-5) {
          const P = o[(g + e) * m + e + y], L = P / M;
          if (L < p && (p = L), M > i + 1e-5) {
            const $ = P / (M - i);
            $ < E && (E = $);
          }
        }
      };
      for (let y = 1; y <= e; y++) {
        const g = y / t;
        if (g >= p * h && (h - i <= 0 || g >= E * (h - i))) break;
        for (let M = -y; M <= y; M++)
          F(M, -y), F(M, y);
        for (let M = -y + 1; M < y; M++)
          F(-y, M), F(y, M);
      }
      l[(d - u) * t + a] = p > c ? c : p, r && (r[(d - u) * t + a] = E > c ? c : E);
    }
    s && (d & 7) === 7 && s((d + 1) / t);
  }
  return r && (l.eps = r), l;
}
const Rt = 64;
function ta(n, t, e = t / 4, s = 0, i = t) {
  const u = new Uint8Array((i - s) * t * 4), f = new Uint8Array((i - s) * t * 4), m = t - 1, c = [];
  for (let o = 1; o <= Math.min(32, e); o++) c.push(o);
  for (let o = 36; o <= e; o += 4) c.push(o);
  let x = 0;
  for (let o = 0; o < t * t; o++) n[o] > x && (x = n[o]);
  for (let o = 0; o < 8; o++) {
    const l = Math.cos(o * Math.PI / 4), r = Math.sin(o * Math.PI / 4), z = o < 4 ? u : f, B = o & 3, d = c.map((h) => Math.round(l * h)), a = c.map((h) => Math.round(r * h)), w = c.map((h, p) => t / Math.hypot(d[p], a[p]));
    for (let h = s; h < i; h++) for (let p = 0; p < t; p++) {
      const E = n[h * t + p], F = x - E;
      let y = 0;
      for (let g = 0; g < c.length && !(F * w[g] <= y); g++) {
        const M = (n[(h + a[g] & m) * t + (p + d[g] & m)] - E) * w[g];
        M > y && (y = M);
      }
      z[((h - s) * t + p) * 4 + B] = Math.round(255 * Math.sqrt(Math.min(y, Rt) / Rt));
    }
  }
  return { a: u, b: f };
}
const ea = (n) => Math.floor(255 * Math.sqrt(Math.min(n, 16) / 16)), aa = (n, t) => Math.max(2, Math.min(n, t >> 2)), ye = 1, Re = 1297043536, sa = 16, oa = 0.04;
function na(n, t, { onProgress: e } = {}) {
  if (t & t - 1 || n.length !== t * t) throw new Error("poppom: height must be size x size with size a power of two");
  const s = t, i = Math.max(0, Math.log2(s) - 4), u = [n];
  for (let l = 1; l <= i; l++) {
    const r = s >> l - 1, z = s >> l, B = u[l - 1], d = new Float32Array(z * z);
    for (let a = 0; a < z; a++) for (let w = 0; w < z; w++) d[a * z + w] = 0.25 * (B[2 * a * r + 2 * w] + B[2 * a * r + 2 * w + 1] + B[(2 * a + 1) * r + 2 * w] + B[(2 * a + 1) * r + 2 * w + 1]);
    u.push(d);
  }
  const f = u.map((l, r) => {
    const z = s >> r, B = Ne(l, z, aa(sa, z), r === 0 && e ? (a) => e(a * 0.7) : null, oa).eps, d = new Uint8Array(z * z * 2);
    for (let a = 0; a < z * z; a++)
      d[2 * a] = Math.round(Math.min(Math.max(l[a], 0), 1) * 255), d[2 * a + 1] = ea(B[a]);
    return d;
  }), m = ta(n, s);
  e?.(0.95);
  const c = 8 / s, x = new Uint8Array(s * s * 4), o = s - 1;
  for (let l = 0; l < s; l++) for (let r = 0; r < s; r++) {
    const z = (n[l * s + (r + 1 & o)] - n[l * s + (r - 1 & o)]) * 0.5 * s * c, B = (n[(l + 1 & o) * s + r] - n[(l - 1 & o) * s + r]) * 0.5 * s * c, d = 1 / Math.hypot(z, B, 1), a = (l * s + r) * 4;
    x[a] = Math.round((-z * d * 0.5 + 0.5) * 255), x[a + 1] = Math.round((-B * d * 0.5 + 0.5) * 255), x[a + 2] = Math.round((d * 0.5 + 0.5) * 255), x[a + 3] = 255;
  }
  return e?.(1), { format: ye, size: s, lodMax: i, slopeRef: c, horizonMax: Rt, cone: f, horizonA: m.a, horizonB: m.b, slope: x };
}
function ba(n) {
  const t = n.data || n, e = [...t.cone, t.horizonA, t.horizonB, t.slope], s = new Float64Array([Re, t.format, t.size, t.lodMax, t.slopeRef, t.horizonMax]), i = new Uint8Array(s.byteLength + e.reduce((f, m) => f + m.length, 0));
  i.set(new Uint8Array(s.buffer), 0);
  let u = s.byteLength;
  for (const f of e)
    i.set(f, u), u += f.length;
  return i.buffer;
}
function ra(n) {
  const t = new Float64Array(n.slice(0, 48));
  if (t[0] !== Re || t[1] !== ye) throw new Error("poppom: not a bake file, or made by another version: bake again");
  const e = t[2], s = t[3], i = new Uint8Array(n);
  let u = 48;
  const f = (c) => {
    const x = i.slice(u, u + c);
    return u += c, x;
  }, m = [];
  for (let c = 0; c <= s; c++) m.push(f((e >> c) * (e >> c) * 2));
  return { format: ye, size: e, lodMax: s, slopeRef: t[4], horizonMax: t[5], cone: m, horizonA: f(e * e * 4), horizonB: f(e * e * 4), slope: f(e * e * 4) };
}
function Ct(n, t, e, s) {
  const i = new V.DataTexture(n, t, t, e, V.UnsignedByteType);
  return i.wrapS = i.wrapT = V.RepeatWrapping, i.magFilter = V.LinearFilter, s ? (i.mipmaps = s.map((u, f) => ({ data: u, width: t >> f, height: t >> f })), i.minFilter = V.LinearMipmapNearestFilter, i.generateMipmaps = !1) : (i.minFilter = V.LinearMipmapLinearFilter, i.generateMipmaps = !0), i.colorSpace = V.NoColorSpace, i.needsUpdate = !0, i;
}
class Wt {
  constructor(t) {
    this.data = t, this.size = t.size, this.lodMax = t.lodMax, this.slopeRef = t.slopeRef, this.horizonMax = t.horizonMax, this.coneTexture = Ct(t.cone[0], t.size, V.RGFormat, t.cone), this.horizonTextureA = Ct(t.horizonA, t.size, V.RGBAFormat), this.horizonTextureB = Ct(t.horizonB, t.size, V.RGBAFormat), this.slopeTexture = Ct(t.slope, t.size, V.RGBAFormat);
    const e = t.size, s = e - 1, i = t.cone[0], u = new Uint8Array(e * e), f = [u];
    for (let m = 0; m < e; m++) for (let c = 0; c < e; c++) {
      const x = c + 1 & s, o = (m + 1 & s) * e;
      u[m * e + c] = Math.max(i[(m * e + c) * 2], i[(m * e + x) * 2], i[(o + c) * 2], i[(o + x) * 2]);
    }
    for (let m = e >> 1; m >= 1; m >>= 1) {
      const c = f[f.length - 1], x = m * 2, o = new Uint8Array(m * m);
      for (let l = 0; l < m; l++) for (let r = 0; r < m; r++) o[l * m + r] = Math.max(c[2 * l * x + 2 * r], c[2 * l * x + 2 * r + 1], c[(2 * l + 1) * x + 2 * r], c[(2 * l + 1) * x + 2 * r + 1]);
      f.push(o);
    }
    this.maxTexture = Ct(u, e, V.RedFormat, f), this.maxTexture.magFilter = V.NearestFilter, this.maxTexture.minFilter = V.NearestMipmapNearestFilter;
  }
  dispose() {
    for (const t of [this.coneTexture, this.horizonTextureA, this.horizonTextureB, this.slopeTexture, this.maxTexture]) t.dispose();
  }
}
async function ia(n, t, e, s) {
  if (n?.isTexture) {
    for (let l = 0; !(n.image && (n.image.data || n.image.width)); l++) {
      if (l > 600) throw new Error("poppom: the height map texture never got an image");
      await new Promise((r) => setTimeout(r, 50));
    }
    const o = n.image;
    if (o.data) {
      if (o.width !== o.height) throw new Error("poppom: a data height map must be square");
      const l = o.width * o.height, r = o.data.length / l, z = o.data instanceof Float32Array ? 1 : 1 / 255, B = new Float32Array(l);
      for (let d = 0; d < l; d++) B[d] = o.data[d * r + Math.min(e, r - 1)] * z;
      n = { data: B, size: o.width };
    } else n = o;
  }
  if (n?.data && n.size && !(n instanceof (globalThis.ImageData || class {
  }))) {
    const o = n.size, l = n.data instanceof Float32Array ? n.data : Float32Array.from(n.data, (r) => r / 255);
    return { height: s ? l.map((r) => 1 - r) : l, N: o };
  }
  let i = n;
  typeof n == "string" && (i = await createImageBitmap(await (await fetch(n)).blob()));
  const u = t || 2 ** Math.round(Math.log2(Math.min(2048, Math.max(64, i.width || 512)))), m = (typeof OffscreenCanvas < "u" ? new OffscreenCanvas(u, u) : Object.assign(document.createElement("canvas"), { width: u, height: u })).getContext("2d", { willReadFrequently: !0 });
  if (i instanceof (globalThis.ImageData || class {
  })) {
    const o = new OffscreenCanvas(i.width, i.height);
    o.getContext("2d").putImageData(i, 0, 0), i = o;
  }
  m.drawImage(i, 0, 0, u, u);
  const c = m.getImageData(0, 0, u, u).data, x = new Float32Array(u * u);
  for (let o = 0; o < u; o++) for (let l = 0; l < u; l++) {
    const r = c[((u - 1 - o) * u + l) * 4 + e] / 255;
    x[o * u + l] = s ? 1 - r : r;
  }
  return { height: x, N: u };
}
async function la(n, { size: t, channel: e = 0, invert: s = !1, onProgress: i } = {}) {
  const { height: u, N: f } = await ia(n, t, e, s);
  return new Wt(na(u, f, { onProgress: i }));
}
async function wa(n) {
  const t = typeof n == "string" ? await (await fetch(n)).arrayBuffer() : n;
  return new Wt(ra(t));
}
const ua = 64, Se = 160;
function ke(n, t, e, s = (i) => i) {
  const i = (g) => q(g.greaterThanEqual(0), A(1), A(-1)), u = (g, M) => {
    const P = s(it(M.sub(g.mul(Z(M, g)))));
    return { N: g, T: P, B: ge(g, P) };
  };
  if (n === "box") {
    const g = t.half, M = k(t.round, k(g.x, k(g.y, g.z)).mul(0.9)), P = g.sub(M), L = at(e), $ = s(L.sub(P)), mt = s(v($, 0)), lt = s(tt(mt)), I = s(lt.add(k(v($.x, v($.y, $.z)), 0)).sub(M).negate()), U = (S) => q(S.x.greaterThanEqual(v(S.y, S.z)), j(1, 0, 0), q(S.z.greaterThanEqual(S.y), j(0, 0, 1), j(0, 1, 0))), K = s(j(i(e.x), i(e.y), i(e.z))), ft = s(q(lt.greaterThan(1e-5), mt.div(v(lt, 1e-5)), U($)).mul(K)), ut = s(at(ft)), b = v(ut.x, v(ut.y, ut.z)), _ = s(k(L, P).add(ut.div(b).mul(M)).mul(K)), G = s(U(ut)), D = G.x.greaterThan(0.5), R = G.z.greaterThan(0.5), Y = q(lt.greaterThan(1e-5), A(1).div(b.mul(b)).mul(M.div(v(M.sub(v(I, 0)), M.mul(0.25)))), A(1));
    return {
      depth: I,
      rate: Y,
      exit: k(g.x.sub(L.x), k(g.y.sub(L.y), g.z.sub(L.z))),
      uv: q(D, C(K.x.negate().mul(_.z).add(g.z), _.y.add(g.y)), q(R, C(K.z.mul(_.x).add(g.x), _.y.add(g.y)), C(_.x.add(g.x), K.y.negate().mul(_.z).add(g.z)))),
      ...u(ft, q(D, j(0, 0, 1).mul(K.x.negate()), q(R, j(1, 0, 0).mul(K.z), j(1, 0, 0))))
    };
  }
  const f = t.half.x, m = t.half.y, c = k(t.round, k(f, m).mul(0.9)), x = v(tt(e.xz), 1e-6), o = s(e.xz.div(x)), l = i(e.y), r = C(x, at(e.y)), z = C(f.sub(c), m.sub(c)), B = s(r.sub(z)), d = s(v(B, 0)), a = s(tt(d)), w = s(a.add(k(v(B.x, B.y), 0)).sub(c).negate()), h = s(q(a.greaterThan(1e-5), d.div(v(a, 1e-5)), q(B.x.greaterThanEqual(B.y), C(1, 0), C(0, 1)))), p = v(h.x, h.y), E = s(k(r, z).add(h.div(p).mul(c))), F = h.x.greaterThanEqual(h.y), y = s(j(o.x.mul(h.x), l.mul(h.y), o.y.mul(h.x)));
  return {
    depth: w,
    exit: k(f.sub(x), m.sub(r.y)),
    rate: q(a.greaterThan(1e-5), A(1).div(p.mul(p)).mul(c.div(v(c.sub(v(w, 0)), c.mul(0.25)))), A(1)).mul(1.25),
    uv: q(F, C(Le(e.z, e.x).negate().mul(f), l.mul(E.y).add(m)), C(o.x.mul(E.x).add(f), l.negate().mul(o.y).mul(E.x).add(f))),
    ...u(y, q(F, j(o.y, 0, o.x.negate()), j(1, 0, 0)))
  };
}
let _e = null;
const da = () => _e || (_e = new Wt({
  format: 1,
  size: 1,
  lodMax: 0,
  slopeRef: 8,
  horizonMax: Rt,
  cone: [new Uint8Array([255, 255])],
  horizonA: new Uint8Array(4),
  horizonB: new Uint8Array(4),
  slope: new Uint8Array([128, 128, 255, 255])
})), ha = /* @__PURE__ */ new WeakMap(), ca = /* @__PURE__ */ new Map();
function ma(n, t) {
  const e = typeof n == "string" ? ca : ha;
  return e.has(n) || e.set(n, la(n, t)), e.get(n);
}
function fa(n, t = {}) {
  if (!n) throw new Error("poppom: pass a height map (url, image, texture or { data, size }) or a PomBake");
  const e = n instanceof Wt ? n : da(), s = qt(e.coneTexture), i = qt(e.horizonTextureA), u = qt(e.horizonTextureB), f = qt(e.slopeTexture), m = qt(e.maxTexture), c = W(e.size), x = W(e.lodMax), o = W(Math.log2(e.size)), l = W(e.slopeRef), r = { bake: null }, z = (b) => (r.bake = b, s.value = b.coneTexture, i.value = b.horizonTextureA, u.value = b.horizonTextureB, f.value = b.slopeTexture, m.value = b.maxTexture, c.value = b.size, x.value = b.lodMax, o.value = Math.log2(b.size), l.value = b.slopeRef, b), B = n instanceof Wt ? Promise.resolve(z(n)) : ma(n, t.bakeOptions).then(z), d = t.repeat ?? 1, a = {
    depth: W(t.depth ?? 0.05),
    repeat: W(d.isVector2 ? d.clone() : new V.Vector2(d, d)),
    steps: W(t.steps ?? (t.method === "maxMip" ? 64 : 24)),
    relax: W(t.relax ?? 2),
    shadowSoftness: W(t.shadowSoftness ?? 0.25)
  }, w = t.method === "maxMip", h = t.shape || null;
  if (h && h.type !== "box" && h.type !== "cylinder") throw new Error("poppom: shape.type must be 'box' or 'cylinder'");
  let p, E, F, y, g, M, P;
  if (h) {
    const b = h.size ?? 1, _ = h.type === "box" ? b.isVector3 ? b.clone().multiplyScalar(0.5) : new V.Vector3(b / 2, b / 2, b / 2) : new V.Vector3(h.radius ?? 0.5, (h.height ?? 1) / 2, 0), G = { half: W(_), round: W(h.edgeRadius ?? 0.1) };
    a.edgeRadius = G.round, a.shapeHalf = G.half;
    const D = W(h.tile ?? (h.type === "box" ? _.x * 2 : Math.PI * _.x));
    a.tile = D;
    const R = a.repeat.div(D), Y = a.depth, S = Ve.mul(Ft(It, 1)).xyz, st = Ve.mul(Ft(ue, 1)).xyz, pt = de(S), St = he(S), xt = ce(() => {
      const At = S.toVar(), dt = it(S.sub(st)).toVar(), ht = A(0).toVar(), Vt = A(0).toVar(), yt = A(0).toVar(), Ht = A(0).toVar(), Xt = (Q) => {
        const T = ke(h.type, G, At.add(dt.mul(Q)).toVar(), (ot) => ot.toVar());
        return { f: T, hc: s.sample(T.uv.mul(R)).level(0) };
      }, kt = v(R.x, R.y);
      return Ut(Se, ({ i: Q }) => {
        X(A(Q).greaterThanEqual(a.steps.mul(2)), () => {
          vt();
        });
        const T = Xt(ht), ot = T.f.depth;
        X(T.f.exit.lessThan(Y.mul(-2e-3)), () => {
          Ht.assign(1), vt();
        });
        const _t = A(1).sub(T.hc.x).sub(ot.div(Y));
        X(_t.lessThanEqual(0), () => {
          yt.assign(1), vt();
        });
        const Bt = Z(dt, T.f.N), O = T.hc.y.mul(T.hc.y).mul(a.relax.mul(16)), bt = v(Bt.negate(), 0).div(Y), gt = Qt(v(A(1).sub(Bt.mul(Bt)), 0)).mul(T.f.rate).mul(kt);
        Vt.assign(ht), ht.addAssign(v(v(_t.div(bt.add(gt.div(v(O, 1e-3)))), Y.mul(0.02)), ot.negate()));
      }), X(yt.greaterThan(0.5), () => {
        const Q = ht.toVar();
        Ut(6, () => {
          const T = Vt.add(Q).mul(0.5).toVar(), ot = Xt(T);
          X(ot.f.depth.div(Y).add(ot.hc.x).sub(1).greaterThanEqual(0), () => {
            Q.assign(T);
          }).Else(() => {
            Vt.assign(T);
          });
        }), ht.assign(Q);
      }), me(yt.lessThan(0.5)), ht;
    })(), Tt = S.add(it(S.sub(st)).mul(xt)), J = ke(h.type, G, Tt), zt = (At) => Fe.transformDirection(At);
    y = zt(J.N);
    const Gt = zt(J.T), Ot = zt(J.B);
    g = Gt.mul(R.x), M = Ot.mul(R.y), p = J.uv.mul(R), E = C(Z(pt, J.T), Z(pt, J.B)).mul(R), F = C(Z(St, J.T), Z(St, J.B)).mul(R), P = J.depth.div(Y);
  } else {
    const b = (t.uv || je()).mul(a.repeat), _ = de(b), G = he(b), D = t._ground || null, R = !!D && D.mode === "near", Y = !!D && D.mode === "far", S = (dt) => Fe.transformDirection(j(...dt)), st = R ? S([0, 1, 0]) : it(Ke), pt = de(It), St = he(It), xt = ge(St, st), Tt = ge(st, pt), J = Z(pt, xt), zt = q(at(J).greaterThan(1e-20), A(1).div(J), A(0)), Gt = R ? S([1, 0, 0]).div(D.tile) : xt.mul(_.x).add(Tt.mul(G.x)).mul(zt), Ot = R ? S([0, 0, -1]).div(D.tile) : xt.mul(_.y).add(Tt.mul(G.y)).mul(zt), At = R ? j(b, 0) : ce(() => {
      const dt = b.toVar(), ht = _.toVar(), Vt = G.toVar(), yt = it(ue.sub(It)).toVar(), Ht = C(Z(yt, Gt), Z(yt, Ot)).negate().div(v(Z(yt, st), 0.04)).mul(a.depth).toVar(), Xt = v(v(tt(ht), tt(Vt)), 1e-9), kt = Be(0.5, 3, tt(Ht).div(Xt)).toVar(), Q = Ht.mul(kt).toVar(), T = A(0).toVar(), ot = Y ? tt(It.xz.sub(ue.xz)).toVar() : null, _t = Y ? tt(Q).mul(D.tile).toVar() : null;
      if (X(Y ? kt.greaterThan(2e-3).and(ot.add(_t).greaterThanEqual(D.radius.sub(D.band))) : kt.greaterThan(2e-3), () => {
        if (w) {
          const O = c, bt = Lt(dt).mul(O).sub(0.5).toVar(), gt = Q.mul(O), H = C(q(at(gt.x).lessThan(1e-6), A(1e-6), gt.x), q(at(gt.y).lessThan(1e-6), A(1e-6), gt.y)).toVar(), Et = C(1).div(H).toVar(), Dt = C(q(H.x.greaterThan(0), A(1), A(0)), q(H.y.greaterThan(0), A(1), A(0))).toVar(), et = v(at(H.x), at(H.y)), nt = k(A(1e-3).div(et), 1e-3).toVar(), N = xe(fe(Ee(v(et, 1))), 0, o).toVar(), Nt = A(1).toVar(), jt = (te) => s.sample(te.add(0.5).div(O)).level(0).x;
          Ut(Se, ({ i: te }) => {
            X(A(te).greaterThanEqual(a.steps).or(T.greaterThanEqual(1)), () => {
              Nt.assign(k(T, 1)), vt();
            });
            const ee = bt.add(H.mul(T)), ae = Ce(N), rt = fe(ee.div(ae)).toVar(), We = m.sample(rt.add(0.5).mul(ae).div(O)).level(N).x, Kt = rt.add(Dt).mul(ae).sub(bt).mul(Et), Yt = v(k(k(Kt.x, Kt.y), 1), T), be = A(1).sub(We);
            X(Yt.lessThan(be), () => {
              T.assign(Yt.add(nt));
              const wt = Kt.x.lessThanEqual(Kt.y), Zt = Lt(q(wt, rt.x, rt.y).mul(0.5)).greaterThan(0.25), $t = q(wt, Dt.x, Dt.y).greaterThan(0.5);
              N.assign(k(N.add(q(Zt.equal($t), A(1), A(0))), o));
            }).ElseIf(N.greaterThan(0.5), () => {
              T.assign(v(T, be)), N.subAssign(1);
            }).Else(() => {
              const wt = jt(rt), Zt = jt(rt.add(C(1, 0))), $t = jt(rt.add(C(0, 1))), Ge = jt(rt.add(C(1, 1))), we = Zt.sub(wt), Me = $t.sub(wt), se = Ge.sub(Zt).sub($t).add(wt), oe = ee.x.sub(rt.x), ne = ee.y.sub(rt.y), Oe = wt.add(we.mul(oe)).add(Me.mul(ne)).add(se.mul(oe).mul(ne)), He = we.mul(H.x).add(Me.mul(H.y)).add(se.mul(oe.mul(H.y).add(ne.mul(H.x)))), re = se.mul(H.x).mul(H.y), Jt = T.add(Oe).sub(1), Mt = He.add(1), Pt = A(1e9).toVar();
              X(Jt.greaterThanEqual(0), () => {
                Pt.assign(0);
              }).ElseIf(at(re).lessThan(1e-7), () => {
                X(Mt.greaterThan(1e-7), () => {
                  Pt.assign(Jt.negate().div(Mt));
                });
              }).Else(() => {
                const ie = Mt.mul(Mt).sub(re.mul(Jt).mul(4));
                X(ie.greaterThanEqual(0), () => {
                  const le = q(Mt.greaterThanEqual(0), Mt.add(Qt(ie)), Mt.sub(Qt(ie))).mul(-0.5), ve = le.div(re), Te = Jt.div(q(at(le).lessThan(1e-12), A(1e-12), le)), ze = k(ve, Te), Ae = v(ve, Te);
                  Pt.assign(q(ze.greaterThanEqual(0), ze, q(Ae.greaterThanEqual(0), Ae, A(1e9))));
                });
              }), X(Pt.lessThanEqual(Yt.sub(T).add(1e-6)), () => {
                Nt.assign(k(T.add(Pt), 1)), vt();
              }), T.assign(Yt.add(nt));
            });
          }), T.assign(Nt);
        } else {
          const O = xe(fe(Ee(v(v(k(tt(ht), tt(Vt)), 1e-9).mul(c), 1))), 0, x).toVar(), bt = s, gt = v(tt(Q), 1e-5).toVar(), H = A(0).toVar(), Et = A(-1).toVar(), Dt = (et) => et.add(bt.sample(dt.add(Q.mul(et))).level(O).x).sub(1);
          Ut(ua, ({ i: et }) => {
            X(A(et).greaterThanEqual(a.steps), () => {
              vt();
            });
            const nt = bt.sample(dt.add(Q.mul(T))).level(O);
            Et.assign(T.add(nt.x).sub(1)), X(Et.greaterThanEqual(0), () => {
              vt();
            });
            const N = nt.y.mul(nt.y).mul(a.relax.mul(16));
            H.assign(T), T.assign(k(T.add(v(N.mul(Et.negate()).div(gt.add(N)), 1e-3)), 1));
          }), X(Et.greaterThan(0).and(T.greaterThan(H)), () => {
            const et = H.toVar(), nt = T.toVar();
            Ut(6, () => {
              const N = et.add(nt).mul(0.5).toVar();
              X(Dt(N).greaterThanEqual(0), () => {
                nt.assign(N);
              }).Else(() => {
                et.assign(N);
              });
            }), T.assign(et.add(nt).mul(0.5));
          });
        }
      }), Y) {
        const O = Lt(Lt(qe.x.mul(0.06711056).add(qe.y.mul(583715e-8))).mul(52.9829189));
        me(ot.add(_t.mul(T)).lessThan(D.radius.sub(D.band.mul(O))));
      }
      const Bt = dt.add(Q.mul(T)).toVar();
      if (t.clip) {
        const O = Bt.div(a.repeat);
        me(k(O.x, O.y).lessThan(0).or(v(O.x, O.y).greaterThan(1)));
      }
      return j(Bt, T);
    })();
    p = At.xy, E = _, F = G, y = st, g = Gt, M = Ot, P = At.z;
  }
  const L = (b) => (b.isNode ? b : qt(b)).sample(p).grad(E, F), $ = (b) => it(it(g).mul(b.x).add(it(M).mul(b.y)).add(y.mul(b.z))), mt = L(f).xyz.mul(2).sub(1), lt = mt.xy.div(v(mt.z, 0.02)).div(l.negate()), I = it(y.sub(g.mul(lt.x).add(M.mul(lt.y)).mul(a.depth))), U = (b) => Ye.transformDirection(b), K = L(i), ft = L(u);
  return Object.assign(r, {
    ready: B,
    setBake: z,
    _coneT: s,
    _lodMax: x,
    uv: p,
    sample: L,
    tangentToWorld: $,
    shadowFor: (b) => ce(() => {
      const _ = it(b).toVar(), G = C(Z(_, g), Z(_, M)), D = Z(_, y), R = v(Qt(v(A(1).sub(D.mul(D)), 0)), 1e-4), Y = Le(G.y, G.x).mul(4 / Math.PI), S = (J) => v(A(1).sub(at(Ze(Y.sub(J).add(12), 8).sub(4))), 0), st = K, pt = ft, xt = Z(st.mul(st), Ft(S(0), S(1), S(2), S(3))).add(Z(pt.mul(pt), Ft(S(4), S(5), S(6), S(7)))).mul(Rt).mul(a.depth).mul(tt(G)).div(R), Tt = D.div(R);
      return Be(a.shadowSoftness.mul(-0.25), a.shadowSoftness.mul(0.75), Tt.sub(xt));
    })(),
    uniforms: a,
    normalWorld: I,
    normal: U(I),
    toView: U,
    height: s.sample(p).level(0).x,
    depth: P
  });
}
class De extends V.MeshStandardNodeMaterial {
  constructor({
    heightMap: t,
    bake: e,
    bakeOptions: s,
    map: i,
    normalMap: u,
    roughnessMap: f,
    metalnessMap: m,
    aoMap: c,
    selfShadow: x = !0,
    shadowStrength: o = 0.7,
    depth: l,
    repeat: r,
    uv: z,
    steps: B,
    relax: d,
    shadowSoftness: a,
    clip: w,
    method: h,
    shape: p,
    _ground: E,
    ...F
  } = {}) {
    if (super(F), !e && !t) throw new Error("poppom: PomMaterial needs { heightMap } (or { bake })");
    const y = fa(e || t, { bakeOptions: s, depth: l, repeat: r, uv: z, steps: B, relax: d, shadowSoftness: a, clip: w, method: h, shape: p, _ground: E });
    this.pom = y, this.ready = y.ready.then(() => this), this._shadowStrength = W(x ? o : 0);
    const g = i ? y.sample(i) : Ft(1);
    this.colorNode = Ft(g.rgb.mul(j(this.color.r, this.color.g, this.color.b)), g.a), this.normalNode = u ? y.toView(y.tangentToWorld(y.sample(u).xyz.mul(2).sub(1))) : y.normal, f && (this.roughnessNode = y.sample(f).g.mul(this.roughness)), m && (this.metalnessNode = y.sample(m).b.mul(this.metalness)), c && (this.aoNode = y.sample(c).r);
  }
  // Self-shadow: each light's direct contribution is scaled by the relief's shadow for that light's own direction
  // (2 texture reads, shared by all lights), so nothing has to be told where the lights are.
  setupLightingModel(t) {
    const e = super.setupLightingModel(t), s = e.direct.bind(e), i = this.pom, u = this._shadowStrength;
    return e.direct = (f, ...m) => {
      const c = Ue(A(1), i.shadowFor(Xe.transformDirection(f.lightDirection)), u);
      return s({ ...f, lightColor: f.lightColor.mul(c) }, ...m);
    }, e;
  }
  get bake() {
    return this.pom.bake;
  }
  set bake(t) {
    this.pom.setBake(t);
  }
  get edgeRadius() {
    return this.pom.uniforms.edgeRadius?.value;
  }
  set edgeRadius(t) {
    this.pom.uniforms.edgeRadius && (this.pom.uniforms.edgeRadius.value = t);
  }
  get steps() {
    return this.pom.uniforms.steps.value;
  }
  set steps(t) {
    this.pom.uniforms.steps.value = t;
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
  get shadowStrength() {
    return this._shadowStrength.value;
  }
  set shadowStrength(t) {
    this._shadowStrength.value = t;
  }
}
const ct = 32, Pe = 16384, Ie = new V.Frustum(), pa = new V.Matrix4(), pe = new V.Box3(), ga = new V.Vector3(), xa = new V.Vector2();
class Ma extends V.Group {
  constructor({ size: t = 100, tile: e = 1, meshRadius: s = 16, blendBand: i = 0.5, quadPixels: u = 4, shape: f, clip: m, uv: c, repeat: x, ...o } = {}) {
    super(), this.size = t, this.quadPixels = u;
    const l = this._u = { tile: W(e), radius: W(s), band: W(i), r0: W(2), cam: W(new V.Vector3()), half: W(t / 2) };
    this.far = new V.Mesh(
      new V.PlaneGeometry(t, t).rotateX(-Math.PI / 2),
      new De({ ...o, repeat: t / e, _ground: { mode: "far", ...l } })
    );
    const r = ct + 1, z = new Float32Array(r * r * 3), B = new Float32Array(r * r * 3), d = new Uint32Array(ct * ct * 6);
    for (let I = 0; I < r; I++) for (let U = 0; U < r; U++)
      z[(I * r + U) * 3] = U, z[(I * r + U) * 3 + 2] = I, B[(I * r + U) * 3 + 1] = 1;
    for (let I = 0, U = 0; I < ct; I++) for (let K = 0; K < ct; K++) {
      const ft = I * r + K, ut = ft + 1, b = ft + r, _ = b + 1;
      d[U++] = ft, d[U++] = b, d[U++] = ut, d[U++] = ut, d[U++] = b, d[U++] = _;
    }
    const a = new V.InstancedBufferGeometry();
    a.setAttribute("position", new V.BufferAttribute(z, 3)), a.setAttribute("normal", new V.BufferAttribute(B, 3)), a.setIndex(new V.BufferAttribute(d, 1)), this._blocks = new V.InstancedBufferAttribute(new Float32Array(Pe * 4), 4), this._blocks.setUsage(V.DynamicDrawUsage), a.setAttribute("pomBlock", this._blocks), a.instanceCount = 0;
    const w = $e("pomBlock", "vec4"), h = w.z.div(ct), p = Je.xz, E = w.xy.add(p.mul(h)), F = l.r0.mul(Ce(w.w)), y = tt(j(E.sub(l.cam.xz), l.cam.y)), g = xe(y.sub(F.mul(0.75)).div(F.mul(0.25)), 0, 1), M = E.sub(Lt(p.mul(0.5)).mul(2).mul(h).mul(g)), P = C(M.x.add(l.half), l.half.sub(M.y)).div(l.tile), L = new De({ ...o, uv: Qe(P), repeat: 1, _ground: { mode: "near", ...l } }), $ = L.pom, mt = (I) => $._coneT.sample(P).level(k(I, $._lodMax)).x, lt = Ue(mt(w.w), mt(w.w.add(1)), g);
    L.positionNode = j(M.x, lt.sub(1).mul($.uniforms.depth), M.y), L.side = V.DoubleSide, this.near = new V.Mesh(a, L), this.near.frustumCulled = !1, this.near.onBeforeRender = (I, U, K) => this.update(K, I), this.add(this.far, this.near), this.ready = Promise.all([this.far.material.ready, L.ready]).then(() => this);
  }
  /** Choose the mesh blocks for this camera. Called automatically before each render of the ground. */
  update(t, e) {
    const s = this._u, i = this.near.material.bake, u = this.size / 2, f = this._blocks.array;
    this.updateWorldMatrix(!0, !1), Ie.setFromProjectionMatrix(pa.multiplyMatrices(t.projectionMatrix, t.matrixWorldInverse).multiply(this.matrixWorld), t.coordinateSystem, t.reversedDepth);
    const m = this.worldToLocal(ga.setFromMatrixPosition(t.matrixWorld));
    s.cam.value.copy(m);
    const c = s.tile.value / (i ? i.size : 64), x = c * ct, o = e.getDrawingBufferSize(xa).y / 2 / Math.tan(V.MathUtils.degToRad(t.fov || 50) / 2), l = s.r0.value = Math.max(c * o / Math.max(this.quadPixels, 0.1), 6 * x);
    let r = 0;
    for (; x * 2 ** r < this.size - 1e-6; ) r++;
    const z = s.radius.value + 1e-3, B = this.near.material.depth, d = Math.abs(m.y);
    let a = 0;
    const w = (h, p, E) => {
      const F = x * 2 ** E;
      if (h >= u - 1e-6 || p >= u - 1e-6 || (pe.min.set(h, -B, p), pe.max.set(h + F, 0, p + F), !Ie.intersectsBox(pe))) return;
      const y = Math.max(h - m.x, 0, m.x - (h + F)), g = Math.max(p - m.z, 0, m.z - (p + F)), M = Math.hypot(y, g);
      if (M > z) return;
      if (E === 0 || Math.hypot(M, d) > l * 2 ** (E - 1)) {
        a < Pe && (f[a * 4] = h, f[a * 4 + 1] = p, f[a * 4 + 2] = F, f[a * 4 + 3] = E, a++);
        return;
      }
      const P = F / 2;
      w(h, p, E - 1), w(h + P, p, E - 1), w(h, p + P, E - 1), w(h + P, p + P, E - 1);
    };
    w(-u, -u, r), this.blockCount = a, this.near.geometry.instanceCount = a, this._blocks.needsUpdate = !0;
  }
  get meshRadius() {
    return this._u.radius.value;
  }
  set meshRadius(t) {
    this._u.radius.value = t;
  }
  get blendBand() {
    return this._u.band.value;
  }
  set blendBand(t) {
    this._u.band.value = t;
  }
  get depth() {
    return this.far.material.depth;
  }
  set depth(t) {
    this.far.material.depth = this.near.material.depth = t;
  }
  get shadowStrength() {
    return this.far.material.shadowStrength;
  }
  set shadowStrength(t) {
    this.far.material.shadowStrength = this.near.material.shadowStrength = t;
  }
  /** triangles in the mesh part this frame */
  get triangles() {
    return (this.blockCount || 0) * ct * ct * 2;
  }
  dispose() {
    this.far.geometry.dispose(), this.near.geometry.dispose(), this.far.material.dispose(), this.near.material.dispose();
  }
}
export {
  Wt as PomBake,
  Ma as PomGround,
  De as PomMaterial,
  na as bakeHeightData,
  la as bakeHeightMap,
  ra as deserializeBake,
  wa as loadBake,
  fa as parallaxOcclusion,
  ba as serializeBake
};

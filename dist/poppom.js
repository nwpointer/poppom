import * as V from "three/webgpu";
import { uniform as W, vec4 as Ft, vec3 as j, mix as Ue, float as A, cameraWorldMatrix as Xe, texture as qt, modelWorldMatrixInverse as Ve, positionWorld as It, cameraPosition as le, dFdx as ue, dFdy as de, Fn as he, normalize as it, max as v, Loop as Ut, If as X, Break as vt, dot as Z, sqrt as Qt, Discard as ce, vec2 as C, uv as je, normalWorldGeometry as Ke, cross as pe, select as q, abs as at, length as tt, smoothstep as Be, fract as Lt, min as k, clamp as xe, floor as me, log2 as Ee, exp2 as Ce, screenCoordinate as qe, atan as Le, modelWorldMatrix as Fe, cameraViewMatrix as Ye, mod as Ze, attribute as $e, positionLocal as Je, varying as Qe } from "three/tsl";
function Ne(r, t, e, s, i = 0, u = 0, f = t) {
  const m = 2 * e + 1, c = 64, g = t - 1, o = new Float32Array(m * m);
  for (let d = -e; d <= e; d++) for (let a = -e; a <= e; a++) o[(d + e) * m + a + e] = Math.hypot(a, d) / t;
  const l = new Float32Array((f - u) * t), n = i > 0 ? new Float32Array((f - u) * t) : null, T = new Float32Array(t * t), B = new Float32Array(t * t);
  for (let d = 0; d < t; d++) for (let a = 0; a < t; a++) {
    let w = 0;
    for (let h = -e; h <= e; h++) {
      const p = r[d * t + (a + h & g)];
      p > w && (w = p);
    }
    T[d * t + a] = w;
  }
  for (let d = u; d < f; d++) for (let a = 0; a < t; a++) {
    let w = 0;
    for (let h = -e; h <= e; h++) {
      const p = T[(d + h & g) * t + a];
      p > w && (w = p);
    }
    B[d * t + a] = w;
  }
  for (let d = u; d < f; d++) {
    for (let a = 0; a < t; a++) {
      const w = r[d * t + a], h = B[d * t + a] - w;
      let p = e / t / Math.max(1 - w, 1e-3), E = p;
      const F = (y, x) => {
        const M = r[(d + x & g) * t + (a + y & g)] - w;
        if (M > 1e-5) {
          const P = o[(x + e) * m + e + y], L = P / M;
          if (L < p && (p = L), M > i + 1e-5) {
            const $ = P / (M - i);
            $ < E && (E = $);
          }
        }
      };
      for (let y = 1; y <= e; y++) {
        const x = y / t;
        if (x >= p * h && (h - i <= 0 || x >= E * (h - i))) break;
        for (let M = -y; M <= y; M++)
          F(M, -y), F(M, y);
        for (let M = -y + 1; M < y; M++)
          F(-y, M), F(y, M);
      }
      l[(d - u) * t + a] = p > c ? c : p, n && (n[(d - u) * t + a] = E > c ? c : E);
    }
    s && (d & 7) === 7 && s((d + 1) / t);
  }
  return n && (l.eps = n), l;
}
const Rt = 64;
function ta(r, t, e = t / 4, s = 0, i = t) {
  const u = new Uint8Array((i - s) * t * 4), f = new Uint8Array((i - s) * t * 4), m = t - 1, c = [];
  for (let o = 1; o <= Math.min(32, e); o++) c.push(o);
  for (let o = 36; o <= e; o += 4) c.push(o);
  let g = 0;
  for (let o = 0; o < t * t; o++) r[o] > g && (g = r[o]);
  for (let o = 0; o < 8; o++) {
    const l = Math.cos(o * Math.PI / 4), n = Math.sin(o * Math.PI / 4), T = o < 4 ? u : f, B = o & 3, d = c.map((h) => Math.round(l * h)), a = c.map((h) => Math.round(n * h)), w = c.map((h, p) => t / Math.hypot(d[p], a[p]));
    for (let h = s; h < i; h++) for (let p = 0; p < t; p++) {
      const E = r[h * t + p], F = g - E;
      let y = 0;
      for (let x = 0; x < c.length && !(F * w[x] <= y); x++) {
        const M = (r[(h + a[x] & m) * t + (p + d[x] & m)] - E) * w[x];
        M > y && (y = M);
      }
      T[((h - s) * t + p) * 4 + B] = Math.round(255 * Math.sqrt(Math.min(y, Rt) / Rt));
    }
  }
  return { a: u, b: f };
}
const ea = (r) => Math.floor(255 * Math.sqrt(Math.min(r, 16) / 16)), aa = (r, t) => Math.max(2, Math.min(r, t >> 2)), ge = 1, Re = 1297043536, sa = 16, oa = 0.04;
function ra(r, t, { onProgress: e } = {}) {
  if (t & t - 1 || r.length !== t * t) throw new Error("poppom: height must be size x size with size a power of two");
  const s = t, i = Math.max(0, Math.log2(s) - 4), u = [r];
  for (let l = 1; l <= i; l++) {
    const n = s >> l - 1, T = s >> l, B = u[l - 1], d = new Float32Array(T * T);
    for (let a = 0; a < T; a++) for (let w = 0; w < T; w++) d[a * T + w] = 0.25 * (B[2 * a * n + 2 * w] + B[2 * a * n + 2 * w + 1] + B[(2 * a + 1) * n + 2 * w] + B[(2 * a + 1) * n + 2 * w + 1]);
    u.push(d);
  }
  const f = u.map((l, n) => {
    const T = s >> n, B = Ne(l, T, aa(sa, T), n === 0 && e ? (a) => e(a * 0.7) : null, oa).eps, d = new Uint8Array(T * T * 2);
    for (let a = 0; a < T * T; a++)
      d[2 * a] = Math.round(Math.min(Math.max(l[a], 0), 1) * 255), d[2 * a + 1] = ea(B[a]);
    return d;
  }), m = ta(r, s);
  e?.(0.95);
  const c = 8 / s, g = new Uint8Array(s * s * 4), o = s - 1;
  for (let l = 0; l < s; l++) for (let n = 0; n < s; n++) {
    const T = (r[l * s + (n + 1 & o)] - r[l * s + (n - 1 & o)]) * 0.5 * s * c, B = (r[(l + 1 & o) * s + n] - r[(l - 1 & o) * s + n]) * 0.5 * s * c, d = 1 / Math.hypot(T, B, 1), a = (l * s + n) * 4;
    g[a] = Math.round((-T * d * 0.5 + 0.5) * 255), g[a + 1] = Math.round((-B * d * 0.5 + 0.5) * 255), g[a + 2] = Math.round((d * 0.5 + 0.5) * 255), g[a + 3] = 255;
  }
  return e?.(1), { format: ge, size: s, lodMax: i, slopeRef: c, horizonMax: Rt, cone: f, horizonA: m.a, horizonB: m.b, slope: g };
}
function ba(r) {
  const t = r.data || r, e = [...t.cone, t.horizonA, t.horizonB, t.slope], s = new Float64Array([Re, t.format, t.size, t.lodMax, t.slopeRef, t.horizonMax]), i = new Uint8Array(s.byteLength + e.reduce((f, m) => f + m.length, 0));
  i.set(new Uint8Array(s.buffer), 0);
  let u = s.byteLength;
  for (const f of e)
    i.set(f, u), u += f.length;
  return i.buffer;
}
function na(r) {
  const t = new Float64Array(r.slice(0, 48));
  if (t[0] !== Re || t[1] !== ge) throw new Error("poppom: not a bake file, or made by another version: bake again");
  const e = t[2], s = t[3], i = new Uint8Array(r);
  let u = 48;
  const f = (c) => {
    const g = i.slice(u, u + c);
    return u += c, g;
  }, m = [];
  for (let c = 0; c <= s; c++) m.push(f((e >> c) * (e >> c) * 2));
  return { format: ge, size: e, lodMax: s, slopeRef: t[4], horizonMax: t[5], cone: m, horizonA: f(e * e * 4), horizonB: f(e * e * 4), slope: f(e * e * 4) };
}
function Ct(r, t, e, s) {
  const i = new V.DataTexture(r, t, t, e, V.UnsignedByteType);
  return i.wrapS = i.wrapT = V.RepeatWrapping, i.magFilter = V.LinearFilter, s ? (i.mipmaps = s.map((u, f) => ({ data: u, width: t >> f, height: t >> f })), i.minFilter = V.LinearMipmapNearestFilter, i.generateMipmaps = !1) : (i.minFilter = V.LinearMipmapLinearFilter, i.generateMipmaps = !0), i.colorSpace = V.NoColorSpace, i.needsUpdate = !0, i;
}
class Wt {
  constructor(t) {
    this.data = t, this.size = t.size, this.lodMax = t.lodMax, this.slopeRef = t.slopeRef, this.horizonMax = t.horizonMax, this.coneTexture = Ct(t.cone[0], t.size, V.RGFormat, t.cone), this.horizonTextureA = Ct(t.horizonA, t.size, V.RGBAFormat), this.horizonTextureB = Ct(t.horizonB, t.size, V.RGBAFormat), this.slopeTexture = Ct(t.slope, t.size, V.RGBAFormat);
    const e = t.size, s = e - 1, i = t.cone[0], u = new Uint8Array(e * e), f = [u];
    for (let m = 0; m < e; m++) for (let c = 0; c < e; c++) {
      const g = c + 1 & s, o = (m + 1 & s) * e;
      u[m * e + c] = Math.max(i[(m * e + c) * 2], i[(m * e + g) * 2], i[(o + c) * 2], i[(o + g) * 2]);
    }
    for (let m = e >> 1; m >= 1; m >>= 1) {
      const c = f[f.length - 1], g = m * 2, o = new Uint8Array(m * m);
      for (let l = 0; l < m; l++) for (let n = 0; n < m; n++) o[l * m + n] = Math.max(c[2 * l * g + 2 * n], c[2 * l * g + 2 * n + 1], c[(2 * l + 1) * g + 2 * n], c[(2 * l + 1) * g + 2 * n + 1]);
      f.push(o);
    }
    this.maxTexture = Ct(u, e, V.RedFormat, f), this.maxTexture.magFilter = V.NearestFilter, this.maxTexture.minFilter = V.NearestMipmapNearestFilter;
  }
  dispose() {
    for (const t of [this.coneTexture, this.horizonTextureA, this.horizonTextureB, this.slopeTexture, this.maxTexture]) t.dispose();
  }
}
async function ia(r, t, e, s) {
  if (r?.isTexture) {
    for (let l = 0; !(r.image && (r.image.data || r.image.width)); l++) {
      if (l > 600) throw new Error("poppom: the height map texture never got an image");
      await new Promise((n) => setTimeout(n, 50));
    }
    const o = r.image;
    if (o.data) {
      if (o.width !== o.height) throw new Error("poppom: a data height map must be square");
      const l = o.width * o.height, n = o.data.length / l, T = o.data instanceof Float32Array ? 1 : 1 / 255, B = new Float32Array(l);
      for (let d = 0; d < l; d++) B[d] = o.data[d * n + Math.min(e, n - 1)] * T;
      r = { data: B, size: o.width };
    } else r = o;
  }
  if (r?.data && r.size && !(r instanceof (globalThis.ImageData || class {
  }))) {
    const o = r.size, l = r.data instanceof Float32Array ? r.data : Float32Array.from(r.data, (n) => n / 255);
    return { height: s ? l.map((n) => 1 - n) : l, N: o };
  }
  let i = r;
  typeof r == "string" && (i = await createImageBitmap(await (await fetch(r)).blob()));
  const u = t || 2 ** Math.round(Math.log2(Math.min(2048, Math.max(64, i.width || 512)))), m = (typeof OffscreenCanvas < "u" ? new OffscreenCanvas(u, u) : Object.assign(document.createElement("canvas"), { width: u, height: u })).getContext("2d", { willReadFrequently: !0 });
  if (i instanceof (globalThis.ImageData || class {
  })) {
    const o = new OffscreenCanvas(i.width, i.height);
    o.getContext("2d").putImageData(i, 0, 0), i = o;
  }
  m.drawImage(i, 0, 0, u, u);
  const c = m.getImageData(0, 0, u, u).data, g = new Float32Array(u * u);
  for (let o = 0; o < u; o++) for (let l = 0; l < u; l++) {
    const n = c[((u - 1 - o) * u + l) * 4 + e] / 255;
    g[o * u + l] = s ? 1 - n : n;
  }
  return { height: g, N: u };
}
async function la(r, { size: t, channel: e = 0, invert: s = !1, onProgress: i } = {}) {
  const { height: u, N: f } = await ia(r, t, e, s);
  return new Wt(ra(u, f, { onProgress: i }));
}
async function wa(r) {
  const t = typeof r == "string" ? await (await fetch(r)).arrayBuffer() : r;
  return new Wt(na(t));
}
const ua = 64, Se = 160;
function ke(r, t, e, s = (i) => i) {
  const i = (x) => q(x.greaterThanEqual(0), A(1), A(-1)), u = (x, M) => {
    const P = s(it(M.sub(x.mul(Z(M, x)))));
    return { N: x, T: P, B: pe(x, P) };
  };
  if (r === "box") {
    const x = t.half, M = k(t.round, k(x.x, k(x.y, x.z)).mul(0.9)), P = x.sub(M), L = at(e), $ = s(L.sub(P)), mt = s(v($, 0)), lt = s(tt(mt)), I = s(lt.add(k(v($.x, v($.y, $.z)), 0)).sub(M).negate()), U = (S) => q(S.x.greaterThanEqual(v(S.y, S.z)), j(1, 0, 0), q(S.z.greaterThanEqual(S.y), j(0, 0, 1), j(0, 1, 0))), K = s(j(i(e.x), i(e.y), i(e.z))), ft = s(q(lt.greaterThan(1e-5), mt.div(v(lt, 1e-5)), U($)).mul(K)), ut = s(at(ft)), b = v(ut.x, v(ut.y, ut.z)), _ = s(k(L, P).add(ut.div(b).mul(M)).mul(K)), G = s(U(ut)), D = G.x.greaterThan(0.5), R = G.z.greaterThan(0.5), Y = q(lt.greaterThan(1e-5), A(1).div(b.mul(b)).mul(M.div(v(M.sub(v(I, 0)), M.mul(0.25)))), A(1));
    return {
      depth: I,
      rate: Y,
      exit: k(x.x.sub(L.x), k(x.y.sub(L.y), x.z.sub(L.z))),
      uv: q(D, C(K.x.negate().mul(_.z).add(x.z), _.y.add(x.y)), q(R, C(K.z.mul(_.x).add(x.x), _.y.add(x.y)), C(_.x.add(x.x), K.y.negate().mul(_.z).add(x.z)))),
      ...u(ft, q(D, j(0, 0, 1).mul(K.x.negate()), q(R, j(1, 0, 0).mul(K.z), j(1, 0, 0))))
    };
  }
  const f = t.half.x, m = t.half.y, c = k(t.round, k(f, m).mul(0.9)), g = v(tt(e.xz), 1e-6), o = s(e.xz.div(g)), l = i(e.y), n = C(g, at(e.y)), T = C(f.sub(c), m.sub(c)), B = s(n.sub(T)), d = s(v(B, 0)), a = s(tt(d)), w = s(a.add(k(v(B.x, B.y), 0)).sub(c).negate()), h = s(q(a.greaterThan(1e-5), d.div(v(a, 1e-5)), q(B.x.greaterThanEqual(B.y), C(1, 0), C(0, 1)))), p = v(h.x, h.y), E = s(k(n, T).add(h.div(p).mul(c))), F = h.x.greaterThanEqual(h.y), y = s(j(o.x.mul(h.x), l.mul(h.y), o.y.mul(h.x)));
  return {
    depth: w,
    exit: k(f.sub(g), m.sub(n.y)),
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
function ma(r, t) {
  const e = typeof r == "string" ? ca : ha;
  return e.has(r) || e.set(r, la(r, t)), e.get(r);
}
function fa(r, t = {}) {
  if (!r) throw new Error("poppom: pass a height map (url, image, texture or { data, size }) or a PomBake");
  const e = r instanceof Wt ? r : da(), s = qt(e.coneTexture), i = qt(e.horizonTextureA), u = qt(e.horizonTextureB), f = qt(e.slopeTexture), m = qt(e.maxTexture), c = W(e.size), g = W(e.lodMax), o = W(Math.log2(e.size)), l = W(e.slopeRef), n = { bake: null }, T = (b) => (n.bake = b, s.value = b.coneTexture, i.value = b.horizonTextureA, u.value = b.horizonTextureB, f.value = b.slopeTexture, m.value = b.maxTexture, c.value = b.size, g.value = b.lodMax, o.value = Math.log2(b.size), l.value = b.slopeRef, b), B = r instanceof Wt ? Promise.resolve(T(r)) : ma(r, t.bakeOptions).then(T), d = t.repeat ?? 1, a = {
    depth: W(t.depth ?? 0.05),
    repeat: W(d.isVector2 ? d.clone() : new V.Vector2(d, d)),
    steps: W(t.steps ?? (t.method === "maxMip" ? 64 : 24)),
    relax: W(t.relax ?? 2),
    shadowSoftness: W(t.shadowSoftness ?? 0.25)
  }, w = t.method === "maxMip", h = t.shape || null;
  if (h && h.type !== "box" && h.type !== "cylinder") throw new Error("poppom: shape.type must be 'box' or 'cylinder'");
  let p, E, F, y, x, M, P;
  if (h) {
    const b = h.size ?? 1, _ = h.type === "box" ? b.isVector3 ? b.clone().multiplyScalar(0.5) : new V.Vector3(b / 2, b / 2, b / 2) : new V.Vector3(h.radius ?? 0.5, (h.height ?? 1) / 2, 0), G = { half: W(_), round: W(h.edgeRadius ?? 0.1) };
    a.edgeRadius = G.round, a.shapeHalf = G.half;
    const D = W(h.tile ?? (h.type === "box" ? _.x * 2 : Math.PI * _.x));
    a.tile = D;
    const R = a.repeat.div(D), Y = a.depth, S = Ve.mul(Ft(It, 1)).xyz, st = Ve.mul(Ft(le, 1)).xyz, pt = ue(S), St = de(S), gt = he(() => {
      const At = S.toVar(), dt = it(S.sub(st)).toVar(), ht = A(0).toVar(), Vt = A(0).toVar(), yt = A(0).toVar(), Ht = A(0).toVar(), Xt = (Q) => {
        const z = ke(h.type, G, At.add(dt.mul(Q)).toVar(), (ot) => ot.toVar());
        return { f: z, hc: s.sample(z.uv.mul(R)).level(0) };
      }, kt = v(R.x, R.y);
      return Ut(Se, ({ i: Q }) => {
        X(A(Q).greaterThanEqual(a.steps.mul(2)), () => {
          vt();
        });
        const z = Xt(ht), ot = z.f.depth;
        X(z.f.exit.lessThan(Y.mul(-2e-3)), () => {
          Ht.assign(1), vt();
        });
        const _t = A(1).sub(z.hc.x).sub(ot.div(Y));
        X(_t.lessThanEqual(0), () => {
          yt.assign(1), vt();
        });
        const Bt = Z(dt, z.f.N), O = z.hc.y.mul(z.hc.y).mul(a.relax.mul(16)), bt = v(Bt.negate(), 0).div(Y), xt = Qt(v(A(1).sub(Bt.mul(Bt)), 0)).mul(z.f.rate).mul(kt);
        Vt.assign(ht), ht.addAssign(v(v(_t.div(bt.add(xt.div(v(O, 1e-3)))), Y.mul(0.02)), ot.negate()));
      }), X(yt.greaterThan(0.5), () => {
        const Q = ht.toVar();
        Ut(6, () => {
          const z = Vt.add(Q).mul(0.5).toVar(), ot = Xt(z);
          X(ot.f.depth.div(Y).add(ot.hc.x).sub(1).greaterThanEqual(0), () => {
            Q.assign(z);
          }).Else(() => {
            Vt.assign(z);
          });
        }), ht.assign(Q);
      }), ce(yt.lessThan(0.5)), ht;
    })(), Tt = S.add(it(S.sub(st)).mul(gt)), J = ke(h.type, G, Tt), zt = (At) => Fe.transformDirection(At);
    y = zt(J.N);
    const Gt = zt(J.T), Ot = zt(J.B);
    x = Gt.mul(R.x), M = Ot.mul(R.y), p = J.uv.mul(R), E = C(Z(pt, J.T), Z(pt, J.B)).mul(R), F = C(Z(St, J.T), Z(St, J.B)).mul(R), P = J.depth.div(Y);
  } else {
    const b = (t.uv || je()).mul(a.repeat), _ = ue(b), G = de(b), D = t._ground || null, R = !!D && D.mode === "near", Y = !!D && D.mode === "far", S = (dt) => Fe.transformDirection(j(...dt)), st = R ? S([0, 1, 0]) : it(Ke), pt = ue(It), St = de(It), gt = pe(St, st), Tt = pe(st, pt), J = Z(pt, gt), zt = q(at(J).greaterThan(1e-20), A(1).div(J), A(0)), Gt = R ? S([1, 0, 0]).div(D.tile) : gt.mul(_.x).add(Tt.mul(G.x)).mul(zt), Ot = R ? S([0, 0, -1]).div(D.tile) : gt.mul(_.y).add(Tt.mul(G.y)).mul(zt), At = R ? j(b, 0) : he(() => {
      const dt = b.toVar(), ht = _.toVar(), Vt = G.toVar(), yt = it(le.sub(It)).toVar(), Ht = C(Z(yt, Gt), Z(yt, Ot)).negate().div(v(Z(yt, st), 0.04)).mul(a.depth).toVar(), Xt = v(v(tt(ht), tt(Vt)), 1e-9), kt = Be(0.5, 3, tt(Ht).div(Xt)).toVar(), Q = Ht.mul(kt).toVar(), z = A(0).toVar(), ot = Y ? tt(It.xz.sub(le.xz)).toVar() : null, _t = Y ? tt(Q).mul(D.tile).toVar() : null;
      if (X(Y ? kt.greaterThan(2e-3).and(ot.add(_t).greaterThanEqual(D.radius.sub(D.band))) : kt.greaterThan(2e-3), () => {
        if (w) {
          const O = c, bt = Lt(dt).mul(O).sub(0.5).toVar(), xt = Q.mul(O), H = C(q(at(xt.x).lessThan(1e-6), A(1e-6), xt.x), q(at(xt.y).lessThan(1e-6), A(1e-6), xt.y)).toVar(), Et = C(1).div(H).toVar(), Dt = C(q(H.x.greaterThan(0), A(1), A(0)), q(H.y.greaterThan(0), A(1), A(0))).toVar(), et = v(at(H.x), at(H.y)), rt = k(A(1e-3).div(et), 1e-3).toVar(), N = xe(me(Ee(v(et, 1))), 0, o).toVar(), ye = A(1).toVar(), jt = (Nt) => s.sample(Nt.add(0.5).div(O)).level(0).x;
          Ut(Se, ({ i: Nt }) => {
            X(A(Nt).greaterThanEqual(a.steps).or(z.greaterThanEqual(1)), () => {
              vt();
            });
            const te = bt.add(H.mul(z)), ee = Ce(N), nt = me(te.div(ee)).toVar(), We = m.sample(nt.add(0.5).mul(ee).div(O)).level(N).x, Kt = nt.add(Dt).mul(ee).sub(bt).mul(Et), Yt = v(k(k(Kt.x, Kt.y), 1), z), be = A(1).sub(We);
            X(Yt.lessThan(be), () => {
              z.assign(Yt.add(rt));
              const wt = Kt.x.lessThanEqual(Kt.y), Zt = Lt(q(wt, nt.x, nt.y).mul(0.5)).greaterThan(0.25), $t = q(wt, Dt.x, Dt.y).greaterThan(0.5);
              N.assign(k(N.add(q(Zt.equal($t), A(1), A(0))), o));
            }).ElseIf(N.greaterThan(0.5), () => {
              z.assign(v(z, be)), N.subAssign(1);
            }).Else(() => {
              const wt = jt(nt), Zt = jt(nt.add(C(1, 0))), $t = jt(nt.add(C(0, 1))), Ge = jt(nt.add(C(1, 1))), we = Zt.sub(wt), Me = $t.sub(wt), ae = Ge.sub(Zt).sub($t).add(wt), se = te.x.sub(nt.x), oe = te.y.sub(nt.y), Oe = wt.add(we.mul(se)).add(Me.mul(oe)).add(ae.mul(se).mul(oe)), He = we.mul(H.x).add(Me.mul(H.y)).add(ae.mul(se.mul(H.y).add(oe.mul(H.x)))), re = ae.mul(H.x).mul(H.y), Jt = z.add(Oe).sub(1), Mt = He.add(1), Pt = A(1e9).toVar();
              X(Jt.greaterThanEqual(0), () => {
                Pt.assign(0);
              }).ElseIf(at(re).lessThan(1e-7), () => {
                X(Mt.greaterThan(1e-7), () => {
                  Pt.assign(Jt.negate().div(Mt));
                });
              }).Else(() => {
                const ne = Mt.mul(Mt).sub(re.mul(Jt).mul(4));
                X(ne.greaterThanEqual(0), () => {
                  const ie = q(Mt.greaterThanEqual(0), Mt.add(Qt(ne)), Mt.sub(Qt(ne))).mul(-0.5), ve = ie.div(re), Te = Jt.div(q(at(ie).lessThan(1e-12), A(1e-12), ie)), ze = k(ve, Te), Ae = v(ve, Te);
                  Pt.assign(q(ze.greaterThanEqual(0), ze, q(Ae.greaterThanEqual(0), Ae, A(1e9))));
                });
              }), X(Pt.lessThanEqual(Yt.sub(z).add(1e-6)), () => {
                ye.assign(k(z.add(Pt), 1)), vt();
              }), z.assign(Yt.add(rt));
            });
          }), z.assign(ye);
        } else {
          const O = xe(me(Ee(v(v(k(tt(ht), tt(Vt)), 1e-9).mul(c), 1))), 0, g).toVar(), bt = s, xt = v(tt(Q), 1e-5).toVar(), H = A(0).toVar(), Et = A(-1).toVar(), Dt = (et) => et.add(bt.sample(dt.add(Q.mul(et))).level(O).x).sub(1);
          Ut(ua, ({ i: et }) => {
            X(A(et).greaterThanEqual(a.steps), () => {
              vt();
            });
            const rt = bt.sample(dt.add(Q.mul(z))).level(O);
            Et.assign(z.add(rt.x).sub(1)), X(Et.greaterThanEqual(0), () => {
              vt();
            });
            const N = rt.y.mul(rt.y).mul(a.relax.mul(16));
            H.assign(z), z.assign(k(z.add(v(N.mul(Et.negate()).div(xt.add(N)), 1e-3)), 1));
          }), X(Et.greaterThan(0).and(z.greaterThan(H)), () => {
            const et = H.toVar(), rt = z.toVar();
            Ut(6, () => {
              const N = et.add(rt).mul(0.5).toVar();
              X(Dt(N).greaterThanEqual(0), () => {
                rt.assign(N);
              }).Else(() => {
                et.assign(N);
              });
            }), z.assign(et.add(rt).mul(0.5));
          });
        }
      }), Y) {
        const O = Lt(Lt(qe.x.mul(0.06711056).add(qe.y.mul(583715e-8))).mul(52.9829189));
        ce(ot.add(_t.mul(z)).lessThan(D.radius.sub(D.band.mul(O))));
      }
      const Bt = dt.add(Q.mul(z)).toVar();
      if (t.clip) {
        const O = Bt.div(a.repeat);
        ce(k(O.x, O.y).lessThan(0).or(v(O.x, O.y).greaterThan(1)));
      }
      return j(Bt, z);
    })();
    p = At.xy, E = _, F = G, y = st, x = Gt, M = Ot, P = At.z;
  }
  const L = (b) => (b.isNode ? b : qt(b)).sample(p).grad(E, F), $ = (b) => it(it(x).mul(b.x).add(it(M).mul(b.y)).add(y.mul(b.z))), mt = L(f).xyz.mul(2).sub(1), lt = mt.xy.div(v(mt.z, 0.02)).div(l.negate()), I = it(y.sub(x.mul(lt.x).add(M.mul(lt.y)).mul(a.depth))), U = (b) => Ye.transformDirection(b), K = L(i), ft = L(u);
  return Object.assign(n, {
    ready: B,
    setBake: T,
    _coneT: s,
    _lodMax: g,
    uv: p,
    sample: L,
    tangentToWorld: $,
    shadowFor: (b) => he(() => {
      const _ = it(b).toVar(), G = C(Z(_, x), Z(_, M)), D = Z(_, y), R = v(Qt(v(A(1).sub(D.mul(D)), 0)), 1e-4), Y = Le(G.y, G.x).mul(4 / Math.PI), S = (J) => v(A(1).sub(at(Ze(Y.sub(J).add(12), 8).sub(4))), 0), st = K, pt = ft, gt = Z(st.mul(st), Ft(S(0), S(1), S(2), S(3))).add(Z(pt.mul(pt), Ft(S(4), S(5), S(6), S(7)))).mul(Rt).mul(a.depth).mul(tt(G)).div(R), Tt = D.div(R);
      return Be(a.shadowSoftness.mul(-0.25), a.shadowSoftness.mul(0.75), Tt.sub(gt));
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
    selfShadow: g = !0,
    shadowStrength: o = 0.7,
    depth: l,
    repeat: n,
    uv: T,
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
    const y = fa(e || t, { bakeOptions: s, depth: l, repeat: n, uv: T, steps: B, relax: d, shadowSoftness: a, clip: w, method: h, shape: p, _ground: E });
    this.pom = y, this.ready = y.ready.then(() => this), this._shadowStrength = W(g ? o : 0);
    const x = i ? y.sample(i) : Ft(1);
    this.colorNode = Ft(x.rgb.mul(j(this.color.r, this.color.g, this.color.b)), x.a), this.normalNode = u ? y.toView(y.tangentToWorld(y.sample(u).xyz.mul(2).sub(1))) : y.normal, f && (this.roughnessNode = y.sample(f).g.mul(this.roughness)), m && (this.metalnessNode = y.sample(m).b.mul(this.metalness)), c && (this.aoNode = y.sample(c).r);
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
const ct = 32, Pe = 16384, Ie = new V.Frustum(), pa = new V.Matrix4(), fe = new V.Box3(), xa = new V.Vector3(), ga = new V.Vector2();
class Ma extends V.Group {
  constructor({ size: t = 100, tile: e = 1, meshRadius: s = 16, blendBand: i = 0.5, quadPixels: u = 4, shape: f, clip: m, uv: c, repeat: g, ...o } = {}) {
    super(), this.size = t, this.quadPixels = u;
    const l = this._u = { tile: W(e), radius: W(s), band: W(i), r0: W(2), cam: W(new V.Vector3()), half: W(t / 2) };
    this.far = new V.Mesh(
      new V.PlaneGeometry(t, t).rotateX(-Math.PI / 2),
      new De({ ...o, repeat: t / e, _ground: { mode: "far", ...l } })
    );
    const n = ct + 1, T = new Float32Array(n * n * 3), B = new Float32Array(n * n * 3), d = new Uint32Array(ct * ct * 6);
    for (let I = 0; I < n; I++) for (let U = 0; U < n; U++)
      T[(I * n + U) * 3] = U, T[(I * n + U) * 3 + 2] = I, B[(I * n + U) * 3 + 1] = 1;
    for (let I = 0, U = 0; I < ct; I++) for (let K = 0; K < ct; K++) {
      const ft = I * n + K, ut = ft + 1, b = ft + n, _ = b + 1;
      d[U++] = ft, d[U++] = b, d[U++] = ut, d[U++] = ut, d[U++] = b, d[U++] = _;
    }
    const a = new V.InstancedBufferGeometry();
    a.setAttribute("position", new V.BufferAttribute(T, 3)), a.setAttribute("normal", new V.BufferAttribute(B, 3)), a.setIndex(new V.BufferAttribute(d, 1)), this._blocks = new V.InstancedBufferAttribute(new Float32Array(Pe * 4), 4), this._blocks.setUsage(V.DynamicDrawUsage), a.setAttribute("pomBlock", this._blocks), a.instanceCount = 0;
    const w = $e("pomBlock", "vec4"), h = w.z.div(ct), p = Je.xz, E = w.xy.add(p.mul(h)), F = l.r0.mul(Ce(w.w)), y = tt(j(E.sub(l.cam.xz), l.cam.y)), x = xe(y.sub(F.mul(0.75)).div(F.mul(0.25)), 0, 1), M = E.sub(Lt(p.mul(0.5)).mul(2).mul(h).mul(x)), P = C(M.x.add(l.half), l.half.sub(M.y)).div(l.tile), L = new De({ ...o, uv: Qe(P), repeat: 1, _ground: { mode: "near", ...l } }), $ = L.pom, mt = (I) => $._coneT.sample(P).level(k(I, $._lodMax)).x, lt = Ue(mt(w.w), mt(w.w.add(1)), x);
    L.positionNode = j(M.x, lt.sub(1).mul($.uniforms.depth), M.y), L.side = V.DoubleSide, this.near = new V.Mesh(a, L), this.near.frustumCulled = !1, this.near.onBeforeRender = (I, U, K) => this.update(K, I), this.add(this.far, this.near), this.ready = Promise.all([this.far.material.ready, L.ready]).then(() => this);
  }
  /** Choose the mesh blocks for this camera. Called automatically before each render of the ground. */
  update(t, e) {
    const s = this._u, i = this.near.material.bake, u = this.size / 2, f = this._blocks.array;
    this.updateWorldMatrix(!0, !1), Ie.setFromProjectionMatrix(pa.multiplyMatrices(t.projectionMatrix, t.matrixWorldInverse).multiply(this.matrixWorld), t.coordinateSystem, t.reversedDepth);
    const m = this.worldToLocal(xa.setFromMatrixPosition(t.matrixWorld));
    s.cam.value.copy(m);
    const c = s.tile.value / (i ? i.size : 64), g = c * ct, o = e.getDrawingBufferSize(ga).y / 2 / Math.tan(V.MathUtils.degToRad(t.fov || 50) / 2), l = s.r0.value = Math.max(c * o / Math.max(this.quadPixels, 0.1), 6 * g);
    let n = 0;
    for (; g * 2 ** n < this.size - 1e-6; ) n++;
    const T = s.radius.value + 1e-3, B = this.near.material.depth, d = Math.abs(m.y);
    let a = 0;
    const w = (h, p, E) => {
      const F = g * 2 ** E;
      if (h >= u - 1e-6 || p >= u - 1e-6 || (fe.min.set(h, -B, p), fe.max.set(h + F, 0, p + F), !Ie.intersectsBox(fe))) return;
      const y = Math.max(h - m.x, 0, m.x - (h + F)), x = Math.max(p - m.z, 0, m.z - (p + F)), M = Math.hypot(y, x);
      if (M > T) return;
      if (E === 0 || Math.hypot(M, d) > l * 2 ** (E - 1)) {
        a < Pe && (f[a * 4] = h, f[a * 4 + 1] = p, f[a * 4 + 2] = F, f[a * 4 + 3] = E, a++);
        return;
      }
      const P = F / 2;
      w(h, p, E - 1), w(h + P, p, E - 1), w(h, p + P, E - 1), w(h + P, p + P, E - 1);
    };
    w(-u, -u, n), this.blockCount = a, this.near.geometry.instanceCount = a, this._blocks.needsUpdate = !0;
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
  ra as bakeHeightData,
  la as bakeHeightMap,
  na as deserializeBake,
  wa as loadBake,
  fa as parallaxOcclusion,
  ba as serializeBake
};

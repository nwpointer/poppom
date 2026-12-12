// PomGround: a large flat ground that is real displaced geometry near the camera and parallax occlusion beyond.
import * as THREE from 'three/webgpu';
import { attribute, positionLocal, uniform, vec2, vec3, float, length, clamp, fract, exp2, mix, min, varying } from 'three/tsl';
import { PomMaterial } from './material.js';

const BLOCK = 32, MAX_BLOCKS = 16384;      // quads per side of a mesh block; most blocks drawn at once
const _frustum = new THREE.Frustum(), _m = new THREE.Matrix4(), _box = new THREE.Box3(), _cam = new THREE.Vector3(), _size = new THREE.Vector2();

/**
 * Near the camera a displaced mesh is cheaper than tracing every pixel and has true depth and outline; far away the
 * mesh would need more triangles than pixels and parallax occlusion wins. PomGround draws the mesh within
 * `meshRadius` and a PomMaterial plane beyond, with a dithered hand-over. The mesh is a quadtree of 32 x 32 blocks
 * whose quads stay about `quadPixels` wide on screen; each block morphs into the next coarser level before it
 * switches, so there are no cracks or pops. It re-selects its blocks for every camera that renders it.
 *
 *   scene.add(new PomGround({ heightMap, map, size: 500, tile: 1, depth: 0.05 }));
 *
 * The ground is the local XZ plane (top surface at y = 0), `size` on a side, centred on the object. Move it and turn
 * it about Y freely; do not scale or tilt it. Perspective cameras only.
 *
 * @param {number} [params.size=100]        side length, world units
 * @param {number} [params.tile=1]          world size of one texture repeat
 * @param {number} [params.meshRadius=16]   horizontal distance from the camera out to which the mesh is drawn
 * @param {number} [params.blendBand=0.5]   width of the dithered hand-over
 * @param {number} [params.quadPixels=4]    target size of a mesh quad on screen: smaller = finer and slower
 * plus PomMaterial's parameters (heightMap or bake, map, depth, selfShadow, roughness, ...). `shape`, `clip`, `uv`
 * and `repeat` do not apply.
 */
export class PomGround extends THREE.Group {
  constructor({ size = 100, tile = 1, meshRadius = 16, blendBand = 0.5, quadPixels = 4, shape, clip, uv, repeat, ...material } = {}) {
    super();
    this.size = size; this.quadPixels = quadPixels;
    const u = this._u = { tile: uniform(tile), radius: uniform(meshRadius), band: uniform(blendBand), r0: uniform(2), cam: uniform(new THREE.Vector3()), half: uniform(size / 2) };

    // far: one quad, parallax occlusion, pixels inside the radius left to the mesh
    this.far = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2),
      new PomMaterial({ ...material, repeat: size / tile, _ground: { mode: 'far', ...u } }));

    // near: instanced blocks, vertices on integer grid coordinates; per instance (x0, z0, block size, level)
    const n = BLOCK + 1, pos = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3), idx = new Uint32Array(BLOCK * BLOCK * 6);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { pos[(j * n + i) * 3] = i; pos[(j * n + i) * 3 + 2] = j; nor[(j * n + i) * 3 + 1] = 1; }
    for (let j = 0, o = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this._blocks = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BLOCKS * 4), 4);
    this._blocks.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('pomBlock', this._blocks);
    geo.instanceCount = 0;

    // Odd vertices slide onto their even neighbours as a block nears the end of its level's range, and heights blend
    // to the next coarser height level, so neighbouring levels meet exactly.
    const block = attribute('pomBlock', 'vec4'), step = block.z.div(BLOCK), g = positionLocal.xz;
    const flat = block.xy.add(g.mul(step)), range = u.r0.mul(exp2(block.w));
    const dist = length(vec3(flat.sub(u.cam.xz), u.cam.y));
    const morph = clamp(dist.sub(range.mul(0.75)).div(range.mul(0.25)), 0, 1);
    const xz = flat.sub(fract(g.mul(0.5)).mul(2).mul(step).mul(morph));
    const uvV = vec2(xz.x.add(u.half), u.half.sub(xz.y)).div(u.tile);          // the far plane's texture coordinates
    const nearMat = new PomMaterial({ ...material, uv: varying(uvV), repeat: 1, _ground: { mode: 'near', ...u } });
    const pom = nearMat.pom, hAt = (l) => pom._coneT.sample(uvV).level(min(l, pom._lodMax)).x;
    const h = mix(hAt(block.w), hAt(block.w.add(1)), morph);
    nearMat.positionNode = vec3(xz.x, h.sub(1).mul(pom.uniforms.depth), xz.y);
    nearMat.side = THREE.DoubleSide;
    this.near = new THREE.Mesh(geo, nearMat);
    this.near.frustumCulled = false;
    this.near.onBeforeRender = (renderer, scene, camera) => this.update(camera, renderer);
    this.add(this.far, this.near);
    this.ready = Promise.all([this.far.material.ready, nearMat.ready]).then(() => this);
  }

  /** Choose the mesh blocks for this camera. Called automatically before each render of the ground. */
  update(camera, renderer) {
    const u = this._u, bake = this.near.material.bake, half = this.size / 2, arr = this._blocks.array;
    this.updateWorldMatrix(true, false);
    _frustum.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.matrixWorld), camera.coordinateSystem, camera.reversedDepth);
    const c = this.worldToLocal(_cam.setFromMatrixPosition(camera.matrixWorld));
    u.cam.value.copy(c);
    const q0 = u.tile.value / (bake ? bake.size : 64), S0 = q0 * BLOCK;         // level 0: one quad per height texel
    const focal = renderer.getDrawingBufferSize(_size).y / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov || 50) / 2);
    // distance at which a level 0 quad is quadPixels wide; each level's range must be several blocks deep to morph
    const r0 = u.r0.value = Math.max(q0 * focal / Math.max(this.quadPixels, 0.1), 6 * S0);
    let K = 0; while (S0 * 2 ** K < this.size - 1e-6) K++;
    const reach = u.radius.value + 1e-3, depth = this.near.material.depth, camY = Math.abs(c.y);
    let count = 0;
    const visit = (x, z, k) => {
      const S = S0 * 2 ** k;
      if (x >= half - 1e-6 || z >= half - 1e-6) return;
      _box.min.set(x, -depth, z); _box.max.set(x + S, 0, z + S);
      if (!_frustum.intersectsBox(_box)) return;
      const dx = Math.max(x - c.x, 0, c.x - (x + S)), dz = Math.max(z - c.z, 0, c.z - (z + S)), d = Math.hypot(dx, dz);
      if (d > reach) return;                                                    // beyond the radius: the far plane's pixels
      if (k === 0 || Math.hypot(d, camY) > r0 * 2 ** (k - 1)) {
        if (count < MAX_BLOCKS) { arr[count * 4] = x; arr[count * 4 + 1] = z; arr[count * 4 + 2] = S; arr[count * 4 + 3] = k; count++; }
        return;
      }
      const hS = S / 2;
      visit(x, z, k - 1); visit(x + hS, z, k - 1); visit(x, z + hS, k - 1); visit(x + hS, z + hS, k - 1);
    };
    visit(-half, -half, K);
    this.blockCount = count;
    this.near.geometry.instanceCount = count;
    this._blocks.needsUpdate = true;
  }

  get meshRadius() { return this._u.radius.value; }
  set meshRadius(v) { this._u.radius.value = v; }
  get blendBand() { return this._u.band.value; }
  set blendBand(v) { this._u.band.value = v; }
  get depth() { return this.far.material.depth; }
  set depth(v) { this.far.material.depth = this.near.material.depth = v; }
  get shadowStrength() { return this.far.material.shadowStrength; }
  set shadowStrength(v) { this.far.material.shadowStrength = this.near.material.shadowStrength = v; }
  /** triangles in the mesh part this frame */
  get triangles() { return (this.blockCount || 0) * BLOCK * BLOCK * 2; }
  dispose() { this.far.geometry.dispose(); this.near.geometry.dispose(); this.far.material.dispose(); this.near.material.dispose(); }
}

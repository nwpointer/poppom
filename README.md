# poppom

Optimized Parallax occlusion mapping for three.js (`WebGPURenderer` / TSL). Flat geometry that looks displaced but requires a fraction of the triangles. Primary method is cone-stepped relief with correct occlusion, plus self-shadowing, as a drop-in standard material.


| ![Lab: cone-traced cube](docs/lab.png) | ![Lab: cone-traced sphere](docs/lab-sphere.png) | ![Lab: cobbles on hilly terrain](docs/lab-terrain.png) |
| -------------------------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| Cube                                   | Sphere                                          | Terrain                                                |


Click an image to open that view in the [live lab](https://nwpointer.github.io/poppom/). The [lab](lab/README.md) is where the method was developed and measured: 15 methods side by side against a dense
displaced mesh, on several shapes, with a GPU benchmark.

- Fast and accurate: in a stress test this method adds 0.6 to 0.8 ms of GPU time over a plain normal-mapped surface for a full 2880 × 1864 frame (Apple GPU; 1.1 to 1.3 ms for the whole frame), with 98.5% of pixels within half a pixel of a reference tracer on the test texture.
- Works on any mesh with uvs. No tangents needed; `depth` is in world units.
- Supports accurate silhouettes (popularized by crimson desert)

```bash
npm install poppom three
```



## three.js

```js
import * as THREE from 'three/webgpu';
import { PomMaterial } from 'poppom';

const material = new PomMaterial({
  heightMap: '/stones_height.png',  // white = high; url, image, texture or { data, size }
  map: new THREE.TextureLoader().load('/stones_color.jpg'),   // set wrapS / wrapT to RepeatWrapping if repeat > 1
  depth: 0.05,                      // world units
  repeat: 4,                        // texture repeats per unit of uv
});
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(4, 4), material));
```

The height map is baked in the background, once however many materials use it. The surface is flat until that is
done; `await material.ready` if you would rather wait. Runnable: [examples/three](examples/three/main.js).

## React Three Fiber

```jsx
import * as THREE from 'three/webgpu';
import { Canvas, extend } from '@react-three/fiber';
import { PomMaterial } from 'poppom';

extend(THREE);
extend({ PomMaterial });

function Floor({ map }) {
  // constructor args build the shader: keep them stable
  const args = useMemo(() => [{ heightMap: '/stones_height.png', map }], [map]);
  return (
    <mesh rotation-x={-Math.PI / 2}>
      <planeGeometry args={[4, 4]} />
      <pomMaterial args={args} depth={0.05} repeat={4} />
    </mesh>
  );
}

<Canvas gl={async (props) => { const r = new THREE.WebGPURenderer(props); await r.init(); return r; }}>
  <Floor map={map} />
</Canvas>
```

Runnable: [examples/r3f](examples/r3f/main.jsx).

## TSL

The same tracer as TSL nodes, for your own node material:

```js
const pom = parallaxOcclusion('/stones_height.png', { depth: 0.05, repeat: 4 });   // or a PomBake
material.colorNode = pom.sample(colorTexture).mul(pom.shadowFor(lightDirectionNode));
material.normalNode = pom.normal;
// also: pom.uv, pom.height, pom.normalWorld, pom.tangentToWorld(n), pom.uniforms
```



## Shapes: relief that continues around edges

On a plain mesh the relief stops at every edge. With `shape`, a box or cylinder is traced as one rounded shell: the
relief runs on around the edges, follows the rounded surface exactly, and the object gets a true bumpy outline.

```js
new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
  new PomMaterial({ heightMap, map, shape: { type: 'box', size: 1, edgeRadius: 0.1 } }));

new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 48),
  new PomMaterial({ heightMap, map, shape: { type: 'cylinder', radius: 0.5, height: 1, edgeRadius: 0.1 } }));
```

- The mesh is the ordinary sharp box / cylinder of the same size, centred on its origin; its uvs are not used.
`size` can be a `Vector3`. Size the shape through these numbers rather than `mesh.scale`.
- `tile` is the world size of one texture repeat (default: a box face, or half the way round the cylinder).
- The texture meets itself at the middle of each edge. Stones run on across it only if the texture matches there
(for a cube, a tile that is symmetric about its corners); otherwise there is a step.
- About twice the tracing cost of a flat surface. Uses the cone method.



## Large ground: mesh near, parallax far

Near the camera a displaced mesh is still slightly cheaper than tracing every pixel. Far away the mesh would need more triangles than there are pixels, and parallax wins. `PomGround` does both: real geometry
within `meshRadius` of the camera, a `PomMaterial` plane beyond, with a dithered hand-over.

```js
import { PomGround } from 'poppom';

scene.add(new PomGround({ heightMap, map, size: 500, tile: 1, depth: 0.05, meshRadius: 16 }));
```

- Takes `PomMaterial`'s parameters plus `size`, `tile` (world size of one texture repeat), `meshRadius`,
`quadPixels` (target size of a mesh quad on screen, default 4) and `blendBand`.
- The mesh is a quadtree of blocks that keeps quads about `quadPixels` wide and morphs between levels, so there are
no cracks or pops. It re-selects itself before every render; nothing to call.
- In the lab, on a 2 km plane, this was 34–40% cheaper than parallax alone with a radius of 16–32 m. Use about 16 m
for a camera near the ground and 32–64 m at eye height.
- The ground is the object's local XZ plane with its top at y = 0. Move it and turn it about Y; do not scale or tilt
it. Perspective cameras only.



## Pre-baking (optional)

Pom pom does offline processing of height maps to improve runtime performance. To skip the bake at run time, or to run it where you choose, make the bake yourself and pass `bake` instead of
`heightMap`:

```js
import { bakeHeightMap, serializeBake, loadBake, PomMaterial } from 'poppom';

const buffer = serializeBake(await bakeHeightMap('/stones_height.png'));   // once: save this as stones.pombake
const material = new PomMaterial({ bake: await loadBake('/stones.pombake'), map });
```



## API



### `PomMaterial`

A `MeshStandardNodeMaterial`: every standard parameter works (`roughness`, `metalness`, `color`, …).


| Parameter                                                   | Default              |                                                                                                                                                                                                                |
| ----------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `heightMap`                                                 | required             | Url, image, canvas, `Texture` or `{ data, size }`. Baked automatically; `bakeOptions: { size, channel, invert }` to adjust.                                                                                    |
| `bake`                                                      |                      | A `PomBake`, instead of `heightMap`.                                                                                                                                                                           |
| `map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap` |                      | Read at the displaced position. Without `normalMap`, normals come from the height map.                                                                                                                         |
| `depth`                                                     | 0.05                 | Displacement depth in world units. The surface is pushed in, never out.                                                                                                                                        |
| `repeat`                                                    | 1                    | Number or `Vector2`.                                                                                                                                                                                           |
| `selfShadow`, `shadowStrength`, `shadowSoftness`            | true, 0.7, 0.25      | The relief shadows itself from the scene's directional, point and spot lights.                                                                                                                                 |
| `method`                                                    | `'cone'`             | `'maxMip'` is more accurate but slower: it finds thin or tall features that cone stepping can step over, at about 3× the tracing cost (in the lab, 99.4% vs about 80% on a texture of thin pillars and walls). |
| `shape`                                                     |                      | Continuous relief on a rounded box or cylinder: see Shapes.                                                                                                                                                    |
| `steps`                                                     | 24 (64 for `maxMip`) | Most steps per pixel. With `cone`, 64 raises accuracy to 99.2% for about 15% more time.                                                                                                                        |
| `relax`                                                     | 2                    | Cone width multiplier. Lower it if thin features get skipped.                                                                                                                                                  |
| `clip`                                                      | false                | Discard hits outside uv 0..1: a true outline at the borders of a single patch.                                                                                                                                 |
| `uv`                                                        | mesh uv              | A TSL node with other texture coordinates.                                                                                                                                                                     |


`depth`, `repeat`, `steps`, `shadowStrength`, `edgeRadius` and `bake` are live properties. The maps, `method`, `shape`
and `clip` are fixed at construction.

### Baking api


|                                                                |                                                                                                                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `bakeHeightMap(source, { size, channel, invert, onProgress })` | url, image, canvas, `ImageData` or `{ data, size }` → `Promise<PomBake>`. `size` is a power of two (default: the image's, up to 2048). |
| `serializeBake(bake)` → `ArrayBuffer`                          | Save it (about 15 bytes per texel, 4 MB at 512²; serve it gzipped).                                                                    |
| `loadBake(urlOrBuffer)` → `Promise<PomBake>`                   | Load a saved bake: no baking at run time.                                                                                              |
| `bakeHeightData(float32, size)` / `deserializeBake(buffer)`    | The same without three.js objects, for workers and Node build scripts.                                                                 |
| `bake.dispose()`                                               | Free its textures. One bake can serve many materials.                                                                                  |


The height map must tile if `repeat` makes it repeat.

## Limits

- WebGPU renderer only (TSL node materials).
- Outside `shape`, the mesh outline stays the mesh's own (use `clip` for patch borders).
- Depth is not written per pixel, so objects intersecting the relief cut it along the flat surface.
- Thin, tall features (pillars, walls) can be skipped by cone stepping: use `method: 'maxMip'`, or lower `relax`.
- Self-shadow is per light and reaches a quarter of a tile; shadow maps still apply on top. Area and environment
light are not shadowed by the relief.
- Fine for gently curved meshes. Strong curvature within the displacement depth shows as sliding near the outline.



## Repository


|             |                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`      | The library. `npm run build` → `dist/poppom.js`.                                                                                                              |
| `examples/` | three.js and React Three Fiber. `npm run dev`, then open `/examples/three/` or `/examples/r3f/`.                                                              |
| `lab/`      | The experiments app the library came out of: 15 methods side by side, shapes, measurements. See [lab/README.md](lab/README.md). `npm run dev`, then open `/`. |
| `scripts/`  | `npm run bench` (headless GPU benchmark), `npm run bake` (pre-bake the lab's textures).                                                                       |



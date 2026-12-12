# poppom

Parallax occlusion mapping for three.js (`WebGPURenderer` / TSL). Flat geometry that looks displaced: cone-stepped
relief with correct occlusion, plus self-shadowing, as a drop-in standard material.

- Fast and accurate: in the lab this method takes about 1.2 ms of GPU time for a full 2880 × 1864 frame (Apple
  GPU), with 98.5% of pixels within half a pixel of a reference tracer on the test texture.
- Works on any mesh with uvs. No tangents needed; `depth` is in world units.
- Bake a height map once (about 1 s at 512²), save it, load it instantly.

```bash
npm install poppom three
```

## three.js

```js
import * as THREE from 'three/webgpu';
import { bakeHeightMap, PomMaterial } from 'poppom';

const bake = await bakeHeightMap('/stones_height.png');        // white = high

const material = new PomMaterial({
  bake,
  map: new THREE.TextureLoader().load('/stones_color.jpg'),   // set wrapS / wrapT to RepeatWrapping if repeat > 1
  depth: 0.05,                      // world units
  repeat: 4,                        // texture repeats per unit of uv
  lightDirection: sun.position,     // for the relief's self-shadow
});
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(4, 4), material));
```

Runnable: [examples/three](examples/three/main.js).

## React Three Fiber

```jsx
import * as THREE from 'three/webgpu';
import { Canvas, extend } from '@react-three/fiber';
import { bakeHeightMap, PomMaterial } from 'poppom';

extend(THREE);
extend({ PomMaterial });

const bakePromise = bakeHeightMap('/stones_height.png');

function Floor({ map }) {
  const bake = use(bakePromise);
  const args = useMemo(() => [{ bake, map }], [bake, map]);    // constructor args build the shader: keep them stable
  return (
    <mesh rotation-x={-Math.PI / 2}>
      <planeGeometry args={[4, 4]} />
      <pomMaterial args={args} depth={0.05} repeat={4} lightDirection={[2, 3, 1.5]} />
    </mesh>
  );
}

<Canvas gl={async (props) => { const r = new THREE.WebGPURenderer(props); await r.init(); return r; }}>
  <Suspense fallback={null}><Floor map={map} /></Suspense>
</Canvas>
```

Runnable: [examples/r3f](examples/r3f/main.jsx).

## API

### Baking

| | |
| --- | --- |
| `bakeHeightMap(source, { size, channel, invert, onProgress })` | url, image, canvas, `ImageData` or `{ data, size }` → `Promise<PomBake>`. `size` is a power of two (default: the image's, up to 2048). |
| `serializeBake(bake)` → `ArrayBuffer` | Save it (about 15 bytes per texel, 4 MB at 512²; serve it gzipped). |
| `loadBake(urlOrBuffer)` → `Promise<PomBake>` | Load a saved bake: no baking at run time. |
| `bakeHeightData(float32, size)` / `deserializeBake(buffer)` | The same without three.js objects, for workers and Node build scripts. |
| `bake.dispose()` | Free its textures. One bake can serve many materials. |

The height map must tile if `repeat` makes it repeat.

### `PomMaterial`

A `MeshStandardNodeMaterial`: every standard parameter works (`roughness`, `metalness`, `color`, …).

| Parameter | Default | |
| --- | --- | --- |
| `bake` | required | `PomBake` |
| `map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap` | | Read at the displaced position. Without `normalMap`, normals come from the height map. |
| `depth` | 0.05 | Displacement depth in world units. The surface is pushed in, never out. |
| `repeat` | 1 | Number or `Vector2`. |
| `lightDirection` | (0.45, 0.7, 0.3) | World direction towards the light, for self-shadow. |
| `selfShadow`, `shadowStrength`, `shadowSoftness` | true, 0.7, 0.25 | |
| `steps` | 24 | Most cone steps per pixel. 64 raises accuracy to 99.2% for about 15% more time. |
| `relax` | 2 | Cone width multiplier. Lower it if thin features get skipped. |
| `clip` | false | Discard hits outside uv 0..1: a true outline at the borders of a single patch. |
| `uv` | mesh uv | A TSL node with other texture coordinates. |

`depth`, `repeat`, `lightDirection` and `shadowStrength` are live properties. The maps and `clip` are fixed at
construction.

### `parallaxOcclusion(bake, options)`

The same tracer as TSL nodes, for your own node material:

```js
const pom = parallaxOcclusion(bake, { depth: 0.05, repeat: 4 });
material.colorNode = pom.sample(colorTexture).mul(pom.shadow);
material.normalNode = pom.normal;
// also: pom.uv, pom.height, pom.normalWorld, pom.tangentToWorld(n), pom.uniforms
```

## Limits

- WebGPU renderer only (TSL node materials).
- The mesh outline stays the mesh's own: relief does not change the silhouette (use `clip` for patch borders).
- Depth is not written per pixel, so objects intersecting the relief cut it along the flat surface.
- Thin, tall features (pillars, walls) can be skipped by cone stepping; lower `relax` or raise `steps`.
- Self-shadow covers the relief's own shadows from one direction; shadow maps still apply on top.
- Fine for gently curved meshes. Strong curvature within the displacement depth shows as sliding near the outline.

## Repository

| | |
| --- | --- |
| `src/` | The library. `npm run build` → `dist/poppom.js`. |
| `examples/` | three.js and React Three Fiber. `npm run dev`, then open `/examples/three/` or `/examples/r3f/`. |
| `lab/` | The experiments app the library came out of: 15 methods side by side, shapes, measurements. See [lab/README.md](lab/README.md). `npm run dev`, then open `/`. |
| `scripts/` | `npm run bench` (headless GPU benchmark), `npm run bake` (pre-bake the lab's textures). |

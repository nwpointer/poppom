# poppom lab

The experiments behind the library: every method side by side against a dense displaced mesh, with a headless
benchmark. The library ships method 4b only; everything else here is for comparison.

```bash
npm install
npm run dev        # open http://localhost:5183/ (hosted: https://nwpointer.github.io/poppom/)
npm run bench      # headless Chrome on the real GPU: ms per frame and accuracy per method
npm run bake       # re-save public/baked/*.pombake after changing a generator or a bake
```

## Methods

| id | | |
| --- | --- | --- |
| 0, 1 | normal map, single-tap parallax | baselines |
| 2, 3 | linear POM, + binary refine | |
| 4 | cone stepping | conservative cone map, `relax` scales it |
| **4b** | cone stepping, optimised | height LOD, 2-byte height + cone texture, noise-tolerant cones. **The library's tracer.** |
| 4c | 4b with distance falloff | fewer steps and less depth far away |
| 5, 5b | max-mip hierarchy, optimised | exact bilinear-patch hit; best on thin features |
| 6 | reference | max-mip with a huge step cap; accuracy is measured against it |
| 7–10 | directional intersection cache | nearest, bilinear, bracket refine, start-depth only |
| M1 | LOD mesh | quadtree of 32 × 32 blocks that morph into the next level (no cracks) |
| H1, H2 | hybrid | M1 near the camera, 4b / 4c beyond, dithered switch |
| GT | dense displaced mesh | ground truth for the eye |

Debug views: iterations, depth, error vs reference (pixels), cache fallback, falloff / mesh LOD.

## Conventions

Height h in 0..1, bilinear, periodic. The mesh surface is the top of the volume: depth = 1 − h, scaled by
"displacement depth (m)". Ray: `uv(t) = uv0 + slope · t`; first hit = smallest t with `t ≥ 1 − h(uv(t))`.

Your own textures: drop `height|displacement`, `albedo|color`, `normal` files (png/jpg/webp) in `public/textures/`,
or use the load buttons. Without a normal map one is made from the height.

## Shapes and optional features

Shapes: plane, terrain (Perlin hills), cube, cylinder, cube-sphere, orb (a hemisphere that always faces the camera).
Shapes are not part of the accuracy tests; time them with `--scene orbit --shape <shape> [--wrap]`.

- **Silhouettes**: pixels whose ray leaves the surface are discarded (edge clipping; curved rays on round shapes).
- **Self-shadow**: horizon map, 8 azimuths per texel, 2 samples at shading time. About 0.13 ms per frame. Limits:
  45° azimuth steps, shadows no longer than a quarter tile.
- **Continuous over edges** (cube, cylinder, sphere): the relief wraps around edges instead of stopping at each face.
  - Cube and cylinder are traced as one shell around the *rounded* shape ("edge rounding", default 0.1 m): depth is
    measured along the rounded surface's normal, so stones bend over an edge. Up to 64 steps, striding by clearance
    through the air between the sharp mesh and the shell; rays that find nothing are discarded.
  - Sphere: rays follow the true spherical shell. Face boundaries are blended by height unless the texture already
    matches there.
  - Cost with 4b at 2880 × 1864: cube 1.05 ms (0.53 without), cylinder 0.49 (0.27), sphere 1.5 (0.55).
- **Follow surface exactly** (terrain, cube, cylinder; slower): replaces the per-pixel flat-surface trace with a cone
  march against the true surface. Removes layering on rounded edges and stones sliding on hill crests. Cube 1.2 →
  2.3 ms, cylinder 0.5 → 1.3 ms. On terrain it runs only where the depth still covers 8 px.

Textures made to fit a shape (selecting the shape picks it):

| | fits | how |
| --- | --- | --- |
| `cobble4` | sphere (default), cube | one tile, 4-fold symmetric about its corners, so every pair of faces agrees along its edge |
| `cobble6` | cube (default) | six different faces in one 3 × 3 atlas with margins; stones laid out on the cube in 3D, so edges match exactly. 4 × resolution (2048²) |
| `cobbleCyl` | cylinder (default) | side band + two cap discs, a row of stones centred on each rim. Rim mismatch 0.0025 of the depth on average |

Built-in textures load from `public/baked/` (generated height, albedo, cone maps and horizon map), so nothing is
baked at start-up. A file is used only if its version and settings match; otherwise the app bakes live, in bands of
rows on up to 8 workers.

Also: "copy link to this view + settings" (a `?view=` link restoring everything), wireframe, WASD movement, blind
test (shuffles the split view's sides).

## Benchmark flags

```
--width 2880 --height 1864 --frames 30 --threshold 0.5 --json --headed --timing --shots <dir>
--modes a,b            method ids; switches as cone-opt@tol+secant (see OPT in lab/pom.js)
--textures cobble,hard cobblestone, and a hard case (thin pillars, walls, terraces)
--scene horizon|orbit  horizon (default): plane to the horizon, cameras at 1.6 m ("eye") and 0.4 m ("low")
--shape <shape> --wrap --shadow --tiles N --gt-segs N
--set name=value,...   uniforms and options, e.g. farEnd=5,cdPx=4,hybR=32,terrTrace=1 (see U in lab/pom.js)
--cone-steps N --lod-bias N --cone-eps X --aniso N
--bands 2,4,8,16,32    cost per ring of distance, POM vs LOD mesh (--quads 1,2,4,8, --pom <mode>)
--wall                 wall-clock bursts instead of GPU timestamps; --ballast <ms> adds a fixed heavy pass
```

"GPU ms" is the render pass's own time from timestamp queries (best of five bursts). It agrees with wall-clock on
heavy loads and is erratic on very light passes. Compare variants within one run: runs differ.

## Findings

GPU pass time at 2880 × 1864 on an Apple GPU (Metal), cobble texture unless noted, written as eye camera (1.6 m) /
low camera (0.4 m). Displacement 5 cm, 512² height map, 1 m tiles.

### What to use when

| Situation                        | Use                                                             | Cost                                                                |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------- |
| Default, ordinary surfaces       | 4b cone (optimised)                                             | 1.29 / 1.08 ms, 98.5% accurate                                      |
| Tight budget, far detail can go  | 4c, "low cost" preset (falloff 1–8 m, displacement fading to 0) | about 17–19% below 4b (wall-clock)                                  |
| Thin or tall features            | 5b max-mip (optimised)                                          | 3.8 / 3.3 ms; 99.4% on the hard texture where cones reach about 80% |
| Large open ground, smooth relief | H1 hybrid, 4 px quads, mesh radius 16–32 m                      | 0.87 / 0.74 ms on a 2 km plane                                      |
| Small area, smooth relief        | M1 LOD mesh, 3–4 px quads                                       | 0.75–0.64 ms on a 64 m plane                                        |

- Mesh quad size: 4 px is the practical choice. At 2 px the mesh only matches POM; at 1 px it costs 2.5–3× more.
- Hybrid radius: about 16 m for a low camera, 32–64 m at eye height. The app default (3 m) is too small.
- Anisotropic filtering (16× on albedo and normal map) is about 25% of a 4b frame; 4× recovers about 17%. It does
not affect hit accuracy, only far-field texture sharpness.

### Whole-frame cost (ms, eye / low)

| Method               | 64 m plane  | 2 km plane       | Triangles     |
| -------------------- | ----------- | ---------------- | ------------- |
| Normal map only      | 0.50 / 0.47 | 0.64–1.05 / 0.50 | 2             |
| 4b cone              | 1.29 / 1.08 | 1.45 / 1.11–1.39 | 2             |
| M1 mesh, 1 px quads  | 3.23 / 3.51 | 5.81 / 5.94      | 19.2M / 40.9M |
| M1 mesh, 2 px        | 1.15 / 1.44 | 1.93 / 2.13      | 6.3M / 12.0M  |
| M1 mesh, 3 px        | 0.75 / 0.87 | 1.22 / 1.23      | 3.2M / 5.9M   |
| M1 mesh, 4 px        | 0.64 / 0.65 | 1.01 / 0.86      | 2.0M / 3.6M   |
| M1 mesh, 8 px        | 0.59 / 0.47 | 0.82 / 0.56      | 0.6M / 1.1M   |
| GT full-density mesh | 48          | –                | 434M          |

### Mesh near, POM far: the tipping point

Hybrid H1 cost (ms, eye / low) as the mesh radius grows:

| Mesh radius | 64 m, 2 px  | 64 m, 4 px  | 2 km, 3 px  | 2 km, 4 px  |
| ----------- | ----------- | ----------- | ----------- | ----------- |
| 0 (all POM) | 1.29 / 1.09 | 1.29 / 1.09 | 1.46 / 1.12 | 1.45 / 1.12 |
| 8 m         | 1.33 / 1.27 | 1.02 / 0.82 | 1.23 / 0.99 | 1.15 / 0.84 |
| 16 m        | 1.24 / 1.33 | 0.80 / 0.71 | 1.07 / 0.95 | 0.95 / 0.74 |
| 32 m        | 1.23 / 1.54 | 0.71 / 0.76 | 1.00 / 0.99 | 0.87 / 0.77 |
| 64 m        | 1.25 / 1.54 | 0.68 / 0.75 | 1.00 / 1.04 | 0.89 / 0.82 |
| all mesh    | 1.25 / 1.54 | 0.69 / 0.75 | 1.27 / 1.31 | 1.05 / 0.96 |

- Mesh is cheaper near the camera and POM cheaper far away; the crossover is at roughly 1–4 triangles per pixel.
- Triangles per pixel ≈ 0.9 · distance / (quad px² · camera height), so a lower camera or finer quads pull the
crossover in. On a 64 m plane it is often past the edge.
- On the 2 km plane with 4 px quads the hybrid is 34–40% cheaper than POM alone and 18–23% cheaper than mesh alone.

### Cone stepping

- The march is limited by memory traffic, not arithmetic: packing height + cone into 2 bytes per texel gave about
21%, height LOD about 30%, cones that ignore bumps below 4% of the height range a further 8% on noisy content.
- The 24-step limit caps accuracy: 64 steps reaches 99.2% on cobble for about 0.2 ms more.
- POM's cost per pixel rises with distance because of anisotropic filtering of the albedo and normal maps in the
shading step. With it off the cost is flat. Height taps are not anisotropically filtered and the step count stays
at about 12 per pixel at every distance.

### Tried and left off (switches remain in `OPT`)

- Properly relaxed and direction-dependent cones (`relaxed`, `dir`; bake with `?relaxed=1`): slower and less accurate
than conservative cones × 2.
- Exact patch solve for the final hit (`exact`): slower and less accurate than six binary taps.
- Step budget from pixel parallax (`cap`), four refine taps (`taps4`): 3–4% for a visible accuracy cost.
- Height LOD by the long footprint axis (`lod` without `lodMinor`): faster far away, less accurate.
- Temporal reuse (`temporal+reproj+hmin`, CLI only): starts the march just above last frame's reprojected hit. After
fixing its accuracy it is 12–28% faster with a still camera and slower than plain 4b once the camera moves.

### Max-mip tuning (looking for 2–3×; not found)

5b costs about 3 ms above the normal-map baseline against 1 ms for 4b. Measured on both textures:

- **Where the time goes.** With the exact leaf solve removed entirely it still costs 2.4–2.5 ms, so the traversal is
  the cost: about 13 steps at roughly 3× the price of a cone step. Raising the step cap from 16 to 64 adds 3.7 steps
  on average but 1.4 ms: long-running pixels are disproportionately expensive.
- **Kept: `capT`** (now on). At the step cap, report where the ray has got to instead of the bottom. Free, and
  accuracy rises from 99.38% to 99.65% (hard) and 99.61% to 99.82% (cobble).
- **Possible: `farCone0`** (off). Pixels wider than 1.4 texels use the 4b cone march. 20% faster; accuracy
  99.4% on cobble but 92.8% on the hard texture.
- **No good.** Pyramid in an 8-bit mip texture (`pyrTex`, 9% slower), patch in a texture (`patchTex`, slower),
  conservative cone march first (`coneStart`, 17% faster on cobble but the 16-texel cone map is not conservative on
  thin features: 75% on hard), going up two levels at once (`asc2`, more steps), early exit on flat cells with a min
  pyramid (`flat`, rarely fires, 10% slower), stopping at pixel-sized cells (`pix`, 17–28% faster, 79–91%), a lower
  step cap (24: 25% faster, 91–93%), height LOD with bias (fast but 30–89%).

### Caveats

- Mesh and hybrid numbers are cobble only; a 4 px mesh probably loses thin features on the hard texture (untested).
- Mesh accuracy against the reference was not measured; "4 px looks fine on smooth stones" is a by-eye judgement.
- The hybrid seam was checked in a still frame at a 3 m radius only.
- The 4c saving and the cone optimisation percentages come from wall-clock timing (same-run comparisons).
- On the 2 km plane the far mesh samples heights coarser than its quads, so it will shimmer.

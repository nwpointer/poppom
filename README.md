# POMPOM Lab

Vite + Three.js (WebGPU / TSL) harness for the POMPOM brief: every intersection method behind one interface, a dense
displaced mesh as ground truth, and a benchmark that ranks methods by quality-weighted performance.

    npm install
    npm run dev        # open in a WebGPU browser (Chrome/Edge); add ?ts=1 for experimental GPU timestamp readout
    npm run test:cpu   # validates the exact tracer against a brute-force march (no GPU needed)
    npm run bench      # headless Chrome CLI benchmark, see "CLI benchmark" below

## Your textures
Drop files in `public/textures/` named `height|displacement|disp`, `albedo|diffuse|basecolor|color`,
`normal|nor` (png/jpg/webp), or use the "load …" buttons. Height is resampled to the "height res" (power of two);
albedo/normal keep native resolution. If no normal map is given it is generated from the height (OpenGL, +Y up;
use "flip normal Y" for DirectX maps). Without any files a procedural tileable cobblestone is used.

## Conventions
Heightfield h in [0,1], bilinear, periodic. Base plane = TOP of the volume; surface depth = 1 - h; physical depth =
`displacement (m)`. Ray: `uv(t) = uv0 + slope * t`, slope = uv per unit normalised depth. First hit = smallest t with
`t >= 1 - h(uv(t))`. The dense mesh is displaced downward by `(h-1)*scale` on a grid matching texel density
(capped by "GT mesh max segs"), shaded by the same function as the POM modes (same normal map, same lights).

## Modes
0 normal map (baseline) · 1 single-tap parallax · 2 linear POM · 3 linear + binary refine ·
4 cone stepping (conservative cone map, `relax` scales ratios) · 4b cone, optimised (height LOD, 2-byte packed
height + cone texture, noise-tolerant cones) · 4c = 4b with quality and displacement falling off with distance ·
5 max-mip hierarchical with exact bilinear-patch solve · 5b max-mip, optimised (plane jump, parent-boundary ascent,
precomputed patch coefficients) · 6 reference (max-mip, huge iteration cap) · 7/8/9 directional intersection cache
(nearest / bilinear / bilinear + local bracket refine with max-mip fallback) · 10 directional cache as a conservative
start depth for max-mip · M1 displaced mesh whose detail fades with distance (quadtree of 32×32 blocks that morph
into the next coarser grid, CDLOD-style, so no cracks or pops) · H1 / H2 hybrid: that mesh near the camera, 4b / 4c
beyond, switch dithered over a band · GT dense mesh.

Debug views: iterations, depth, error vs reference (in pixels), cache-fallback mask, falloff (4c falloff amount; for
M1 / H1 / H2 the mesh LOD level, with POM pixels in orange).

Shapes: plane, terrain (the plane bent by 3 octaves of Perlin noise; hill height and hill size sliders), cube,
cylinder, cube-sphere, dome, globe, orb. Optional silhouettes (edge clipping for every method, curved-ray
silhouettes for 2, 3, 4, 4b, 4c, 5, 5b, 6, 10). M1 / H1 / H2 are plane only.

Terrain option "trace true surface" (off by default, `&terrtrace`): a per-pixel trace assumes the ground is flat
(or bends with the curvature at the entry point) all along the ray, but a grazing ray runs a metre or more across
hills whose slope changes on that scale, so on steep or tight hills its hit lands in the wrong place and the stones
squash and slide along crests. With the option on, a 1024² texture of the terrain's height and slope maps any
point of the ray to (depth below the ground along its normal, texture uv of the ground point above it), and every
pixel is cone-marched against that from the surface, in place of the selected method's own trace (so all POM
methods look the same on terrain while it is on). With silhouettes on, a ray that climbs back out of the hillside
is discarded; with them off it is shaded where it exits. Timing: `--scene orbit --shape terrain --set
amp=2,wave=4[,terrTrace=1]` (the CLI accuracy column does not apply to terrain). With the option off and
silhouettes on, a silhouette discard is first checked against the terrain 1, 3 and 7 displacement depths past the
predicted exit, which removes the black holes along crests.

"Copy view + settings (link)" at the top of the panel copies a `?view=` link holding every setting, shader
parameter and the camera; opening it restores the same picture. "Show wireframe" draws the triangles of whatever
is on screen: the displaced meshes, or the surface a POM method is drawn on (terrain, sphere, cube ...).
URL: `&amp=`, `&wave=`, `&sil`, `&noshadow`, and `&gonedbg` to paint
silhouette discards magenta.

"Wrap edges / seams" (cube, cylinder, sphere; off by default): displacement continues around the hard edges instead of stopping at
each face. The solid becomes the intersection of every face's displaced volume, so neighbouring faces carve into
each other and the edges get a bumpy outline. POM pixels whose hit a neighbour has carved away march on (linear
steps of a third of the displacement depth + 5 binary taps) and shade with the face they end on; the dense mesh
discards the carved parts. Costs about 0.11 ms at 2880 × 1864 with 4b (cube 0.53 → 0.65 ms, cylinder 0.28 → 0.39 ms).
On the sphere (no hard edges) the same switch makes rays follow the true spherical shell, which gives a bumpy
outline. The six cube-sphere faces cannot agree on the texture along every shared edge, so near a face boundary the
height and shading are a blend of the faces that meet there ("sphere seam blend width", default 15% of a face):
by default height-based, so the taller face wins and stones stay whole (untick "sphere seam: height-based blend"
for a plain cross-fade, which smears them). The procedural kind "cobble4" avoids the blend altogether: it is 4-fold rotationally symmetric about the tile
corners as well as tileable, so every pair of cube or cube-sphere faces agrees along its shared edge and the blend
width drops to 0. (More, smaller faces would not help: any face layout of a sphere needs the texture to match itself
under rotation somewhere.) With wrap on, the sphere is traced against its true shell: facing the camera, the method's own hit is corrected
along the ray onto the real surface (a few taps); towards the outline (surface more than about 70° from facing the
camera) every method uses the same cone-stepped march through the shell, because a per-face trace assumes a flat,
undistorted surface there and the texture slides over the stones. About 1.5 ms with 4b against 0.55 ms unwrapped.
Shapes "dome" (upper hemisphere) and "globe" (whole sphere) use a single chart instead of six faces (azimuthal
equidistant about the top), so they have no face boundaries and any tileable texture is seamless on them. The
texture stretches around the axis by angle / sin(angle): none at the top, 1.57x at the equator (the dome's rim), and
without bound at the globe's bottom pole, which is its one bad spot (a pinch). With wrap on they use the same
true-shell trace as the sphere (dome about 0.87 ms, globe about 1.11 ms with 4b).
Shape "orb" is the dome turned every frame so its top points at the camera: it reads as a full ball and its rim and
back are never seen. To keep the texture from riding along, the dome rolls without twisting and the texture offset
moves by the arc travelled (a ball rolling on the texture without slipping). The texture is exactly still under
the centre of view and creeps towards the outline (about 14% of the camera's movement 40° off centre, all of it at
the edge sideways to the motion). The mapping depends on the path the camera took, not only on where it is.
CLI, timing only: `--scene orbit --shape cube|cylinder|sphere|dome|globe [--wrap]`.

Self-shadow (horizon map; on by default in the app, `--shadow` in the CLI): the bake stores, per texel and for 8
azimuths, the steepest slope up to anything within a quarter of the tile, in two RGBA8 textures. Shading reads both
(2 taps, no ray march), interpolates the horizon at the light's azimuth and darkens the direct light where the
light is below it, with a soft edge ("shadow softness"). Every method and the dense mesh share it. Costs about
0.13 ms at 2880 × 1864 (4b on the horizon scene: 1.24 → 1.37 ms). Limits: 45° azimuth steps, shadows no longer than
a quarter tile, and the surface is treated as locally flat on curved shapes.

App extras: WASD to move (Q/E down/up, Shift = 4×), "blind test" (shuffles the two split-view sides and hides the
labels), "show wireframe" for the mesh modes, a preset dropdown for the 4c falloff. URL presets:
`?a=<mode>&b=<mode>&shape=<shape>&wrap&tiles=N&debug=<view>&wire&aniso=N`.

## CLI benchmark
`npm run bench` measures each method alone in headless Chrome on the real GPU: time per frame and the share of
surface pixels whose hit is within 0.5 px of the reference tracer.

    --width 2880 --height 1864 --frames 30 --threshold 0.5 --json --headed --timing --shots <dir>
    --modes a,b            mode ids; optimised modes take switches, e.g. cone-opt@lod+lodMinor+compact (see OPT in src/pom.js)
    --textures cobble,hard built-in textures: cobblestone, and a hard case (thin pillars, thin walls, terraces, blocks)
    --scene horizon|orbit  horizon (default): tiled plane to the horizon, cameras 1.6 m ("eye") and 0.4 m ("low") above
                           it, pitched 21° down. --tiles 64 (plane size in 1 m tiles; 2048 = 2 km) --gt-segs N
    --set name=value,...   shader uniforms, e.g. farEnd=5,cdPx=4,hybR=32 (see U in src/pom.js)
    --cone-steps N --lod-bias N --cone-eps X --aniso N
    --bands 2,4,8,16,32    cost of POM and of the LOD mesh per ring of distance from the camera (--quads 1,2,4,8, --pom <mode>)
    --wall                 wall-clock bursts instead of GPU timestamps; --ballast <ms> adds a fixed heavy pass per frame
    --motion X --conv N    temporal prototype only: metres of camera travel per frame, frames of history reuse

Timing. The default "GPU ms" column is the GPU's own begin-to-end time of the render pass (timestamp queries, one
frame at a time, best of five bursts). It agrees with wall-clock on heavy loads (434M-triangle mesh: 48.3 vs 49.3 ms)
but still throws the occasional outlier and is erratic for very light passes. Wall-clock bursts (`--wall`) have a
CPU-side floor of roughly 0.15–0.45 ms per frame, and with frames queued back to back a mesh's vertex work overlaps
other pixel work, which flatters meshes by up to 2×. `--ballast` removes the floor for light, pixel-only draws.

## Findings
GPU pass time at 2880 × 1864 on an Apple GPU (Metal), cobble texture unless noted, written as eye camera (1.6 m) /
low camera (0.4 m). Displacement 5 cm, 512² height map, 1 m tiles.

### What to use when
| Situation | Use | Cost |
|---|---|---|
| Default, ordinary surfaces | 4b cone (optimised) | 1.29 / 1.08 ms, 98.5% accurate |
| Tight budget, far detail can go | 4c, "low cost" preset (falloff 1–8 m, displacement fading to 0) | about 17–19% below 4b (wall-clock) |
| Thin or tall features | 5b max-mip (optimised) | 3.8 / 3.3 ms; 99.4% on the hard texture where cones reach about 80% |
| Large open ground, smooth relief | H1 hybrid, 4 px quads, mesh radius 16–32 m | 0.87 / 0.74 ms on a 2 km plane |
| Small area, smooth relief | M1 LOD mesh, 3–4 px quads | 0.75–0.64 ms on a 64 m plane |

- Mesh quad size: 4 px is the practical choice. At 2 px the mesh only matches POM; at 1 px it costs 2.5–3× more.
- Hybrid radius: about 16 m for a low camera, 32–64 m at eye height. The app default (3 m) is too small.
- Anisotropic filtering (16× on albedo and normal map) is about 25% of a 4b frame; 4× recovers about 17%. It does
  not affect hit accuracy, only far-field texture sharpness.

### Whole-frame cost (ms, eye / low)
| Method | 64 m plane | 2 km plane | Triangles |
|---|---|---|---|
| Normal map only | 0.50 / 0.47 | 0.64–1.05 / 0.50 | 2 |
| 4b cone | 1.29 / 1.08 | 1.45 / 1.11–1.39 | 2 |
| M1 mesh, 1 px quads | 3.23 / 3.51 | 5.81 / 5.94 | 19.2M / 40.9M |
| M1 mesh, 2 px | 1.15 / 1.44 | 1.93 / 2.13 | 6.3M / 12.0M |
| M1 mesh, 3 px | 0.75 / 0.87 | 1.22 / 1.23 | 3.2M / 5.9M |
| M1 mesh, 4 px | 0.64 / 0.65 | 1.01 / 0.86 | 2.0M / 3.6M |
| M1 mesh, 8 px | 0.59 / 0.47 | 0.82 / 0.56 | 0.6M / 1.1M |
| GT full-density mesh | 48 | – | 434M |

### Mesh near, POM far: the tipping point
Hybrid H1 cost (ms, eye / low) as the mesh radius grows:

| Mesh radius | 64 m, 2 px | 64 m, 4 px | 2 km, 3 px | 2 km, 4 px |
|---|---|---|---|---|
| 0 (all POM) | 1.29 / 1.09 | 1.29 / 1.09 | 1.46 / 1.12 | 1.45 / 1.12 |
| 8 m | 1.33 / 1.27 | 1.02 / 0.82 | 1.23 / 0.99 | 1.15 / 0.84 |
| 16 m | 1.24 / 1.33 | 0.80 / 0.71 | 1.07 / 0.95 | 0.95 / 0.74 |
| 32 m | 1.23 / 1.54 | 0.71 / 0.76 | 1.00 / 0.99 | 0.87 / 0.77 |
| 64 m | 1.25 / 1.54 | 0.68 / 0.75 | 1.00 / 1.04 | 0.89 / 0.82 |
| all mesh | 1.25 / 1.54 | 0.69 / 0.75 | 1.27 / 1.31 | 1.05 / 0.96 |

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

### Caveats
- Mesh and hybrid numbers are cobble only; a 4 px mesh probably loses thin features on the hard texture (untested).
- Mesh accuracy against the reference was not measured; "4 px looks fine on smooth stones" is a by-eye judgement.
- The hybrid seam was checked in a still frame at a 3 m radius only.
- The 4c saving and the cone optimisation percentages come from wall-clock timing (same-run comparisons).
- On the 2 km plane the far mesh samples heights coarser than its quads, so it will shimmer.

## In-app benchmark
Offscreen render targets at 1080p/1440p/4K, 4 cameras (70°, 40°, 20°, 10° elevation), GPU-synchronised bursts of frames
(`onSubmittedWorkDone`), stacked draws so GPU time dominates CPU submit. Quality = PSNR vs dense mesh on a centre crop
at 720p. Score = quality^w · perf^(1-w), perf = min(1, budget / incremental ms vs baseline at the chosen resolution).
Results table on screen, raw JSON in `window.lastBench`.

## Not implemented yet (from the brief)
TAA, triplanar/blended terrain, paged caches, displaced depth writes. Temporal reuse and
the mesh / hybrid modes exist only as described above (temporal is CLI only; M1 / H1 / H2 are plane only).

# POMPOM Lab

Vite + Three.js (WebGPU / TSL) harness for the POMPOM brief: every intersection method behind one interface, a dense
displaced mesh as ground truth, and a benchmark that ranks methods by quality-weighted performance.

    npm install
    npm run dev        # open in a WebGPU browser (Chrome/Edge); add ?ts=1 for experimental GPU timestamp readout
    npm run test:cpu   # validates the exact tracer against a brute-force march (no GPU needed)
    npm run bench      # headless Chrome: ms per method alone at 2880x1864 + % of pixels within 0.5 px of reference
                       # flags: --width --height --frames --repeat --threshold --modes a,b --json --headed
                       # default scene "horizon": 64x64-tile plane to the horizon, GT mesh at full height-map density
                       # (instanced tiles, frustum-culled, no LOD). --scene orbit --tiles N --gt-segs N --shots <dir>
                       # runs both built-in textures: cobble and the hard case (thin pillars, thin walls, terraces,
                       # city blocks). --textures cobble,hard picks which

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
0 normal map (baseline for incremental cost) · 1 single-tap parallax · 2 linear POM · 3 linear + binary refine ·
4 cone stepping (conservative cone map, `relax` scales ratios) · 5 max-mip hierarchical with exact bilinear-patch solve ·
6 reference (same, huge iteration cap) · 7/8/9 directional intersection cache (nearest / bilinear / bilinear + local
bracket refine with max-mip fallback) · 10 directional cache as a conservative start depth for max-mip (exact; the
cache only skips empty space) · GT dense mesh. Debug views: iterations, depth, error vs reference (in pixels),
cache-fallback mask.

## Benchmark
Offscreen render targets at 1080p/1440p/4K, 4 cameras (70°, 40°, 20°, 10° elevation), GPU-synchronised bursts of frames
(`onSubmittedWorkDone`), stacked draws so GPU time dominates CPU submit. Quality = PSNR vs dense mesh on a centre crop
at 720p. Score = quality^w · perf^(1-w), perf = min(1, budget / incremental ms vs baseline at the chosen resolution).
Results table on screen, raw JSON in `window.lastBench`.

## Not implemented yet (from the brief)
Self-shadowing/horizon maps, TAA/temporal reprojection, triplanar/blended terrain, paged caches, displaced depth writes,
true relaxed-cone baking (the `relax` factor is an approximation), per-pass GPU timestamps beyond the optional flag.

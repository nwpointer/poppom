// A small tiling stone texture for the examples, so they need no image files: { height: {data, size}, color: Texture }.
import * as THREE from 'three/webgpu';

export function stones(N = 512, cells = 6) {
  const rnd = (i, j, k) => { const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return s - Math.floor(s); };
  const height = new Float32Array(N * N), rgba = new Uint8Array(N * N * 4), w = (v) => ((v % cells) + cells) % cells;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const px = (x + 0.5) / N * cells, py = (y + 0.5) / N * cells, cx = Math.floor(px), cy = Math.floor(py);
    let f1 = 9, f2 = 9, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gx = cx + i, gy = cy + j, wx = w(gx), wy = w(gy);
      const d = Math.hypot(gx + 0.15 + 0.7 * rnd(wx, wy, 1) - px, gy + 0.15 + 0.7 * rnd(wx, wy, 2) - py);
      if (d < f1) { f2 = f1; f1 = d; id = wx + wy * cells; } else if (d < f2) f2 = d;
    }
    const edge = Math.min(1, (f2 - f1) * 3.2), h = Math.pow(edge, 0.45) * (0.8 + 0.2 * rnd(id, 7, 3));
    const o = y * N + x, tone = 0.55 + 0.4 * rnd(id, 3, 5), warm = rnd(id, 9, 1), shade = 0.35 + 0.65 * Math.min(1, edge * 2.5);
    height[o] = h;
    rgba[o * 4] = 255 * tone * shade * (0.9 + 0.1 * warm); rgba[o * 4 + 1] = 255 * tone * shade * 0.88; rgba[o * 4 + 2] = 255 * tone * shade * (0.82 - 0.1 * warm); rgba[o * 4 + 3] = 255;
  }
  const color = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  color.colorSpace = THREE.SRGBColorSpace; color.wrapS = color.wrapT = THREE.RepeatWrapping;
  color.magFilter = THREE.LinearFilter; color.minFilter = THREE.LinearMipmapLinearFilter; color.generateMipmaps = true; color.anisotropy = 8;
  color.needsUpdate = true;
  return { height: { data: height, size: N }, color };
}

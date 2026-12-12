// poppom in a plain three.js scene (WebGPURenderer).
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bakeHeightMap, PomMaterial } from 'poppom';
import { stones } from '../stones.js';

const renderer = new THREE.WebGPURenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.05, 50);
camera.position.set(1.6, 1.3, 2.2);
new OrbitControls(camera, renderer.domElement);

const light = new THREE.DirectionalLight(0xffffff, 3);
light.position.set(2, 3, 1.5);
scene.add(light, new THREE.HemisphereLight(0xbfd4ff, 0x3a342c, 1));

// 1. bake the height map once (or load a saved bake: `await loadBake('/stones.pombake')`)
const { height, color } = stones(512);            // any height image works: bakeHeightMap('/height.png')
const bake = await bakeHeightMap(height);

// 2. use the material like MeshStandardMaterial, on any mesh with uvs
const options = {
  bake,
  map: color,
  depth: 0.06,                                    // world units
  repeat: 2,
  roughness: 0.85,
  lightDirection: light.position,                 // for the relief's self-shadow
};
// clip: true gives the floor a real silhouette along its borders (rays that leave the patch are discarded)
const material = new PomMaterial({ ...options, clip: true });
const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), material);
const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 64, 32), new PomMaterial(options));
ball.position.y = 0.5;
scene.add(floor, ball);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => renderer.render(scene, camera));
window.poppomExample = { renderer, material };

// poppom in a plain three.js scene (WebGPURenderer).
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PomMaterial, PomGround } from 'poppom';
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

// Use the material like MeshStandardMaterial, on any mesh with uvs. The height map is baked automatically (about a
// second, once per height map; the surface is flat until then). To skip that at run time, save a bake and pass
// `bake: await loadBake('/stones.pombake')` instead of heightMap.
const { height, color } = stones(512);            // or simply heightMap: '/height.png'
const method = new URLSearchParams(location.search).get('method') || 'cone';   // ?method=maxMip: slower, finds thin features
const options = {
  heightMap: height,
  map: color,
  depth: 0.06,                                    // world units
  roughness: 0.85,
  method,
};
// The ground: real displaced geometry within meshRadius of the camera (true depth and outline up close), parallax
// occlusion beyond. For a small patch a plain mesh does: new PomMaterial({ ...options, repeat: 2, clip: true }).
const floor = new PomGround({ ...options, size: 64, tile: 2, meshRadius: 6 });
const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 64, 32), new PomMaterial({ ...options, repeat: 2 }));
ball.position.set(0, 0.5, -0.9);

// shape: the relief continues around the edges of a rounded box / cylinder, with a true outline. The mesh is the
// plain box / cylinder of the same size.
const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8),
  new PomMaterial({ ...options, method: 'cone', shape: { type: 'box', size: 0.8, edgeRadius: 0.1 } }));
box.position.set(-0.9, 0.4, 0.4);
const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.8, 48),
  new PomMaterial({ ...options, method: 'cone', shape: { type: 'cylinder', radius: 0.4, height: 0.8, edgeRadius: 0.1 } }));
drum.position.set(0.9, 0.4, 0.4);
scene.add(floor, ball, box, drum);
const material = floor.far.material;

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => renderer.render(scene, camera));
window.poppomExample = { renderer, material, floor };

// poppom in React Three Fiber (v9, WebGPURenderer).
import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import * as THREE from 'three/webgpu';
import { Canvas, extend } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { PomMaterial } from 'poppom';
import { stones } from '../stones.js';

extend(THREE);                 // R3F elements from the WebGPU build of three
extend({ PomMaterial });       // <pomMaterial />

const source = stones(512);                    // or simply heightMap: '/height.png'
const LIGHT = new THREE.Vector3(2, 3, 1.5);

function Stones() {
  // constructor arguments build the shader, so keep them stable; depth, repeat etc. are live props.
  // The height map is baked automatically, once for both materials.
  const args = useMemo(() => [{ heightMap: source.height, map: source.color, roughness: 0.85 }], []);
  // clip: a real silhouette along the floor's borders (rays that leave the patch are discarded)
  const floorArgs = useMemo(() => [{ ...args[0], clip: true }], [args]);
  return (
    <>
      <mesh rotation-x={-Math.PI / 2}>
        <planeGeometry args={[4, 4]} />
        <pomMaterial args={floorArgs} depth={0.06} repeat={2} />
      </mesh>
      <mesh position-y={0.5}>
        <sphereGeometry args={[0.5, 64, 32]} />
        <pomMaterial args={args} depth={0.06} repeat={2} />
      </mesh>
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <Canvas
    camera={{ position: [1.6, 1.3, 2.2], fov: 45, near: 0.05, far: 50 }}
    gl={async (props) => { const r = new THREE.WebGPURenderer({ ...props, antialias: true }); await r.init(); return r; }}
  >
    <directionalLight position={LIGHT} intensity={3} />
    <hemisphereLight args={[0xbfd4ff, 0x3a342c, 1]} />
    <Stones />
    <OrbitControls />
  </Canvas>,
);

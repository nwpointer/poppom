import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const lib = process.env.BUILD === 'lib';
export default defineConfig({
  resolve: { alias: { poppom: fileURLToPath(new URL('./src/index.js', import.meta.url)) }, dedupe: ['three', 'react', 'react-dom'] },
  worker: { format: 'es' },
  esbuild: { target: 'esnext', jsx: 'automatic' },
  optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-runtime', '@react-three/fiber', '@react-three/drei'], esbuildOptions: { target: 'esnext' } },
  // `npm run build`: the library (dist/poppom.js, three left external). `npm run build:lab`: the lab app.
  build: lib
    ? { target: 'esnext', outDir: 'dist', copyPublicDir: false, lib: { entry: 'src/index.js', formats: ['es'], fileName: 'poppom' }, rollupOptions: { external: [/^three/] } }
    : { target: 'esnext', outDir: 'dist-lab' },
});

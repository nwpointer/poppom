// One of a pool of helpers for worker.js: bakes a band of rows of the cone map or the horizon map.
import { buildCone, buildHorizon } from './cpuAccel.js';

self.onmessage = (e) => {
  const m = e.data;
  if (m.kind === 'cone') {
    const cone = buildCone(m.h, m.N, m.R, null, m.eps, m.j0, m.j1), eps = cone.eps || null;
    self.postMessage({ id: m.id, cone, eps }, eps ? [cone.buffer, eps.buffer] : [cone.buffer]);
  } else {
    const { a, b } = buildHorizon(m.h, m.N, m.reach, m.j0, m.j1);
    self.postMessage({ id: m.id, a, b }, [a.buffer, b.buffer]);
  }
};

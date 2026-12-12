import type { Texture, DataTexture, Vector2, Vector3, MeshStandardNodeMaterial, MeshStandardNodeMaterialParameters } from 'three/webgpu';

type Node = any;

/** Plain baked data (typed arrays): what `bakeHeightData` returns and `serializeBake` saves. */
export interface PomBakeData {
  format: number; size: number; lodMax: number; slopeRef: number; horizonMax: number;
  cone: Uint8Array[]; horizonA: Uint8Array; horizonB: Uint8Array; slope: Uint8Array;
}
export class PomBake {
  constructor(data: PomBakeData);
  readonly data: PomBakeData;
  readonly size: number;
  readonly coneTexture: DataTexture;
  readonly horizonTextureA: DataTexture;
  readonly horizonTextureB: DataTexture;
  readonly slopeTexture: DataTexture;
  dispose(): void;
}
export type HeightSource = string | ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageData
  | { data: Float32Array | Uint8Array | Uint8ClampedArray; size: number };
export interface BakeOptions { size?: number; channel?: 0 | 1 | 2 | 3; invert?: boolean; onProgress?: (fraction: number) => void; }

export function bakeHeightMap(source: HeightSource, options?: BakeOptions): Promise<PomBake>;
export function bakeHeightData(height: Float32Array, size: number, options?: { onProgress?: (fraction: number) => void }): PomBakeData;
export function loadBake(source: string | ArrayBuffer): Promise<PomBake>;
export function serializeBake(bake: PomBake | PomBakeData): ArrayBuffer;
export function deserializeBake(buffer: ArrayBuffer): PomBakeData;

export interface PomOptions {
  /** displacement depth in world units (default 0.05) */
  depth?: number;
  /** texture repeats per unit of uv (default 1) */
  repeat?: number | Vector2;
  /** texture coordinates to use instead of the mesh's uv attribute */
  uv?: Node;
  /** most cone steps per pixel (default 24) */
  steps?: number;
  /** cone width multiplier: higher is faster but may skip thin features (default 2) */
  relax?: number;
  /** world direction towards the light, for the self-shadow */
  lightDirection?: Vector3;
  shadowSoftness?: number;
  /** discard pixels whose hit lies outside uv 0..1 */
  clip?: boolean;
}
export interface PomNodes {
  uv: Node; normal: Node; normalWorld: Node; shadow: Node; height: Node; depth: Node;
  sample(texture: Texture): Node;
  tangentToWorld(tangentSpaceNormal: Node): Node;
  toView(worldDirection: Node): Node;
  uniforms: { depth: { value: number }; repeat: { value: Vector2 }; steps: { value: number }; relax: { value: number }; lightDirection: { value: Vector3 }; shadowSoftness: { value: number } };
}
export function parallaxOcclusion(bake: PomBake, options?: PomOptions): PomNodes;

export interface PomMaterialParameters extends PomOptions, MeshStandardNodeMaterialParameters {
  bake: PomBake;
  selfShadow?: boolean;
  shadowStrength?: number;
}
export class PomMaterial extends MeshStandardNodeMaterial {
  constructor(parameters: PomMaterialParameters);
  readonly pom: PomNodes;
  depth: number;
  repeat: Vector2;
  lightDirection: Vector3;
  shadowStrength: number;
}

import type { Group, Mesh, Camera, Texture, DataTexture, Vector2, Vector3, MeshStandardNodeMaterial, MeshStandardNodeMaterialParameters } from 'three/webgpu';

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
  readonly maxTexture: DataTexture;
  dispose(): void;
}
export type HeightSource = string | Texture | ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageData
  | { data: Float32Array | Uint8Array | Uint8ClampedArray; size: number };
export interface BakeOptions { size?: number; channel?: 0 | 1 | 2 | 3; invert?: boolean; onProgress?: (fraction: number) => void; }

export function bakeHeightMap(source: HeightSource, options?: BakeOptions): Promise<PomBake>;
export function bakeHeightData(height: Float32Array, size: number, options?: { onProgress?: (fraction: number) => void }): PomBakeData;
export function loadBake(source: string | ArrayBuffer): Promise<PomBake>;
export function serializeBake(bake: PomBake | PomBakeData): ArrayBuffer;
export function deserializeBake(buffer: ArrayBuffer): PomBakeData;

export type PomShape =
  | { type: 'box'; size?: number | Vector3; edgeRadius?: number; tile?: number }
  | { type: 'cylinder'; radius?: number; height?: number; edgeRadius?: number; tile?: number };
export interface PomOptions {
  /** 'cone' (default): fast. 'maxMip': more accurate on thin or tall features, about 3x the tracing cost. */
  method?: 'cone' | 'maxMip';
  /** trace a rounded box / cylinder as one shell: relief continues around the edges and follows the surface exactly */
  shape?: PomShape;
  /** options for the automatic bake */
  bakeOptions?: BakeOptions;
  /** displacement depth in world units (default 0.05) */
  depth?: number;
  /** texture repeats per unit of uv (default 1) */
  repeat?: number | Vector2;
  /** texture coordinates to use instead of the mesh's uv attribute */
  uv?: Node;
  /** most steps per pixel (default 24; 64 for maxMip) */
  steps?: number;
  /** cone width multiplier: higher is faster but may skip thin features (default 2) */
  relax?: number;
  shadowSoftness?: number;
  /** discard pixels whose hit lies outside uv 0..1 */
  clip?: boolean;
}
export interface PomNodes {
  /** the bake in use (null until the automatic bake is done) */
  bake: PomBake | null;
  ready: Promise<PomBake>;
  setBake(bake: PomBake): PomBake;
  uv: Node; normal: Node; normalWorld: Node; height: Node; depth: Node;
  sample(texture: Texture): Node;
  /** 1 = lit, 0 = in the relief's own shadow, for light from this world direction (towards the light) */
  shadowFor(lightDirectionWorld: Node): Node;
  tangentToWorld(tangentSpaceNormal: Node): Node;
  toView(worldDirection: Node): Node;
  uniforms: { depth: { value: number }; repeat: { value: Vector2 }; steps: { value: number }; relax: { value: number }; shadowSoftness: { value: number } };
}
export function parallaxOcclusion(source: HeightSource | PomBake, options?: PomOptions): PomNodes;

export interface PomMaterialParameters extends PomOptions, MeshStandardNodeMaterialParameters {
  /** height map (white = high), baked automatically */
  heightMap?: HeightSource;
  /** instead of heightMap: a bake made or loaded ahead of time */
  bake?: PomBake;
  selfShadow?: boolean;
  shadowStrength?: number;
}
export class PomMaterial extends MeshStandardNodeMaterial {
  constructor(parameters: PomMaterialParameters);
  readonly pom: PomNodes;
  steps: number;
  /** shape only */
  edgeRadius: number | undefined;
  /** resolves once the relief is showing */
  readonly ready: Promise<this>;
  bake: PomBake | null;
  depth: number;
  repeat: Vector2;
  shadowStrength: number;
}

export interface PomGroundParameters extends Omit<PomMaterialParameters, 'shape' | 'clip' | 'uv' | 'repeat'> {
  /** side length in world units (default 100) */
  size?: number;
  /** world size of one texture repeat (default 1) */
  tile?: number;
  /** horizontal distance from the camera out to which real geometry is drawn (default 16) */
  meshRadius?: number;
  /** width of the dithered hand-over between mesh and parallax (default 0.5) */
  blendBand?: number;
  /** target size of a mesh quad on screen, in pixels (default 4) */
  quadPixels?: number;
}
/** A large flat ground: displaced geometry near the camera, parallax occlusion beyond. */
export class PomGround extends Group {
  constructor(parameters: PomGroundParameters);
  readonly far: Mesh;
  readonly near: Mesh;
  readonly ready: Promise<this>;
  readonly triangles: number;
  size: number;
  quadPixels: number;
  meshRadius: number;
  blendBand: number;
  depth: number;
  shadowStrength: number;
  /** called automatically before each render */
  update(camera: Camera, renderer: unknown): void;
  dispose(): void;
}

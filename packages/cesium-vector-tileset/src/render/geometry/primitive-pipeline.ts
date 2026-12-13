import type { BoundingSphere, Geometry, GeometryInstance, MapProjection, Matrix4 } from 'cesium';

interface CreatedGeometry {
  packedData: Float64Array;
}

interface CombineOptions {
  ellipsoid: MapProjection['ellipsoid'];
  projection: MapProjection;
  elementIndexUintSupported: boolean;
  scene3DOnly: boolean;
  vertexCacheOptimize: boolean;
  compressVertices: boolean;
  modelMatrix: Matrix4;
  createPickOffsets?: boolean;
}

interface CombineInput extends CombineOptions {
  createGeometryResults: CreatedGeometry[];
  instances: GeometryInstance[];
}

interface UnpackedCombineInput extends CombineOptions {
  instances: GeometryInstance[];
}

export interface CombinedGeometry extends Geometry {
  boundingSphereCV?: BoundingSphere;
}

/** Cesium's per-instance index range in its combined geometries (`Primitive._pickOffsets`). */
export interface LineIndexRange {
  index: number;
  offset: number;
  count: number;
}

interface CombineResult {
  geometries?: CombinedGeometry[];
  modelMatrix: Matrix4;
  pickOffsets?: LineIndexRange[];
  offsetInstanceExtend: unknown;
  boundingSpheres: Array<BoundingSphere | undefined>;
  boundingSpheresCV: Array<BoundingSphere | undefined>;
}

/** Cesium's internal `PrimitivePipeline`, read through `cesium-internals.ts`. */
export interface PrimitivePipelineApi {
  packCombineGeometryParameters: (parameters: CombineInput, transfers: ArrayBuffer[]) => object;
  unpackCombineGeometryParameters: (parameters: object) => UnpackedCombineInput;
  combineGeometry: (parameters: UnpackedCombineInput) => CombineResult;
  packCombineGeometryResults: (result: CombineResult, transfers: ArrayBuffer[]) => object;
  unpackCombineGeometryResults: (result: object) => CombineResult;
}

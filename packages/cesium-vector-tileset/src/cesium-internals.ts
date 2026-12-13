import type { BoundingRectangle, Camera, Cartesian3, PrimitiveCollection, SceneMode } from 'cesium';
import type { GeometryBatchTable } from './render/geometry/geometry-primitive';
import type { PrimitivePipelineApi } from './render/geometry/primitive-pipeline';
import type { DepthCommand, DrapingProviderRuntime, SurfaceShaderSet, SurfaceShaderSource } from './render/scene/draped-surface-pass';
import type { RenderFrameState } from './render/scene/render-frame';
import * as Cesium from 'cesium';

/**
 * Cesium runtime exports this package drives but that Cesium omits from its
 * TypeScript declarations (`Texture`, `DrawCommand`, `PrimitivePipeline`, ...).
 * Every such export is declared and read here, once, so a Cesium upgrade has a
 * single place to audit. Each value is checked when this module loads: an
 * export renamed or removed upstream fails with a named error instead of
 * surfacing later as a missing draw.
 *
 * Every read is a static `Cesium.Name` member access wrapped in a pure call, so
 * the worker bundles keep only the members their own code reaches.
 *
 * Private *instance* fields (`scene._view`, `Primitive._state`, ...) remain with
 * the module that owns that integration; they are not runtime exports.
 */

/** GPU texture created by Cesium's internal `Texture` constructor. */
export interface NativeTexture {
  readonly width: number;
  readonly height: number;
  readonly sizeInBytes: number;
  copyFrom: (options: { source: object; xOffset?: number; yOffset?: number }) => void;
  isDestroyed: () => boolean;
  destroy: () => void;
}

export interface NativeBuffer {
  readonly sizeInBytes: number;
  isDestroyed: () => boolean;
  destroy: () => void;
}

export interface NativeVertexArray {
  readonly numberOfAttributes: number;
  readonly indexBuffer: NativeBuffer;
  getAttribute: (index: number) => { vertexBuffer: NativeBuffer };
  isDestroyed: () => boolean;
  destroy: () => void;
}

export interface NativeRenderState {
  depthMask: boolean;
  depthTest: { enabled: boolean; func: number };
}

/**
 * A command that executes itself in a pass instead of drawing a vertex array.
 * The type parameters name the context and pass-state slices the owner reads;
 * commands that are only scheduled never call `execute` themselves.
 */
interface NativeClearCommand<Context = never, PassState = never> {
  pass: number;
  owner?: object;
  execute: (context: Context, passState: PassState) => void;
}

export interface NativePassState {
  framebuffer?: { destroy: () => void };
  viewport: BoundingRectangle;
  blendingEnabled?: boolean;
  scissorTest?: object;
}

/** Cesium's `EncodedCartesian3` high/low split for RTE positions. */
export interface EncodedPosition {
  high: Cartesian3;
  low: Cartesian3;
}

interface CesiumInternals {
  _shadersVectorCommon: string;
  BatchTable: new (context: unknown, attributes: Array<{ functionName: string }>, instances: number) => GeometryBatchTable;
  Buffer: {
    createVertexBuffer: (options: object) => NativeBuffer;
    createIndexBuffer: (options: object) => NativeBuffer;
  };
  BufferUsage: { readonly STATIC_DRAW: number };
  ClearCommand: new <Context = never, PassState = never>(options?: object) => NativeClearCommand<Context, PassState>;
  /** Static `clone` is public; the returned camera's `update(mode)` is not. */
  Camera: { clone: (camera: Camera, result?: Camera) => Camera & { update: (mode: SceneMode) => void } };
  Context: abstract new (...args: never[]) => object;
  ContextLimits: { readonly maximumTextureSize: number };
  DrawCommand: { new (options: object): DepthCommand; shallowClone: <T extends object>(source: T, result?: T) => T };
  EncodedCartesian3: {
    encode: (value: number, result: { high: number; low: number }) => void;
    fromCartesian: (position: Cartesian3, result: EncodedPosition) => EncodedPosition;
  };
  Framebuffer: new (options: object) => { destroy: () => void };
  GlobeSurfaceShaderSet: new () => SurfaceShaderSet;
  Pass: { readonly GLOBE: number; readonly TERRAIN_CLASSIFICATION: number; readonly CESIUM_3D_TILE: number; readonly OPAQUE: number; readonly TRANSLUCENT: number; readonly OVERLAY: number };
  PassState: new (context: object) => NativePassState;
  PrimitivePipeline: PrimitivePipelineApi;
  PrimitiveState: { readonly CREATING: number; readonly COMBINING: number; readonly COMBINED: number; readonly COMPLETE: number; readonly FAILED: number };
  RenderState: { fromCache: (options: object) => NativeRenderState };
  Sampler: (new (options: object) => object) & { readonly NEAREST: object };
  ShaderProgram: { fromCache: (options: object) => DepthCommand['shaderProgram'] };
  ShaderSource: new (options: object) => SurfaceShaderSource;
  Texture: new (options: object) => NativeTexture;
  VectorProvider: new (options: object) => DrapingProviderRuntime;
  VertexArray: new (options: object) => NativeVertexArray;
  createTaskProcessorWorker: (task: (request: never, transfers: ArrayBuffer[]) => object) => unknown;
}

type Exports = Partial<CesiumInternals>;

/** Members of public Cesium classes that the declarations omit. */
type CollectionFrameStep = (this: PrimitiveCollection, frameState: RenderFrameState) => void;
interface CollectionPrototypeInternals {
  update: CollectionFrameStep;
  prePassesUpdate: CollectionFrameStep;
  postPassesUpdate: CollectionFrameStep;
}
interface ComponentDatatypeInternals {
  getSizeInBytes: (datatype: Cesium.ComponentDatatype) => number;
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined)
    throw new Error(`cesium-vector-tileset requires Cesium's runtime member "${name}", which Cesium ${(Cesium as unknown as { VERSION?: string }).VERSION} does not provide.`);
  return value;
}

export const BatchTable = /* @__PURE__ */ required((Cesium as unknown as Exports).BatchTable, 'BatchTable');
export const Buffer = /* @__PURE__ */ required((Cesium as unknown as Exports).Buffer, 'Buffer');
export const BufferUsage = /* @__PURE__ */ required((Cesium as unknown as Exports).BufferUsage, 'BufferUsage');
export const NativeCamera = /* @__PURE__ */ required((Cesium as unknown as Exports).Camera, 'Camera');
export const ClearCommand = /* @__PURE__ */ required((Cesium as unknown as Exports).ClearCommand, 'ClearCommand');
export const Context = /* @__PURE__ */ required((Cesium as unknown as Exports).Context, 'Context');
export const ContextLimits = /* @__PURE__ */ required((Cesium as unknown as Exports).ContextLimits, 'ContextLimits');
export const DrawCommand = /* @__PURE__ */ required((Cesium as unknown as Exports).DrawCommand, 'DrawCommand');
export const EncodedCartesian3 = /* @__PURE__ */ required((Cesium as unknown as Exports).EncodedCartesian3, 'EncodedCartesian3');
export const Framebuffer = /* @__PURE__ */ required((Cesium as unknown as Exports).Framebuffer, 'Framebuffer');
export const GlobeSurfaceShaderSet = /* @__PURE__ */ required((Cesium as unknown as Exports).GlobeSurfaceShaderSet, 'GlobeSurfaceShaderSet');
export const Pass = /* @__PURE__ */ required((Cesium as unknown as Exports).Pass, 'Pass');
export const PassState = /* @__PURE__ */ required((Cesium as unknown as Exports).PassState, 'PassState');
export const PrimitivePipeline = /* @__PURE__ */ required((Cesium as unknown as Exports).PrimitivePipeline, 'PrimitivePipeline');
export const PrimitiveState = /* @__PURE__ */ required((Cesium as unknown as Exports).PrimitiveState, 'PrimitiveState');
export const RenderState = /* @__PURE__ */ required((Cesium as unknown as Exports).RenderState, 'RenderState');
export const Sampler = /* @__PURE__ */ required((Cesium as unknown as Exports).Sampler, 'Sampler');
export const ShaderProgram = /* @__PURE__ */ required((Cesium as unknown as Exports).ShaderProgram, 'ShaderProgram');
export const ShaderSource = /* @__PURE__ */ required((Cesium as unknown as Exports).ShaderSource, 'ShaderSource');
export const Texture = /* @__PURE__ */ required((Cesium as unknown as Exports).Texture, 'Texture');
export const VectorCommon = /* @__PURE__ */ required((Cesium as unknown as Exports)._shadersVectorCommon, '_shadersVectorCommon');
export const VectorProvider = /* @__PURE__ */ required((Cesium as unknown as Exports).VectorProvider, 'VectorProvider');
export const VertexArray = /* @__PURE__ */ required((Cesium as unknown as Exports).VertexArray, 'VertexArray');
export const createTaskProcessorWorker = /* @__PURE__ */ required((Cesium as unknown as Exports).createTaskProcessorWorker, 'createTaskProcessorWorker');

// Reading a class prototype or static is a property access the bundler must
// keep; an annotated IIFE lets worker bundles drop these main-thread members.
export const collectionUpdate = /* @__PURE__ */ (() => required((Cesium.PrimitiveCollection.prototype as unknown as Partial<CollectionPrototypeInternals>).update, 'PrimitiveCollection#update'))();
export const collectionPrePassesUpdate = /* @__PURE__ */ (() => required((Cesium.PrimitiveCollection.prototype as unknown as Partial<CollectionPrototypeInternals>).prePassesUpdate, 'PrimitiveCollection#prePassesUpdate'))();
export const collectionPostPassesUpdate = /* @__PURE__ */ (() => required((Cesium.PrimitiveCollection.prototype as unknown as Partial<CollectionPrototypeInternals>).postPassesUpdate, 'PrimitiveCollection#postPassesUpdate'))();
export const componentDatatypeSize = /* @__PURE__ */ (() => required((Cesium.ComponentDatatype as unknown as Partial<ComponentDatatypeInternals>).getSizeInBytes, 'ComponentDatatype.getSizeInBytes'))();

import type { Camera, Cartesian2, ComponentDatatype, Globe, Rectangle, Scene, Viewer } from 'cesium';
import type { CesiumVectorTileset } from '../../packages/cesium-vector-tileset/src/cesium-vector-tileset';
import type { RenderFrameState } from '../../packages/cesium-vector-tileset/src/render/scene/render-frame';
import type { TilesetRenderer } from '../../packages/cesium-vector-tileset/src/render/scene/tileset-renderer';
import type { SymbolTileRenderer } from '../../packages/cesium-vector-tileset/src/render/symbol/symbol-renderer';
import type { VectorTileRenderer } from '../../packages/cesium-vector-tileset/src/render/vector/vector-tile-renderer';

// Native runtime fields omitted by Cesium.d.ts, inspected only by browser tests.
export interface NativeBuffer {
  sizeInBytes: number;
  _buffer: WebGLBuffer;
  isDestroyed: () => boolean;
}
export interface NativeVertexArray {
  numberOfAttributes: number;
  numberOfVertices: number;
  indexBuffer?: NativeBuffer;
  getAttribute: (index: number) => {
    index: number;
    vertexBuffer?: NativeBuffer;
    componentsPerAttribute: number;
    componentDatatype: ComponentDatatype;
    strideInBytes: number;
    normalize: boolean;
  };
  isDestroyed: () => boolean;
}
export interface NativeTexture {
  pixelFormat: number;
  width: number;
  height: number;
  sizeInBytes: number;
  _texture: WebGLTexture;
  isDestroyed: () => boolean;
}
export interface NativeShaderProgram {
  fragmentShaderSource: { sources: string[]; defines: string[] };
  vertexShaderSource: { sources: string[]; defines: string[] };
  isDestroyed: () => boolean;
}
export interface NativeCommand {
  count?: number;
  owner: object;
  pass: number;
  vertexArray: NativeVertexArray;
  shaderProgram: NativeShaderProgram;
  renderState: { depthTest: { enabled: boolean }; depthMask: boolean; blending: { enabled: boolean } };
  uniformMap: Record<string, () => unknown>;
}
export interface NativeContext {
  _gl: WebGL2RenderingContext;
  depthTexture: boolean;
  elementIndexUint: boolean;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  readPixels: (options: { x?: number; y?: number; width: number; height: number; framebuffer?: object }) => Uint8Array;
  draw: (command: NativeCommand, ...args: unknown[]) => void;
}
export type TestScene = Omit<Scene, 'pick' | 'camera' | 'globe'> & {
  camera: Omit<Camera, 'frustum'> & { frustum: Camera['frustum'] & { fovy?: number; aspectRatio?: number } };
  globe: Globe & { _surface: { _tilesToRender: Array<{ level: number; x: number; y: number; rectangle: Rectangle }> } };
  pixelRatio: number;
  context: NativeContext;
  _frameState: Omit<RenderFrameState, 'commandList'> & { commandList: NativeCommand[]; useLogDepth: boolean };
  pick: (position: Pick<Cartesian2, 'x' | 'y'>, width?: number, height?: number) => ReturnType<Scene['pick']>;
};
export type TestViewer = Omit<Viewer, 'scene' | 'camera'> & { scene: TestScene; camera: TestScene['camera'] };

type Public<T> = { [Key in keyof T]: T[Key] };
// Hardware oracle fixtures read these renderer fields to qualify which
// generation actually drew; the default suite stays on the public interface.
export type TestTilesetRenderer = Omit<Public<TilesetRenderer>, 'vector' | 'symbol'> & {
  vector: Public<VectorTileRenderer> & { _records: VectorTileRenderer['_records'] };
  symbol: Public<SymbolTileRenderer> & { _tiles: SymbolTileRenderer['_tiles'] };
};
export type TestTileset = Public<CesiumVectorTileset> & {
  _renderer: TestTilesetRenderer;
};

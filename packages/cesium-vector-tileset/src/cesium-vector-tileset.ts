import type { CRS } from './geo/world-coordinate-helper';
import type { RenderFrameState } from './render/scene/render-frame';
import type { CesiumVectorTilesetFromUrlOptions, CesiumVectorTilesetOptions, TilesetStyleSpecification as StyleSpecification } from './tileset-options';
import type { TilesetImage, TilesetImageOptions, TilesetStats } from './tileset-types';
import { Event, PrimitiveCollection } from 'cesium';
import { addProjection, removeProjection } from './geo/projection-registry';
import { TilesetRenderer } from './render/scene/tileset-renderer';
import { loadStyle } from './style/load-style';

export type { CRS, TileMatrixSet } from './geo/world-coordinate-helper';
export type { RenderFrameState } from './render/scene/render-frame';
export type { CesiumVectorTilesetFromUrlOptions, CesiumVectorTilesetOptions } from './tileset-options';

/** A MapLibre style rendered as a Cesium primitive collection. */
export class CesiumVectorTileset extends PrimitiveCollection {
  /** Reports style validation and source loading errors. */
  readonly errorEvent = new Event<(error: Error) => void>();

  private readonly _renderer: TilesetRenderer;

  /**
   * Registers a planar CRS whose tile grid a style can name in its
   * `projection.type`, for sources cut in that grid. `'EPSG:4326'` is built in.
   * A style resolves the name when it loads.
   * @throws Error if the name has no colon or is taken, or if the tile matrix
   * set or definition is unusable
   */
  static addProjection(crs: CRS): void {
    addProjection(crs);
  }

  /**
   * Removes a projection registered with {@link CesiumVectorTileset.addProjection}.
   * Tilesets that already loaded a style naming it keep working.
   * @throws Error if the projection is built in
   */
  static removeProjection(name: string): void {
    removeProjection(name);
  }

  /** Loads and initializes a style before returning a scene-ready primitive. */
  static async fromUrl(url: string, options?: CesiumVectorTilesetFromUrlOptions): Promise<CesiumVectorTileset> {
    const style = await loadStyle(url, options?.transformRequest, options?.signal);
    options?.signal?.throwIfAborted();
    const tileset = new CesiumVectorTileset({ ...options, style });
    const signal = options?.signal;
    const abort = () => tileset.destroy();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();
      await tileset.whenReady();
      signal?.throwIfAborted();
      return tileset;
    }
    catch (error) {
      if (!tileset.isDestroyed())
        tileset.destroy();
      signal?.throwIfAborted();
      throw error;
    }
    finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  constructor(options: CesiumVectorTilesetOptions) {
    // Renderer-owned children retire after their last frame has finished.
    super({ show: options.show, destroyPrimitives: false });
    this._renderer = new TilesetRenderer(this, options, this.errorEvent);
  }

  get styleSpec(): StyleSpecification {
    return this._renderer.styleSpec;
  }

  get ready(): boolean {
    return this._renderer.ready;
  }

  /** Resolves when the style has loaded. */
  whenReady(): Promise<void> {
    return this._renderer.whenReady();
  }

  /** Whether current source data and geometry uploads have finished. */
  get tilesLoaded(): boolean {
    return this._renderer.tilesLoaded;
  }

  /** Updates the style while preserving unchanged sources and resident geometry. */
  setStyle(style: StyleSpecification): void {
    this._renderer.setStyle(style);
  }

  /** Adds a named RGBA image for icons or patterns. */
  addImage(id: string, image: TilesetImage, options: TilesetImageOptions = {}): void {
    this._renderer.addImage(id, image, options);
  }

  updateImage(id: string, image: TilesetImage, options: Pick<TilesetImageOptions, 'pixelRatio' | 'sdf'> = {}): void {
    this._renderer.updateImage(id, image, options);
  }

  removeImage(id: string): void {
    this._renderer.removeImage(id);
  }

  /** Updates the resident tile GPU cache budget and requests a frame. */
  setGpuMemoryBudgetBytes(bytes: number): void {
    this._renderer.setGpuMemoryBudgetBytes(bytes);
  }

  /** Returns cached loading, rendering and GPU memory statistics. */
  stats(): TilesetStats {
    return this._renderer.stats();
  }

  /** Observes insertion and visibility even when demand rendering skips drawing. */
  prePassesUpdate(frameState: RenderFrameState): void {
    this._renderer.prePassesUpdate(frameState);
  }

  update(frameState: RenderFrameState): void {
    this._renderer.update(frameState);
  }

  /** Advances admitted preparation work after the draw pass. */
  postPassesUpdate(frameState: RenderFrameState): void {
    this._renderer.postPassesUpdate(frameState);
  }

  /** Releases owned rendering resources and removes the primitive's children. */
  override destroy(): void {
    this._renderer.destroy();
    super.destroy();
  }
}

import type { CRS } from './geo/world-coordinate-helper';
import type { RenderFrameState, UpdateFrameState } from './render/scene/render-frame';
import type { CesiumVectorTilesetFromUrlOptions, CesiumVectorTilesetOptions, TilesetStyleSpecification as StyleSpecification } from './tileset-options';
import type { TilesetFeatureIdentifier, TilesetImage, TilesetImageOptions, TilesetStats } from './tileset-types';
import { Event, PrimitiveCollection } from 'cesium';
import { addProjection, removeProjection } from './geo/projection-registry';
import { TilesetRenderer } from './render/scene/tileset-renderer';
import { loadStyle } from './style/load-style';

export type { CRS, TileMatrixSet } from './geo/world-coordinate-helper';
// RenderFrameState, UpdateFrameState and the VectorDrapingProvider they reference are exported
// only so the declarations of the per-frame hooks below are complete. They
// describe the Cesium frame state the hooks read; applications never build one.
export type { RenderFrameState, UpdateFrameState } from './render/scene/render-frame';
export type { CesiumVectorTilesetFromUrlOptions, CesiumVectorTilesetOptions } from './tileset-options';

/** A MapLibre style rendered as a Cesium primitive collection. */
export class CesiumVectorTileset extends PrimitiveCollection {
  /**
   * Reports errors after construction: style validation, source, tile and sprite
   * loading, and Worker failures. Initialization errors also reject
   * {@link CesiumVectorTileset.whenReady}.
   */
  readonly errorEvent = new Event<(error: Error) => void>();

  private readonly _renderer: TilesetRenderer;

  /**
   * Registers a planar CRS whose tile grid a style can name in its
   * `projection.type`, for sources cut in that grid. `'EPSG:4326'` is built in.
   * Only a plain string `projection.type` selects a registered grid; a style
   * resolves the name when it loads. Register before creating tilesets that use it.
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

  /**
   * Loads a style from a URL and resolves once it has initialized, ready to
   * add to `scene.primitives`. Rejects on request or initialization errors,
   * and with the abort reason if `options.signal` aborts before resolution.
   */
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

  /** Starts loading a style object. Await {@link CesiumVectorTileset.whenReady} before using feature state. */
  constructor(options: CesiumVectorTilesetOptions) {
    // Renderer-owned children retire after their last frame has finished.
    super({ show: options.show, destroyPrimitives: false });
    this._renderer = new TilesetRenderer(this, options, this.errorEvent);
  }

  /** The current style, as last passed to the constructor or {@link CesiumVectorTileset.setStyle}. */
  get styleSpec(): StyleSpecification {
    return this._renderer.styleSpec;
  }

  /**
   * Whether the `attribution` of the drawn sources shows on screen rather than
   * in Cesium's attribution popup. Sources become Cesium credits while a
   * visible layer uses them and they have tiles in view.
   */
  get showCreditsOnScreen(): boolean {
    return this._renderer.showCreditsOnScreen;
  }

  set showCreditsOnScreen(value: boolean) {
    this._renderer.showCreditsOnScreen = value;
  }

  /** Whether the initial style has loaded. */
  get ready(): boolean {
    return this._renderer.ready;
  }

  /**
   * Resolves when the initial style has loaded, and rejects if it fails to load.
   * @throws DeveloperError if the tileset was destroyed
   */
  whenReady(): Promise<void> {
    return this._renderer.whenReady();
  }

  /** Whether sources, geometry uploads, paint updates and pending symbol work have settled for the current view. */
  get tilesLoaded(): boolean {
    return this._renderer.tilesLoaded;
  }

  /**
   * Updates the style while preserving unchanged sources and resident geometry.
   * Validation errors go to {@link CesiumVectorTileset.errorEvent} and leave the
   * current style in place.
   * @throws Error if the new style selects a different tile grid through
   * `projection` (create a new tileset instead), or if the change cannot be
   * applied in place
   */
  setStyle(style: StyleSpecification): void {
    this._renderer.setStyle(style);
  }

  /** Adds a named RGBA image for icons or patterns. An existing name is reported on {@link CesiumVectorTileset.errorEvent}. */
  addImage(id: string, image: TilesetImage, options: TilesetImageOptions = {}): void {
    this._renderer.addImage(id, image, options);
  }

  /**
   * Replaces the pixels of an image added earlier, keeping its stretch and
   * content metadata. `pixelRatio` and `sdf` keep their previous values when omitted.
   * @throws Error if no image has this name, or if the new image size differs
   */
  updateImage(id: string, image: TilesetImage, options: Pick<TilesetImageOptions, 'pixelRatio' | 'sdf'> = {}): void {
    this._renderer.updateImage(id, image, options);
  }

  /** Removes a named image. An unknown name is reported on {@link CesiumVectorTileset.errorEvent}. */
  removeImage(id: string): void {
    this._renderer.removeImage(id);
  }

  /**
   * Merges `state` into a feature's state, which `feature-state` expressions
   * read, and requests a frame. Tiles keep their data; only paint is updated.
   * An unknown source, missing ID or invalid source layer is reported on
   * {@link CesiumVectorTileset.errorEvent}.
   * @throws Error if the style has not loaded
   */
  setFeatureState(feature: TilesetFeatureIdentifier, state: Record<string, unknown>): void {
    this._renderer.setFeatureState(feature, state);
  }

  /**
   * Removes one `key` from a feature's state, the whole state of a feature, or,
   * without `id`, the state of every feature in the source (or its `sourceLayer`).
   * Invalid targets are reported on {@link CesiumVectorTileset.errorEvent}.
   * @throws Error if the style has not loaded
   */
  removeFeatureState(feature: TilesetFeatureIdentifier, key?: string): void {
    this._renderer.removeFeatureState(feature, key);
  }

  /**
   * Returns a feature's current state. Invalid targets are reported on
   * {@link CesiumVectorTileset.errorEvent} and return `undefined`.
   * @throws Error if the style has not loaded
   */
  getFeatureState(feature: TilesetFeatureIdentifier): Record<string, unknown> | undefined {
    return this._renderer.getFeatureState(feature);
  }

  /** Sets the tile GPU cache budget in bytes and requests a frame. Active tiles can exceed the budget. */
  setGpuMemoryBudgetBytes(bytes: number): void {
    this._renderer.setGpuMemoryBudgetBytes(bytes);
  }

  /** Returns cached loading, rendering and GPU memory statistics. */
  stats(): TilesetStats {
    return this._renderer.stats();
  }

  /** Called by Cesium each frame; do not call directly. */
  prePassesUpdate(frameState: RenderFrameState): void {
    this._renderer.prePassesUpdate(frameState);
  }

  /** Called by Cesium each frame; do not call directly. */
  update(frameState: UpdateFrameState): void {
    this._renderer.update(frameState);
  }

  /** Called by Cesium each frame; do not call directly. */
  postPassesUpdate(frameState: RenderFrameState): void {
    this._renderer.postPassesUpdate(frameState);
  }

  /** Releases owned rendering resources and removes the primitive's children. */
  override destroy(): void {
    this._renderer.destroy();
    super.destroy();
  }
}

import type { DrawBatch } from './draw-batch';
import type { SceneTileId } from './scene-tile-id';
import type { RetainedSourceStyle } from './tile-residency';
import { sceneTileSourceId } from './scene-tile-id';

export interface DrawVisibilityState {
  /** Live style paint order. */
  readonly layerOrder: ReadonlyMap<string, number>;
  /** Live style layer visibility at the current zoom; absent layers are visible. */
  readonly layerVisibility: ReadonlyMap<string, boolean>;
  readonly firstExtrusionLayerId?: string;
  /** The predecessor style still drawn by sources awaiting replacement. */
  readonly retainedStyle?: RetainedSourceStyle;
  /** Stable tile draw order. */
  readonly tileRanks: ReadonlyMap<SceneTileId, number>;
  /** Staged tiles of a replacing source, hidden until the replacement completes. */
  readonly hiddenTiles: ReadonlySet<SceneTileId>;
  /** Surface layers each held tile must not draw while a descendant covers them. */
  readonly hiddenLayers: ReadonlyMap<SceneTileId, ReadonlySet<string>>;
}

/**
 * One primitive update's draw visibility and paint order. Built once after
 * placement, replacement and held-tile visibility settle; every command
 * emitter (Native commands, draped surfaces, the terrain drape provider) reads
 * this same snapshot, including batches of held and fading generations that
 * no longer appear in renderer records.
 * @internal
 */
export class DrawVisibility implements DrawVisibilityState {
  readonly layerOrder: ReadonlyMap<string, number>;
  readonly layerVisibility: ReadonlyMap<string, boolean>;
  readonly firstExtrusionLayerId?: string;
  readonly retainedStyle?: RetainedSourceStyle;
  readonly tileRanks: ReadonlyMap<SceneTileId, number>;
  readonly hiddenTiles: ReadonlySet<SceneTileId>;
  readonly hiddenLayers: ReadonlyMap<SceneTileId, ReadonlySet<string>>;

  constructor(state: DrawVisibilityState) {
    this.layerOrder = state.layerOrder;
    this.layerVisibility = state.layerVisibility;
    this.firstExtrusionLayerId = state.firstExtrusionLayerId;
    this.retainedStyle = state.retainedStyle;
    this.tileRanks = state.tileRanks;
    this.hiddenTiles = state.hiddenTiles;
    this.hiddenLayers = state.hiddenLayers;
  }

  /** Symbols own their visibility through placement; only surfaces honor held-tile layer hiding. */
  hides(batch: DrawBatch): boolean {
    return this.layerVisibility.get(batch.layerId) === false
      || (!!batch.tileId && (this.hiddenTiles.has(batch.tileId)
        || (batch.kind !== 'symbol' && this.hiddenLayers.get(batch.tileId)?.has(batch.layerId) === true)));
  }

  /** Only geometry owned by a held source keeps the predecessor's paint order. */
  retainedStyleOf(batch: DrawBatch | undefined): RetainedSourceStyle | undefined {
    const style = this.retainedStyle;
    if (!style || !batch)
      return undefined;
    const sourceId = batch.sourceId ?? (batch.tileId === undefined
      ? undefined
      : sceneTileSourceId(batch.tileId));
    return sourceId !== undefined && style.retained.has(sourceId)
      ? style
      : undefined;
  }

  /** Backgrounds and live sources use the latest order even when their layer IDs are reused. */
  layerOrderOf(batch: DrawBatch | undefined): ReadonlyMap<string, number> {
    return this.retainedStyleOf(batch)?.layerOrder ?? this.layerOrder;
  }
}

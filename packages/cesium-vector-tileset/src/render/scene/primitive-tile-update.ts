import type { Material, Primitive, PrimitiveCollection } from 'cesium';
import type { RetainedSurface } from './scene-collections';
import type { SceneTileId } from './scene-tile-id';

/**
 * Primitive-track (raster, pattern) resources one publication adds or
 * detaches. Detached primitives may still be in this frame's command list, so
 * Scene destroys them, and their materials, after the frame.
 */
export interface PrimitiveTileUpdate {
  removed: Primitive[];
  added: Primitive[];
  /** Materials own the track's textures and are destroyed with the primitives. */
  removedMaterials: Material[];
  tileId?: SceneTileId;
  parents?: ReadonlyMap<Primitive, PrimitiveCollection>;
  retained?: RetainedSurface;
}

/** Destroys detached primitive-track resources; shared materials appear once per owner. */
export function destroyPrimitiveResources(update: Pick<PrimitiveTileUpdate, 'removed' | 'removedMaterials'>): void {
  for (const primitive of update.removed) {
    if (!primitive.isDestroyed())
      primitive.destroy();
  }
  for (const material of update.removedMaterials) {
    if (!material.isDestroyed())
      material.destroy();
  }
}

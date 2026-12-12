import type { RetainedSurface, SceneCollectionsOptions } from '../../scene/scene-collections';
import type { SceneTileId } from '../../scene/scene-tile-id';
import type { TilePublishResult } from '../../scene/tile-publish-queue';
import { PrimitiveCollection, SceneMode, TextureMagnificationFilter, TextureMinificationFilter } from 'cesium';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mercatorWorld } from '../../../geo/world-coordinate-helper';
import { EvaluationParameters } from '../../../style/evaluation-parameters';
import { RasterStyleLayer } from '../../../style/style-layer/raster-style-layer';
import { Tile } from '../../../tile/tile';
import { OverscaledTileID } from '../../../tile/tile-id';
import { UNBOUNDED_BUDGET } from '../../scene/frame-budget';
import { destroyPrimitiveResources } from '../../scene/primitive-tile-update';
import { collectionGpuBytes } from '../../scene/resource-memory';
import { SceneCollections } from '../../scene/scene-collections';
import { sceneTileId } from '../../scene/scene-tile-id';
import { TileGeneration } from '../../scene/tile-generation';
import { RasterCoverage } from '../raster-coverage';
import { RasterTileRenderer } from '../raster-renderer';

// Raster handoff never reaches the vector or symbol callbacks.
const RASTER_ONLY_SCENE: SceneCollectionsOptions = {
  requestRender: () => {},
  isSymbolPlaced: () => true,
  releaseDrapedCollection: () => {},
  preparePaint: () => true,
  releaseVectorCollection: () => {},
};

const textures = vi.hoisted(() => ({ uploads: [] as Array<{ source: object; texture: { isDestroyed: () => boolean }; destroy: ReturnType<typeof vi.fn> }> }));

vi.mock('cesium', async (importOriginal) => {
  const original = await importOriginal<typeof import('cesium')>();
  const Texture = (original as unknown as { Texture: { prototype: object } }).Texture;
  return {
    ...original,
    Texture: vi.fn(class {
      constructor(options: { source: object; width: number; height: number }) {
        let destroyed = false;
        const destroy = vi.fn(() => {
          destroyed = true;
        });
        // Replace only GL allocation. Native Material still performs its
        // real Texture instanceof/adoption/destruction contract.
        const texture = Object.create(Texture.prototype, {
          _width: { value: options.width },
          _height: { value: options.height },
          copyFrom: {
            value: vi.fn(),
          },
          destroy: { value: destroy },
          isDestroyed: {
            value: () => destroyed,
          },
        });
        textures.uploads.push({ source: options.source, texture, destroy });
        return texture;
      }
    }),
  };
});

beforeEach(() => {
  textures.uploads.length = 0;
  vi.stubGlobal('OffscreenCanvas', class {});
});
afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const layer = new RasterStyleLayer({ id: 'imagery', type: 'raster', source: 'source' }, {});
  layer.recalculate(new EvaluationParameters(12), []);
  const renderer = new RasterTileRenderer();
  renderer.setLayers([layer], new Map([
    [layer.id, 0],
  ]));
  const image = document.createElement('canvas');
  image.width = 128;
  image.height = 64;
  const tileID = new OverscaledTileID(12, 0, 12, 2048, 1362, mercatorWorld);
  return { layer, renderer, image, tileID };
}

const FIRST_TILE = sceneTileId('source', 'first');
const SECOND_TILE = sceneTileId('source', 'second');
const THIRD_TILE = sceneTileId('source', 'third');
const VIDEO_TILE = sceneTileId('source', 'video');

function publishSurface(scene: SceneCollections, tileId: SceneTileId, tileID: OverscaledTileID, retained: RetainedSurface, complete = true): { next: PrimitiveCollection; generation: TileGeneration } {
  const next = new PrimitiveCollection();
  const tile = new Tile(tileID, 512);
  const progress = {
    vector: complete ? 'complete' as const : 'surface' as const,
    pattern: true,
    symbol: true,
  };
  const generation = new TileGeneration(tile, 1, SceneMode.SCENE3D, 1, progress);
  const result: TilePublishResult = {
    tileId,
    sourceId: 'source',
    tileID,
    generationId: 1,
    generation,
    stage: complete ? 'complete' : 'surface',
    progress,
    retainPreviousGeneration: !complete,
    vector: {
      previous: [],
      retired: [],
      added: [next],
      retainedSurfaces: [retained],
    },
    featureIndex: undefined,
  };
  scene.applyPublication(result);
  return { next, generation };
}

describe('raster resource ownership', () => {
  it('keeps the sampled parent alive after its owner retires and releases it only after Native adopts the child sampler', () => {
    const { layer, renderer, image, tileID } = fixture();
    const childID = tileID.children(13)[0];
    const childImage = document.createElement('canvas');
    childImage.width = childImage.height = 64;
    const context = {
      defaultTexture: { width: 1, height: 1 },
    };
    const updateMaterial = (primitive: ReturnType<RasterTileRenderer['addTile']>['added'][number]) => {
      (primitive.appearance.material as typeof primitive.appearance.material & { update: (context: object) => void }).update(context);
    };
    try {
      const parent = renderer.addTile(sceneTileId('source', 'parent'), tileID, image, [layer], layer).added[0];
      const child = renderer.addTile(sceneTileId('source', 'child'), childID, childImage, [layer], layer).added[0];
      vi.spyOn(parent, 'ready', 'get').mockReturnValue(true);
      vi.spyOn(child, 'ready', 'get').mockReturnValue(true);
      const frame = (id: string) => ({
        source: layer,
        fade: id === 'source/child'
          ? {
              opacity: 1,
              mix: 0.5,
              tileOpacity: 0.5,
              parent: tileID,
            }
          : undefined,
      });
      renderer.update(0, false, undefined, frame);
      updateMaterial(parent);
      updateMaterial(child);
      const parentSampler = parent.appearance.material.uniforms.image;
      expect(child.appearance.material.uniforms.parentImage).toBe(parentSampler);
      const parentUploads = textures.uploads.filter(upload => upload.source === image);
      expect(parentUploads).toHaveLength(1);
      destroyPrimitiveResources(renderer.removeTile(sceneTileId('source', 'parent')));
      expect(parentUploads[0].destroy).not.toHaveBeenCalled();
      renderer.update(0, false, undefined, frame);
      expect(child.appearance.material.uniforms.u_mix).toBe(0);
      expect(parentSampler.isDestroyed()).toBe(false);
      updateMaterial(child);
      expect(child.appearance.material.uniforms.parentImage).toBe(child.appearance.material.uniforms.image);
      expect(parentUploads[0].destroy).toHaveBeenCalledOnce();
      expect(child.appearance.material.uniforms.image.isDestroyed()).toBe(false);
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('updates decoded video pixels through the renderer once per shared image/filter, including paused seeks', () => {
    const { layer, renderer, tileID } = fixture();
    const overlay = new RasterStyleLayer({ id: 'overlay', type: 'raster', source: 'source' }, {});
    overlay.recalculate(new EvaluationParameters(12), []);
    renderer.setLayers([layer, overlay]);
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, writable: true },
      videoWidth: { value: 8 },
      videoHeight: { value: 4 },
    });
    try {
      const update = renderer.addTile(VIDEO_TILE, tileID, video, [layer, overlay], layer);
      const copies = update.added.map(primitive => vi.spyOn(primitive.appearance.material as typeof primitive.appearance.material & { copyImage: (image: HTMLVideoElement) => void }, 'copyImage'));
      renderer.update();
      expect(copies.reduce((sum, copy) => sum + copy.mock.calls.length, 0)).toBe(1);
      video.currentTime = 1;
      renderer.update();
      expect(copies.reduce((sum, copy) => sum + copy.mock.calls.length, 0)).toBe(2);
      Object.assign(video, { readyState: 1 });
      renderer.update();
      expect(copies.reduce((sum, copy) => sum + copy.mock.calls.length, 0)).toBe(2);
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('excludes only actual child footprints, regardless of PNG alpha, across mixed descendant depths', () => {
    const parent = new OverscaledTileID(12, 0, 12, 2048, 1362, mercatorWorld);
    const children = parent.children(14);
    const southEastGrandchild = children[3].children(14)[3];
    const coverage = new RasterCoverage();
    expect(coverage.update(parent, [children[0], southEastGrandchild])).toBe(true);
    expect(coverage.source).toMatchObject({ width: 4, height: 4 });
    expect([...coverage.source!.data]).toEqual([
      255,
      255,
      0,
      0,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
    ]);
    expect(coverage.update(parent, [southEastGrandchild, children[0]])).toBe(false);
    expect(coverage.update(parent.scaledTo(11), [southEastGrandchild, children[0]])).toBe(true);
    expect(coverage.source).toMatchObject({ width: 8, height: 8 });
    expect(coverage.update(parent, [])).toBe(true);
    expect(coverage.source).toBeUndefined();
  });

  it('mixes one ready child with its parent while leaving the other parent quadrants visible', () => {
    const { layer, renderer, image, tileID } = fixture();
    const childID = tileID.children(13)[0];
    const childImage = document.createElement('canvas');
    childImage.width = childImage.height = 64;
    try {
      const parent = renderer.addTile(sceneTileId('source', 'parent'), tileID, image, [layer], layer).added[0];
      const child = renderer.addTile(sceneTileId('source', 'child'), childID, childImage, [layer], layer).added[0];
      vi.spyOn(parent, 'ready', 'get').mockReturnValue(true);
      const ready = vi.spyOn(child, 'ready', 'get').mockReturnValue(false);
      const fade = (id: string) => id === 'source/child'
        ? {
            source: layer,
            fade: {
              opacity: 1,
              mix: 0.5,
              tileOpacity: 0.5,
              parent: tileID,
            },
          }
        : {
            source: layer,
            fade: { opacity: 1, mix: 0, tileOpacity: 0.5 },
          };
      renderer.update(0, false, undefined, fade);
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(0);
      ready.mockReturnValue(true);
      renderer.update(0, false, undefined, fade);
      expect(child.appearance.material.uniforms.u_mix).toBe(0.5);
      expect(child.appearance.material.uniforms.u_fade).toBe(1);
      expect(parent.appearance.material.uniforms.u_fade).toBe(1);
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(2);
      expect(child.appearance.material.uniforms.u_parent_scale).toBe(0.5);
      expect(child.appearance.material.uniforms.u_parent_offset).toMatchObject({ x: 0, y: 0.5 });
      // A data fallback or held parent still excludes ready descendants after
      // their crossfade has completed and no fade descriptor pairs them.
      renderer.update(0, false, undefined, () => ({ source: layer }));
      expect(child.appearance.material.uniforms.u_mix).toBe(0);
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(2);
      renderer.update(0, false, undefined, fade);
      renderer.update(0, false, undefined, () => ({
        source: {},
        fade: {
          opacity: 0.25,
          mix: 0.75,
          tileOpacity: 0.25,
          parent: tileID,
        },
      }));
      expect(child.appearance.material.uniforms.u_mix).toBe(0.5);
      expect(child.appearance.material.uniforms.u_fade).toBe(1);
      // An outgoing source retains its complete existing presentation;
      // current-source fade state cannot mutate or bind its generation.
      const removed = renderer.removeTile(sceneTileId('source', 'parent'));
      destroyPrimitiveResources(removed);
      renderer.update(0, false, undefined, fade);
      expect(child.appearance.material.uniforms.u_mix).toBe(0);
      expect(child.appearance.material.uniforms.u_fade).toBe(1);
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('keeps one coverage texture while Cesium skips the material between two masks', () => {
    const { layer, renderer, image, tileID } = fixture();
    const childA = tileID.children(13)[0];
    const childB = tileID.children(13)[1];
    const canvas = () => {
      const value = document.createElement('canvas');
      value.width = value.height = 64;
      return value;
    };
    const context = {
      defaultTexture: { width: 1, height: 1 },
    };
    const updateMaterial = (primitive: ReturnType<RasterTileRenderer['addTile']>['added'][number]) => {
      (primitive.appearance.material as typeof primitive.appearance.material & { update: (context: object) => void }).update(context);
    };
    const maskUploads = () => textures.uploads.filter(upload => 'arrayBufferView' in upload.source);
    try {
      const parent = renderer.addTile(sceneTileId('source', 'parent'), tileID, image, [layer], layer).added[0];
      const a = renderer.addTile(sceneTileId('source', 'a'), childA, canvas(), [layer], layer).added[0];
      vi.spyOn(parent, 'ready', 'get').mockReturnValue(true);
      vi.spyOn(a, 'ready', 'get').mockReturnValue(true);
      renderer.update(0, false, undefined, () => ({ source: layer }));
      updateMaterial(parent);
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(2);
      // A hidden or first-update-queued primitive reaches Cesium's update
      // without ever reaching RasterImageMaterial.update.
      destroyPrimitiveResources(renderer.removeTile(sceneTileId('source', 'a')));
      renderer.update(0, false, undefined, () => ({ source: layer }));
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(0);
      const b = renderer.addTile(sceneTileId('source', 'b'), childB, canvas(), [layer], layer).added[0];
      vi.spyOn(b, 'ready', 'get').mockReturnValue(true);
      renderer.update(0, false, undefined, () => ({ source: layer }));
      expect(parent.appearance.material.uniforms.u_coverage_size).toBe(2);
      updateMaterial(parent);
      expect(maskUploads()).toHaveLength(1);
      expect(maskUploads()[0].destroy).not.toHaveBeenCalled();
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('preserves a ready batch when neighbouring tiles and its texture dimensions change', () => {
    const { layer, renderer, image, tileID } = fixture();
    try {
      const initial = renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true);
      const ready = initial.added[0];
      vi.spyOn(ready, 'ready', 'get').mockReturnValue(true);
      const neighbour = renderer.addTile(SECOND_TILE, tileID, image, [layer], layer, true);
      expect(neighbour.removed).not.toContain(ready);
      expect(renderer.collections.get(layer.id)!.contains(ready)).toBe(true);
      destroyPrimitiveResources(neighbour);
      const third = renderer.addTile(THIRD_TILE, tileID, image, [layer], layer, true);
      destroyPrimitiveResources(third);
      const neighbourOwner = third.added[0];
      vi.spyOn(neighbourOwner, 'ready', 'get').mockReturnValue(true);
      const removing = renderer.removeTile(SECOND_TILE);
      expect(removing.removed).not.toContain(neighbourOwner);
      expect(renderer.collections.get(layer.id)!.contains(neighbourOwner)).toBe(true);
      const appearance = ready.appearance;
      const material = appearance.material;
      image.width *= 2;
      const resized = renderer.update();
      expect(resized.added).toEqual([]);
      expect(resized.removed).toEqual([]);
      expect(resized.textureChanged).toBe(true);
      expect(ready.appearance).toBe(appearance);
      expect(ready.appearance.material).toBe(material);
      expect(renderer.update().textureChanged).toBe(false);
      layer.setPaintProperty('raster-resampling', 'nearest');
      layer.updateTransitions({
        now: 0,
        transition: { duration: 0, delay: 0 },
      });
      layer.recalculate(new EvaluationParameters(12), []);
      const resampled = renderer.update(1);
      expect(resampled.added).toEqual([]);
      expect(resampled.removed).toEqual([]);
      expect(ready.appearance.material).toBe(material);
      expect(material.minificationFilter).toBe(TextureMinificationFilter.NEAREST);
      expect(material.magnificationFilter).toBe(TextureMagnificationFilter.NEAREST);
      const last = renderer.removeTile(THIRD_TILE);
      expect(last.removed).toContain(neighbourOwner);
      destroyPrimitiveResources(last);
      expect(ready.isDestroyed()).toBe(false);
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('migrates every pending tile to a rebuilt shared successor before uploads resume', () => {
    const { layer, renderer, image, tileID } = fixture();
    const root = new PrimitiveCollection({ destroyPrimitives: false });
    const scene = new SceneCollections(root, RASTER_ONLY_SCENE);
    root.add(renderer.collections.get(layer.id)!);
    try {
      destroyPrimitiveResources(renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true));
      destroyPrimitiveResources(renderer.addTile(SECOND_TILE, tileID, image, [layer], layer, true));
      const nextImage = document.createElement('canvas');
      nextImage.width = image.width;
      nextImage.height = image.height;
      const first = renderer.addTile(FIRST_TILE, tileID, nextImage, [layer], layer, true);
      scene.applyRasterUpdate(first);
      const second = renderer.addTile(SECOND_TILE, tileID, nextImage, [layer], layer, true);
      scene.applyRasterUpdate(second);
      scene.flushRemovals();
      expect(first.retained!.visible).toBe(true);
      expect(second.retained!.visible).toBe(true);
      expect(scene.hasPendingReplacement(FIRST_TILE)).toBe(true);
      expect(scene.hasPendingReplacement(SECOND_TILE)).toBe(true);
      // No upload allowance: neither logical tile can complete merely because
      // adding its neighbour replaced the shared Native owner.
      scene.pumpFirstUpdates({ mode: SceneMode.SCENE3D, commandList: [] } as never, { exhausted: true }, undefined, false);
      expect(first.retained!.visible).toBe(true);
      nextImage.width *= 2;
      const resized = renderer.update();
      scene.applyRasterUpdate(resized);
      scene.flushRemovals();
      expect(first.retained!.visible).toBe(true);
      expect(second.retained!.visible).toBe(true);
      const finalOwner = resized.added[0];
      // Model only the external GPU completion boundary; the shared batch,
      // ownership changes and Scene upload/handoff state are real.
      vi.spyOn(finalOwner, 'ready', 'get').mockReturnValue(true);
      vi.spyOn(finalOwner, 'update').mockImplementation(() => {});
      scene.pumpFirstUpdates({ mode: SceneMode.SCENE3D, commandList: [] } as never, UNBOUNDED_BUDGET);
      scene.flushRemovals();
      expect(first.retained!.visible).toBe(false);
      expect(second.retained!.visible).toBe(false);
      expect(scene.hasPendingReplacement(FIRST_TILE)).toBe(false);
      expect(scene.hasPendingReplacement(SECOND_TILE)).toBe(false);
      expect(finalOwner.show).toBe(true);
      expect(scene.pendingFirstUpdateCount).toBe(0);
      // Evicting one logical tile during another shared successor build must
      // cancel that tile alone, without dropping its neighbour's predecessor.
      const lastImage = document.createElement('canvas');
      lastImage.width = nextImage.width;
      lastImage.height = nextImage.height;
      const nextFirst = renderer.addTile(FIRST_TILE, tileID, lastImage, [layer], layer, true);
      scene.applyRasterUpdate(nextFirst);
      const nextSecond = renderer.addTile(SECOND_TILE, tileID, lastImage, [layer], layer, true);
      scene.applyRasterUpdate(nextSecond);
      scene.applyRasterUpdate(renderer.removeTile(FIRST_TILE));
      scene.flushRemovals();
      expect(nextFirst.retained!.visible).toBe(false);
      expect(nextSecond.retained!.visible).toBe(true);
      expect(scene.hasPendingReplacement(FIRST_TILE)).toBe(false);
      expect(scene.hasPendingReplacement(SECOND_TILE)).toBe(true);
    }
    finally {
      scene.clearPendingReplacements();
      scene.flushRemovals();
      destroyPrimitiveResources(renderer.clear());
      root.destroyPrimitives = true;
      root.destroy();
    }
  });

  it('keeps per-layer coverage while a multi-layer tile waits for its successor', () => {
    const { layer, renderer, image, tileID } = fixture();
    const overlay = new RasterStyleLayer({ id: 'overlay', type: 'raster', source: 'source' }, {});
    overlay.recalculate(new EvaluationParameters(12), []);
    renderer.setLayers([layer, overlay], new Map([
      [layer.id, 0],
      [overlay.id, 1],
    ]));
    const root = new PrimitiveCollection({ destroyPrimitives: false });
    const scene = new SceneCollections(root, RASTER_ONLY_SCENE);
    for (const parent of renderer.collections.values())
      root.add(parent);
    try {
      const original = renderer.addTile(FIRST_TILE, tileID, image, [layer, overlay], layer);
      const retained = renderer.takeDisplacedTile(FIRST_TILE, [])!;
      publishSurface(scene, FIRST_TILE, tileID, retained, false);
      const clear = {
        hiddenLayers: new Map<SceneTileId, ReadonlySet<string>>(),
        hiddenSymbols: new Set<SceneTileId>(),
      };
      const covered = {
        ...clear,
        hiddenLayers: new Map([
          [
            FIRST_TILE,
            new Set([layer.id]),
          ],
        ]),
      };
      scene.syncTileVisibility(covered, clear);
      expect(original.added[0].show).toBe(false);
      expect(original.added[1].show).toBe(true);
      scene.syncTileVisibility(clear, covered);
      expect(original.added.every(primitive => primitive.show)).toBe(true);
    }
    finally {
      scene.clearPendingReplacements();
      scene.flushRemovals();
      destroyPrimitiveResources(renderer.clear());
      root.destroyPrimitives = true;
      root.destroy();
    }
  });

  it('releases only a cancelled tile and cleans up the last shared owner at scene teardown', () => {
    const { layer, renderer, image, tileID } = fixture();
    const root = new PrimitiveCollection({ destroyPrimitives: false });
    const scene = new SceneCollections(root, RASTER_ONLY_SCENE);
    root.add(renderer.collections.get(layer.id)!);
    let cancelled: PrimitiveCollection | undefined;
    try {
      destroyPrimitiveResources(renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true));
      const shared = renderer.addTile(SECOND_TILE, tileID, image, [layer], layer, true);
      destroyPrimitiveResources(shared);
      const primitive = shared.added[0];
      const destroy = vi.spyOn(primitive, 'destroy');
      const first = renderer.takeDisplacedTile(FIRST_TILE, [])!;
      const second = renderer.takeDisplacedTile(SECOND_TILE, [])!;
      cancelled = publishSurface(scene, FIRST_TILE, tileID, first, false).next;
      publishSurface(scene, SECOND_TILE, tileID, second, false);
      scene.detach(cancelled);
      expect(scene.flushRemovals()).toBe(true);
      expect(scene.flushRemovals()).toBe(false);
      expect(first.visible).toBe(false);
      expect(second.visible).toBe(true);
      expect(primitive.isDestroyed()).toBe(false);
      expect(destroy).not.toHaveBeenCalled();
      scene.clearPendingReplacements();
      expect(scene.flushRemovals()).toBe(true);
      expect(scene.flushRemovals()).toBe(false);
      expect(primitive.isDestroyed()).toBe(true);
      expect(destroy).toHaveBeenCalledTimes(1);
      let bytes = 0;
      renderer.visitMemoryEntries((_tileId, size) => bytes += size);
      expect(bytes).toBe(0);
    }
    finally {
      scene.clearPendingReplacements();
      scene.flushRemovals();
      destroyPrimitiveResources(renderer.clear());
      if (cancelled && !cancelled.isDestroyed())
        cancelled.destroy();
      root.destroyPrimitives = true;
      root.destroy();
    }
  });

  it('counts a shared batch texture once through displacement, successors and removal', () => {
    const { layer, renderer, image, tileID } = fixture();
    const textureBytes = image.width * image.height * 4;
    const memory = () => {
      let bytes = 0;
      renderer.visitMemoryEntries((_tileId, size, pinned) => {
        expect(pinned).toBe(true);
        bytes += size;
      });
      return bytes;
    };
    const otherTileID = new OverscaledTileID(12, 0, 12, 2049, 1362, mercatorWorld);
    try {
      destroyPrimitiveResources(renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true));
      const singletonBytes = memory();
      const shared = renderer.addTile(SECOND_TILE, otherTileID, image, [layer], layer, true);
      destroyPrimitiveResources(shared);
      expect(renderer.collections.get(layer.id)!.length).toBe(1);
      expect(memory() - collectionGpuBytes(shared.added[0])).toBe(textureBytes);
      const oldBytes = memory();

      // A held old batch counts once alongside its new generation.
      const first = renderer.takeDisplacedTile(FIRST_TILE, [])!;
      const second = renderer.takeDisplacedTile(SECOND_TILE, [])!;
      expect(memory()).toBe(oldBytes);
      const successor = renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true);
      expect(memory()).toBe(oldBytes + singletonBytes);
      first.setVisible(false);
      first.release();
      expect(memory()).toBe(oldBytes + singletonBytes);
      expect(successor.added[0].isDestroyed()).toBe(false);
      second.release();
      expect(memory()).toBe(singletonBytes);
      expect(successor.added[0].isDestroyed()).toBe(false);

      // Removing the tile charged for a batch transfers the texture to the
      // surviving tile rather than dropping or duplicating it.
      destroyPrimitiveResources(renderer.addTile(SECOND_TILE, otherTileID, image, [layer], layer, true));
      destroyPrimitiveResources(renderer.removeTile(FIRST_TILE));
      const surviving = renderer.collections.get(layer.id)!.get(0);
      expect(memory() - collectionGpuBytes(surviving)).toBe(textureBytes);
      destroyPrimitiveResources(renderer.removeTile(SECOND_TILE));
      expect(memory()).toBe(0);
    }
    finally { destroyPrimitiveResources(renderer.clear()); }
  });

  it('hands shared animated tiles to the scene independently and destroys their owner after the last handoff', () => {
    const { layer, renderer, image, tileID } = fixture();
    const root = new PrimitiveCollection({ destroyPrimitives: false });
    const scene = new SceneCollections(root, RASTER_ONLY_SCENE);
    root.add(renderer.collections.get(layer.id)!);
    try {
      destroyPrimitiveResources(renderer.addTile(FIRST_TILE, tileID, image, [layer], layer, true));
      const secondTileID = new OverscaledTileID(12, 0, 12, 2049, 1362, mercatorWorld);
      const shared = renderer.addTile(SECOND_TILE, secondTileID, image, [layer], layer, true);
      destroyPrimitiveResources(shared);
      const primitive = shared.added[0];
      const destroy = vi.spyOn(primitive, 'destroy');
      const destroyMaterial = vi.spyOn(primitive.appearance.material, 'destroy');
      const first = renderer.takeDisplacedTile(FIRST_TILE, []);
      const second = renderer.takeDisplacedTile(SECOND_TILE, []);
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      const parent = renderer.collections.get(layer.id)!;
      destroyPrimitiveResources(renderer.setLayers([], new Map([
        [layer.id, 0],
      ])));
      const firstNext = publishSurface(scene, FIRST_TILE, tileID, first!);
      const secondNext = publishSurface(scene, SECOND_TILE, secondTileID, second!, false);
      const hasHeldCoverage = (tileId: SceneTileId) => scene.someDrawableCollection(tileId, 'vector', () => false, owner => owner === primitive);
      expect(hasHeldCoverage(FIRST_TILE)).toBe(true);
      expect(hasHeldCoverage(SECOND_TILE)).toBe(true);
      // Give only the first successor its readiness turn. The second remains
      // queued, so the old texture and its second tile must remain drawable.
      scene.pumpFirstUpdates({ mode: SceneMode.SCENE3D, commandList: [] } as never, UNBOUNDED_BUDGET);
      scene.flushRemovals();
      expect(firstNext.next.show).toBe(true);
      expect(secondNext.next.show).toBe(false);
      expect(primitive.show).toBe(true);
      expect(first!.visible).toBe(false);
      expect(second!.visible).toBe(true);
      expect(hasHeldCoverage(FIRST_TILE)).toBe(false);
      expect(hasHeldCoverage(SECOND_TILE)).toBe(true);
      expect(primitive.isDestroyed()).toBe(false);
      expect(renderer.collectUnusedLayerCollections()).toEqual([]);
      expect(destroy).not.toHaveBeenCalled();
      secondNext.generation.publication.vector = 'complete';
      scene.finishReplacements();
      scene.flushRemovals();
      expect(primitive.isDestroyed()).toBe(true);
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(destroyMaterial).toHaveBeenCalledTimes(1);
      expect(renderer.collectUnusedLayerCollections()).toEqual([parent]);
      expect(renderer.collections.size).toBe(0);
    }
    finally {
      scene.clearPendingReplacements();
      scene.flushRemovals();
      destroyPrimitiveResources(renderer.clear());
      root.destroyPrimitives = true;
      root.destroy();
    }
  });
});

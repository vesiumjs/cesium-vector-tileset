import type { MapProjection, Occluder } from 'cesium';
import type { OverscaledTileID } from '../../tile/tile-id';
import type { GlobeLike, TerrainHeightRange } from './globe-covering';
import type { CameraFrameSnapshot, CoveringCache, CoveringSource, CoveringTilePyramid, RenderCovering, RenderFrameState, RenderZoom } from './render-frame';
import type { SourceTileLod } from './source-tile-lod';
import { BoundingSphere, Cartesian4, Intersect, OrientedBoundingBox, Rectangle, SceneMode } from 'cesium';
import { BoundedLRUCache } from '../../tile/tile-cache';
import { compareTileId } from '../../tile/tile-id';
import { TilePyramid } from '../../tile/tile-pyramid';
import { terrainDisplacement, tileBoundingSphere, tileRectangle } from '../geometry/tile-bounding-sphere';
import { globeVisibleTileIDs } from './globe-covering';
import { cameraPoseForFrame, captureCameraForFrame, planarCoveringForFrame, sourceTileLodForFrame, zoomForFrame } from './render-frame';

const flatHeights = { minimumHeight: 0, maximumHeight: 0 };

// A surface tile can temporarily lack height bounds while Cesium searches
// its ancestors. NaN must not invalidate the covering on every idle frame.
function renderedHeights(region?: TerrainHeightRange): TerrainHeightRange {
  return region && Number.isFinite(region.minimumHeight) && Number.isFinite(region.maximumHeight)
    ? region
    : flatHeights;
}

function sphereVisible(sphere: BoundingSphere, frame: RenderFrameState): boolean {
  return frame.cullingVolume!.computeVisibility(sphere) !== Intersect.OUTSIDE
    && (frame.mode !== SceneMode.SCENE3D || !frame.occluder || !sphere.isOccluded(frame.occluder as Occluder));
}

interface CoveringScene {
  globe?: GlobeLike;
  mode?: SceneMode;
  _frameState?: RenderFrameState;
  preRender?: { addEventListener: (listener: () => void) => () => void };
  postRender?: { addEventListener: (listener: () => void) => () => void };
  isVisible?: (cullingVolume: unknown, command: unknown, occluder?: unknown) => boolean;
}

interface GlobeCoveringCacheEntry {
  source: CoveringSource;
  sourceType?: string;
  maxZoom?: number;
  tileSize?: number;
  reparseOverscaled?: boolean;
  overscale: number;
  pose?: object;
  zoom: RenderZoom;
  revision: number;
  // Retained IDs can outlive both desired zoom and observed Globe changes.
  // Only actual primary sampling establishes these inputs; loaded extras do not.
  primaryZoom?: number;
  primaryRevision?: number;
  primaryLod?: SourceTileLod;
  minZoom: number;
  supplementalPose?: object;
  deferred: boolean;
  loadedTileIds?: readonly OverscaledTileID[];
  primaryTileIds: readonly OverscaledTileID[];
  tileIds: OverscaledTileID[];
  covering: RenderCovering;
}

function sameTileIDs(a: readonly OverscaledTileID[], b: readonly OverscaledTileID[]): boolean {
  return a.length === b.length && a.every((tile, index) => tile.key === b[index].key);
}

function loadedChildCovering(ancestor: OverscaledTileID, loaded: readonly OverscaledTileID[], lod: SourceTileLod): OverscaledTileID[] | undefined {
  const candidates = loaded.filter(id => id.isChildOf(ancestor) && lod.allows(id));
  candidates.sort((a, b) => a.canonical.z - b.canonical.z || a.overscaledZ - b.overscaledZ);
  const children: OverscaledTileID[] = [];
  for (const id of candidates) {
    if (!children.some(child => id.canonical.equals(child.canonical) || id.canonical.isChildOf(child.canonical)))
      children.push(id);
  }
  // Canonical footprints are dyadic. Count each branch once, including
  // mixed depths and overscaled generations sharing a canonical footprint.
  const coverage = children.reduce((area, id) => area + 4 ** (ancestor.canonical.z - id.canonical.z), 0);
  return coverage === 1
    ? children
    : undefined;
}

/** Observes the complete 2D camera and rendered 3D globe for source coverage. */
export class SceneTileCovering {
  private _scene?: CoveringScene;

  private _mode?: SceneMode;

  private _globeReady = false;

  private _removePreRender?: () => void;

  private _removePostRender?: () => void;

  private _cameraFrame?: CameraFrameSnapshot;

  private _cameraPose?: object;

  private _observedCamera?: object;

  private _supplemented = false;

  private _deferredCovering = false;

  private _deferredPyramids = new Set<CoveringTilePyramid & Pick<TilePyramid, 'getLoadedTileIDs'>>();

  private _observedGlobe?: GlobeLike;

  private _observedTiles = new Map<string, TerrainHeightRange>();

  private _visibleHeights: TerrainHeightRange = flatHeights;

  private _supplementBounds = new WeakMap<OverscaledTileID, OrientedBoundingBox>();

  private readonly _displacement = new Cartesian4();

  private readonly _raisedBounds = new BoundingSphere();

  private _renderedGlobe: GlobeLike = {
    _surface: { _tilesToRender: [] },
  };

  private _revision = 0;

  private _cameraCoverings: CoveringCache = new WeakMap();

  private _globeCoverings = new WeakMap<object, GlobeCoveringCacheEntry>();

  // Covering reconstructs IDs on camera changes. World copies and
  // overscaled IDs share one ECEF footprint within the same grid.
  private _tileBounds = new WeakMap<OverscaledTileID['canonical']['world'], BoundedLRUCache<string, BoundingSphere>>();

  private _projectedTileBounds = new WeakMap<MapProjection, WeakMap<OverscaledTileID, BoundingSphere>>();

  private readonly _requestRender: () => void;

  constructor(requestRender: () => void) {
    this._requestRender = requestRender;
  }

  get scene(): CoveringScene | undefined {
    return this._scene;
  }

  get cameraFrame(): CameraFrameSnapshot | undefined {
    return this._cameraFrame;
  }

  observe(scene: CoveringScene | undefined): void {
    if (scene !== this._scene) {
      this._removePreRender?.();
      this._removePostRender?.();
      this._scene = scene;
      this._mode = scene?.mode;
      this._globeReady = false;
      this._cameraFrame = undefined;
      this._cameraPose = undefined;
      this._observedCamera = undefined;
      this._supplemented = false;
      this._deferredCovering = false;
      this._deferredPyramids.clear();
      this._cameraCoverings = new WeakMap();
      this._removePreRender = scene?.preRender?.addEventListener(() => {
        if (this._mode !== scene.mode) {
          this._mode = scene.mode;
          this._globeReady = false;
          this._globeCoverings = new WeakMap();
          this._observedCamera = undefined;
          this._supplemented = false;
          this._deferredCovering = false;
          this._deferredPyramids.clear();
        }
        const frame = scene._frameState;
        this._cameraPose = frame
          ? cameraPoseForFrame(frame, this._cameraCoverings, scene.mode)
          : undefined;
        this._cameraFrame = frame && scene.mode !== undefined
          ? captureCameraForFrame(frame, this._cameraCoverings, scene.mode)
          : undefined;
      });
      this._removePostRender = scene?.postRender?.addEventListener(() => {
        if (scene.mode === this._mode && (scene.mode === SceneMode.SCENE3D || scene.mode === SceneMode.COLUMBUS_VIEW)) {
          const frame = scene._frameState;
          this._cameraPose = frame
            ? cameraPoseForFrame(frame, this._cameraCoverings, scene.mode)
            : this._cameraPose;
          const becameReady = !this._globeReady;
          const deferred = this._deferredCovering;
          this._deferredCovering = false;
          const pending = this._deferredPyramids.size
            ? [...this._deferredPyramids]
            : undefined;
          this._deferredPyramids.clear();
          const changed = this._captureGlobe();
          this._globeReady = true;
          let coveringChanged = false;
          if (frame && pending) {
            // Globe.render has now completed this camera's surface selection.
            // Sample with its paired LOD and clipping state before another
            // moving frame can replace the camera. Retain only source caches;
            // publication and tile requests still happen in primitive.update.
            for (const pyramid of pending) {
              const cached = this._globeCoverings.get(pyramid);
              if (!cached)
                continue;
              const previous = cached.tileIds;
              const covering = this.covering(pyramid, frame, cached.overscale);
              coveringChanged ||= Boolean(covering && covering.idealTileIDs !== previous);
            }
          }
          if (becameReady || changed || deferred || coveringChanged)
            this._requestRender();
        }
      });
      this._globeCoverings = new WeakMap();
      if (scene?.mode === SceneMode.SCENE3D || scene?.mode === SceneMode.COLUMBUS_VIEW) {
        this._captureGlobe();
        this._globeReady = true;
      }
    }
  }

  covering(tilePyramid: CoveringTilePyramid & Pick<TilePyramid, 'getLoadedTileIDs'>, frameState: RenderFrameState, overscale: number): RenderCovering | undefined {
    if (!this._scene) {
      return undefined;
    }
    if (frameState.mode === SceneMode.SCENE2D) {
      if (frameState.frameNumber !== undefined && (this._cameraFrame?.frameNumber !== frameState.frameNumber || this._cameraFrame.mode !== SceneMode.SCENE2D)) {
        this._requestRender();
        return undefined;
      }
      return planarCoveringForFrame(tilePyramid, frameState, this._cameraCoverings, overscale);
    }
    // A new surface mode must complete Globe.render before its selection can
    // replace the retained source coverage, including a return to the same 3D mode.
    if (!this._globeReady || frameState.mode !== this._mode) {
      return undefined;
    }
    const zoom = zoomForFrame(tilePyramid, frameState, this._cameraCoverings, overscale);
    if (!zoom) {
      return undefined;
    }
    const source = tilePyramid.getSource();
    const lod = sourceTileLodForFrame(tilePyramid, frameState, this._cameraCoverings, overscale)!;
    const minZoom = source.minzoom ?? 0;
    this._cameraPose = cameraPoseForFrame(frameState, this._cameraCoverings);
    const loaded = frameState.mode === SceneMode.SCENE3D
      && this._scene.globe && this._scene.globe.show !== false
      && frameState.cullingVolume
      ? tilePyramid.getLoadedTileIDs(
          Math.max(minZoom, zoom.zoom - TilePyramid.maxUnderzooming),
          zoom.zoom + TilePyramid.maxOverzooming,
        )
      : undefined;
    const supplementalPose = loaded && this._cameraPose !== this._observedCamera
      ? this._cameraPose
      : undefined;
    const cached = this._globeCoverings.get(tilePyramid);
    const sameSource = cached?.source === source && cached.minZoom === minZoom
      && cached.sourceType === source.type && cached.maxZoom === source.maxzoom
      && cached.tileSize === source.tileSize && cached.overscale === overscale && cached.reparseOverscaled === source.reparseOverscaled;
    // Until Globe.render completes the current pose, keep its preceding
    // authorized source IDs. Reusing an old LOD with the new frustum would
    // refine a tilted horizon at the nadir level. postRender refreshes this
    // source with the complete current pose, including during continuous motion.
    const deferred = Boolean(cached && sameSource && this._scene.globe?.show !== false
      && this._cameraPose !== this._observedCamera);
    let tileIds = cached?.tileIds;
    let primaryTileIds = cached?.primaryTileIds;
    let primaryZoom = cached?.primaryZoom;
    let primaryRevision = cached?.primaryRevision;
    let primaryLod = cached?.primaryLod;
    if (!cached || !sameSource || cached.revision !== this._revision || cached.zoom.zoom !== zoom.zoom
      || cached.pose !== this._cameraPose || cached.supplementalPose !== supplementalPose
      || cached.deferred !== deferred || cached.loadedTileIds !== loaded) {
      const retained = deferred;
      primaryTileIds = retained
        ? cached!.primaryTileIds
        : globeVisibleTileIDs(
            this._renderedGlobe,
            tilePyramid.world,
            minZoom,
            zoom.zoom,
            lod,
            frameState.cullingVolume
              ? (id, heights) => this._isVisible(id, frameState, heights)
              : undefined,
          );
      // Retain only Globe-authorized requests across unconfirmed poses.
      // Loaded refinements are rechecked below, never promoted into requests.
      const selected = primaryTileIds.slice();
      if (!retained) {
        primaryZoom = zoom.zoom;
        primaryRevision = this._revision;
        primaryLod = lod;
      }
      if (loaded) {
        // A retained coarse owner masks its descendants by whole layer.
        // Replace it only with a complete loaded footprint: partial cached
        // branches cannot retire that owner without leaving a coverage hole.
        // Camera confirmation does not undo this complete hierarchy handoff.
        for (let index = selected.length - 1; index >= 0; index--) {
          const ancestor = selected[index];
          if (!this._isVisible(ancestor, frameState))
            continue;
          const children = loadedChildCovering(ancestor, loaded, lod);
          if (!children || !children.some(id => this._isVisible(id, frameState)))
            continue;
          selected.splice(index, 1);
          for (const child of children) {
            if (!selected.some(id => id.equals(child)))
              selected.push(child);
          }
          this._supplemented = true;
        }
      }
      if (supplementalPose && loaded) {
        // Cesium updates primitives before Globe.render selects terrain for
        // this camera. Reuse loaded source data for the newly exposed view;
        // actual terrain remains the authority for fresh tile requests.
        for (const id of loaded) {
          if (!lod.allows(id))
            continue;
          if (selected.some(tile => tile.equals(id) || id.isChildOf(tile) || tile.isChildOf(id))) {
            continue;
          }
          if (this._isVisible(id, frameState) && this._intersectsView(id, frameState)) {
            selected.push(id);
            this._supplemented = true;
          }
        }
      }
      selected.sort(compareTileId);
      tileIds = cached && sameTileIDs(cached.tileIds, selected)
        ? cached.tileIds
        : selected;
    }
    // A new pose alone needs no confirmation frame when the primary IDs
    // already sampled this Globe at its desired source zoom. Unknown or
    // stale sampling and loaded extras still owe a frame; Globe changes
    // independently wake through postRender's capture.
    if (deferred)
      this._deferredPyramids.add(tilePyramid);
    if (deferred && (primaryZoom !== zoom.zoom || primaryRevision !== this._revision || !primaryLod?.sameSelection(lod) || this._supplemented))
      this._deferredCovering = true;
    if (sameSource && cached?.zoom === zoom && cached.tileIds === tileIds) {
      cached.revision = this._revision;
      cached.primaryZoom = primaryZoom;
      cached.primaryRevision = primaryRevision;
      cached.primaryLod = primaryLod;
      cached.supplementalPose = supplementalPose;
      cached.deferred = deferred;
      cached.loadedTileIds = loaded;
      cached.primaryTileIds = primaryTileIds!;
      cached.pose = this._cameraPose;
      return cached.covering;
    }
    const covering = { ...zoom, idealTileIDs: tileIds! };
    this._globeCoverings.set(tilePyramid, {
      source,
      sourceType: source.type,
      maxZoom: source.maxzoom,
      tileSize: source.tileSize,
      reparseOverscaled: source.reparseOverscaled,
      overscale,
      pose: this._cameraPose,
      zoom,
      revision: this._revision,
      primaryZoom,
      primaryRevision,
      primaryLod,
      minZoom,
      supplementalPose,
      deferred,
      loadedTileIds: loaded,
      primaryTileIds: primaryTileIds!,
      tileIds: tileIds!,
      covering,
    });
    return covering;
  }

  // Only provisional gap fillers pass here. A sphere for a low-angle
  // ground footprint can reach kilometres above the highest terrain,
  // repeatedly pulling cold cached tiles into the publish queue. Keep
  // the Globe selection and complete parent/child substitutions intact.
  private _intersectsView(id: OverscaledTileID, frame: RenderFrameState): boolean {
    const { world, z, x, y } = id.canonical;
    if (z < 2 || !world.separable || x === 0 || x === 2 ** z - 1 || y === 0 || y === world.rows(z) - 1)
      return true;
    let box = this._supplementBounds.get(id);
    if (!box) {
      const rect = tileRectangle(id);
      const { minimumHeight, maximumHeight } = this._visibleHeights;
      // Include a border around the source footprint for edge geometry.
      const longitudeMargin = Rectangle.computeWidth(rect) / 16;
      const latitudeMargin = Rectangle.computeHeight(rect) / 16;
      const padded = new Rectangle(rect.west - longitudeMargin, rect.south - latitudeMargin, rect.east + longitudeMargin, rect.north + latitudeMargin);
      box = OrientedBoundingBox.fromRectangle(padded, minimumHeight, maximumHeight);
      this._supplementBounds.set(id, box);
    }
    return frame.cullingVolume!.computeVisibility(box) !== Intersect.OUTSIDE;
  }

  private _isVisible(id: OverscaledTileID, frameState: RenderFrameState, heights = this._visibleHeights): boolean {
    if (frameState.mode === SceneMode.COLUMBUS_VIEW) {
      const projection = frameState.mapProjection ?? frameState.camera._scene?.mapProjection;
      if (!projection)
        return false;
      let bounds = this._projectedTileBounds.get(projection);
      if (!bounds) {
        bounds = new WeakMap();
        this._projectedTileBounds.set(projection, bounds);
      }
      let projected = bounds.get(id);
      if (!projected) {
        // Native's projected rectangle encloses the actual ground footprint.
        // Projecting an ECEF sphere instead includes its empty volume and can
        // put coarse tile bounds millions of metres above/below the CV plane.
        projected = BoundingSphere.fromRectangleWithHeights2D(tileRectangle(id), projection, 0, 0);
        const { x, y, z } = projected.center;
        projected.center.x = z;
        projected.center.y = x;
        projected.center.z = y;
        bounds.set(id, projected);
      }
      return sphereVisible(projected, frameState);
    }
    const { world, key } = id.canonical;
    let bounds = this._tileBounds.get(world);
    if (!bounds)
      this._tileBounds.set(world, bounds = new BoundedLRUCache(1024));
    let sphere = bounds.get(key);
    if (!sphere) {
      sphere = tileBoundingSphere(id);
      bounds.set(key, sphere);
    }
    // A tile below the frustum on the ellipsoid can cover the foreground
    // on a mountain. Test the two footprints separately so the empty space
    // between them does not authorize additional source requests.
    if (sphereVisible(sphere, frameState))
      return true;
    if (heights.minimumHeight === 0 && heights.maximumHeight === 0)
      return false;
    const delta = terrainDisplacement(sphere, heights.minimumHeight, heights.maximumHeight, this._displacement);
    const raised = this._raisedBounds;
    raised.center.x = sphere.center.x + delta.x;
    raised.center.y = sphere.center.y + delta.y;
    raised.center.z = sphere.center.z + delta.z;
    raised.radius = sphere.radius + delta.w;
    return sphereVisible(raised, frameState);
  }

  destroy(): void {
    this._removePreRender?.();
    this._removePreRender = undefined;
    this._removePostRender?.();
    this._removePostRender = undefined;
    this._scene = undefined;
    this._mode = undefined;
    this._globeReady = false;
    this._cameraFrame = undefined;
    this._cameraPose = undefined;
    this._observedCamera = undefined;
    this._supplemented = false;
    this._deferredCovering = false;
    this._deferredPyramids.clear();
    this._cameraCoverings = new WeakMap();
    this._observedGlobe = undefined;
    this._observedTiles.clear();
    this._renderedGlobe = {
      _surface: { _tilesToRender: [] },
    };
    this._globeCoverings = new WeakMap();
    this._tileBounds = new WeakMap();
    this._supplementBounds = new WeakMap();
    this._projectedTileBounds = new WeakMap();
  }

  private _captureGlobe(): boolean {
    const globe = this._scene?.globe;
    const tiles = globe && globe.show !== false
      ? globe._surface._tilesToRender
      : [];
    const previous = this._observedTiles;
    const cameraChanged = this._cameraPose !== this._observedCamera;
    this._observedCamera = this._cameraPose;
    const supplemented = this._supplemented;
    this._supplemented = false;
    if (globe === this._observedGlobe && tiles.length === previous.size
      && tiles.every((tile) => {
        const last = previous.get(`${tile.level}/${tile.x}/${tile.y}`);
        const region = renderedHeights(tile.data?.tileBoundingRegion);
        return last && last.minimumHeight === region.minimumHeight && last.maximumHeight === region.maximumHeight;
      })) {
      return cameraChanged && supplemented;
    }
    this._observedGlobe = globe;
    previous.clear();
    let minimumHeight = 0;
    let maximumHeight = 0;
    const snapshot = tiles.map((tile) => {
      // Cesium mutates this region in place as a mesh refines or vertical
      // exaggeration changes, even when the quadtree IDs stay the same.
      const region = renderedHeights(tile.data?.tileBoundingRegion);
      const heights = { minimumHeight: region.minimumHeight, maximumHeight: region.maximumHeight };
      previous.set(`${tile.level}/${tile.x}/${tile.y}`, heights);
      minimumHeight = Math.min(minimumHeight, heights.minimumHeight);
      maximumHeight = Math.max(maximumHeight, heights.maximumHeight);
      return Object.freeze({
        level: tile.level,
        x: tile.x,
        y: tile.y,
        rectangle: Object.freeze({ ...tile.rectangle }),
        data: { tileBoundingRegion: heights },
      });
    });
    // Loaded fallback tiles have no single terrain rectangle to test against.
    if (minimumHeight !== this._visibleHeights.minimumHeight || maximumHeight !== this._visibleHeights.maximumHeight)
      this._supplementBounds = new WeakMap();
    this._visibleHeights = { minimumHeight, maximumHeight };
    this._renderedGlobe = Object.freeze({
      _surface: Object.freeze({
        _tilesToRender: Object.freeze(snapshot),
      }),
    });
    this._revision++;
    return true;
  }
}

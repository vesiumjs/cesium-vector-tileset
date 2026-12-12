import type { Bucket } from '../../data/bucket';
import type { StyleLayer } from '../../style/style-layer';
import type { DashMaterial } from '../line/dash-material';
import type { LineBuildState } from '../line/line-renderer';
import type { FeaturePicking } from '../scene/feature-picking';
import type { Budget } from '../scene/frame-budget';
import type { SceneTileId } from '../scene/scene-tile-id';
import type { ExtrusionLighting } from './extrusion-geometry';
import type { ExtrusionPrimitive } from './extrusion-primitive';
import type { ExtrusionBuildState } from './vector-tile-builder';
import type { VectorCollection, VectorTileRecord } from './vector-tile-renderer';
import {
  BlendOption,
  BufferPolygon,
  BufferPolygonCollection,
  BufferPolygonMaterial,
  Color,
  ColorGeometryInstanceAttribute,
  PrimitiveCollection,
  SceneMode,
  ShowGeometryInstanceAttribute,
} from 'cesium';
import { CircleBucket, FillBucket, FillExtrusionBucket } from '../../data/bucket-runtime';
import { samePaintZoom } from '../../style/render-transition';
import { CircleCollection } from '../circle/circle-collection';
import { fillCameraPaintOwners } from '../geometry/fill-camera-paint';
import { beginLineBuild, canResumeLineBuild, canUpdateLinePaint, captureUniformLinePaint, commitLineBuild, discardLineBuild, stepLineBuild, updateLinePaint, updateUniformLinePaint } from '../line/line-renderer';
import { drawBatchForOwner } from '../scene/draw-batch';
import { UNBOUNDED_BUDGET } from '../scene/frame-budget';
import { deferredExtrusionLayers } from './extrusion-primitive';
import { constantValue, fillStyleForFeature, layerFor, paintRevision } from './feature-attributes';
import { beginExtrusionBuild, bufferPolygonFeatureIndices, discardExtrusionBuild, finishExtrusionBuild, stepExtrusionBuild } from './vector-tile-builder';

const colorValue = new Uint8Array(4);
const showValue = new Uint8Array(1);

/** Fill paint uses a zoom-step cache; line and circle paint follow continuous zoom. */
const PAINT_ZOOM_STEP = 1 / 8;

/**
 * Constant and source surface paints keep one key across camera zooms;
 * zoom-dependent surfaces use a quantized step index. Integer keys compare
 * exactly, so float noise in
 * the derived camera zoom can never split a step.
 */
function paintZoomKey(zoom: number, zoomDependent: boolean): number {
  return zoomDependent === true
    ? Math.round(zoom / PAINT_ZOOM_STEP)
    : 0;
}

export interface VectorCollectionReplacement {
  tileId: SceneTileId;
  old: VectorCollection;
  replacement: VectorCollection;
}

export interface VectorPaintPreparation {
  replacements: VectorCollectionReplacement[];
  /** False while current line geometry is still being built. */
  ready: boolean;
}

export interface VectorPaintFrame {
  zoom: number;
  /** Undefined until the first camera update supplies a bearing. */
  bearing: number | undefined;
  /** Identifies one StyleEvaluation.evaluate shared by update and upload preparation. */
  evaluationId: number;
  force: boolean;
  styleRevision: number;
  /** Layers with running transitions; undefined forces every layer. */
  transitionLayerIds: ReadonlySet<string> | undefined;
  pixelRatio: number;
  lightRevision: number;
  /** Absent for synchronous refreshes that must finish in one call. */
  budget?: Budget;
}

interface PaintCacheEntry {
  zoomBucket: number;
  styleRevision: number;
  paintRevisions: readonly number[];
}

interface ExtrusionCacheEntry {
  zoomBucket: number;
  paintRevisions: readonly number[];
  lightRevision: number;
}

export interface VectorPaintState {
  buckets: readonly Bucket[];
  frozen: boolean;
  lastEvaluationId?: number;
  lastZoom?: number;
  lastStyleRevision?: number;
  lastPaintRevisions?: readonly number[];
  lastPixelRatio?: number;
  lastLightRevision?: number;
  extrusionZoomDependent: boolean;
  surfaceZoomDependent: boolean;
  zoomDependentPaint: boolean;
  styleCache?: PaintCacheEntry;
  extrusionCache?: ExtrusionCacheEntry;
  lineCache?: PaintCacheEntry;
  lineBuild?: LineBuildState;
  /** Extrusion rebuild in progress, replacing `source` once complete. */
  extrusionBuild?: {
    state: ExtrusionBuildState;
    source: PrimitiveCollection;
    cache: ExtrusionCacheEntry;
  };
}

/** Release unfinished paint rebuilds; their collections never entered the scene. */
export function discardPaintBuilds(paint: VectorPaintState): void {
  if (paint.lineBuild)
    discardLineBuild(paint.lineBuild);
  paint.lineBuild = undefined;
  if (paint.extrusionBuild)
    discardExtrusionBuild(paint.extrusionBuild.state);
  paint.extrusionBuild = undefined;
}

interface VectorPaintSeed {
  buckets: readonly Bucket[];
  paintRevisions: readonly number[];
  styleZoom: number;
  styleRevision?: number;
  lightRevision?: number;
  pixelRatio: number;
  standard: boolean;
}

/** Seed the paint state from the values already evaluated during tile construction. */
export function createVectorPaintState(seed: VectorPaintSeed): VectorPaintState {
  const { buckets, paintRevisions, styleZoom, styleRevision, lightRevision, pixelRatio, standard } = seed;
  const zoomDependentPaint = hasZoomDependentPaint(buckets);
  const extrusionZoomDependent = hasZoomDependentExtrusionPaint(buckets);
  const surfaceZoomDependent = hasZoomDependentSurfacePaint(buckets);
  const seeded = styleRevision !== undefined && !standard;
  return {
    buckets,
    frozen: false,
    zoomDependentPaint,
    extrusionZoomDependent,
    surfaceZoomDependent,
    styleCache: seeded
      ? {
          zoomBucket: paintZoomKey(styleZoom, surfaceZoomDependent),
          styleRevision,
          paintRevisions,
        }
      : undefined,
    extrusionCache: styleRevision !== undefined && lightRevision !== undefined
      ? {
          zoomBucket: extrusionZoomDependent
            ? Math.floor(styleZoom)
            : 0,
          paintRevisions,
          lightRevision,
        }
      : undefined,
    lineCache: styleRevision !== undefined
      ? {
          zoomBucket: Math.floor(styleZoom),
          styleRevision,
          paintRevisions,
        }
      : undefined,
    lastZoom: seeded ? styleZoom : undefined,
    lastStyleRevision: seeded ? styleRevision : undefined,
    lastPaintRevisions: seeded ? paintRevisions : undefined,
    lastPixelRatio: seeded ? pixelRatio : undefined,
    lastLightRevision: seeded ? lightRevision : undefined,
  };
}

interface VectorPaintOptions {
  picking: FeaturePicking;
  records: () => Iterable<[SceneTileId, VectorTileRecord]>;
  lighting: () => ExtrusionLighting | undefined;
  dashMaterial?: DashMaterial;
  replace: (
    tileId: SceneTileId,
    kind: string,
    old: VectorCollection,
    replacement: VectorCollection,
    replacements: VectorCollectionReplacement[],
  ) => void;
}

export type VectorCameraPaintSnapshot = ReadonlyMap<VectorCollection, (zoom: number, bearing?: number) => void>;

/** Evaluates paint and rebuilds affected geometry; the store applies ownership changes. */
export class VectorPaintUpdater {
  private readonly _options: VectorPaintOptions;

  private _lastZoom = -Infinity;

  private _lastStyleRevision = -1;

  private _lastPixelRatio = -1;

  private _lastLightRevision = -1;

  private _dirty = true;

  private _polygonMaterial?: BufferPolygonMaterial;

  private readonly _heldCameraPaint = new Map<VectorCollection, { update: (zoom: number, bearing?: number) => void; zoom?: number; bearing?: number }>();
  needsContinuation = false;

  constructor(options: VectorPaintOptions) {
    this._options = options;
  }

  /** A restored or newly committed tile must enter the next paint walk. */
  invalidate(): void {
    this._dirty = true;
  }

  /** Capture before mutation; buckets are bindings to mutable live StyleLayers. */
  captureLivePaint(): VectorCameraPaintSnapshot {
    const snapshot = new Map<VectorCollection, (zoom: number, bearing?: number) => void>();
    for (const [, record] of this._options.records()) {
      if (record.paint.frozen)
        continue;
      const lines = record.collections.get('lines');
      if (lines instanceof PrimitiveCollection)
        snapshot.set(lines, captureUniformLinePaint(lines, record.buckets));
      const extrusions = record.collections.get('extrusions');
      if (extrusions instanceof PrimitiveCollection) {
        const updates: Array<(zoom: number, bearing?: number) => void> = [];
        for (let index = 0; index < extrusions.length; index++) {
          const primitive = extrusions.get(index) as ExtrusionPrimitive;
          const layerId = drawBatchForOwner(primitive)!.layerId;
          const bucket = record.buckets[layerId] as FillExtrusionBucket;
          updates.push(primitive.captureCameraPaint(bucket, layerId));
        }
        snapshot.set(extrusions, (zoom, bearing) => {
          for (const update of updates) update(zoom, bearing);
        });
      }
      for (const collection of record.collections.values()) {
        const fillOwners = fillCameraPaintOwners.get(collection);
        if (fillOwners?.length) {
          const updates: Array<(zoom: number, bearing?: number) => void> = [];
          const previous = snapshot.get(collection);
          if (previous)
            updates.push(previous);
          for (const { layerId, paint } of fillOwners) {
            const bucket = record.buckets[layerId];
            if (bucket instanceof FillBucket)
              updates.push(paint.captureCameraPaint(layerFor(bucket, layerId)));
          }
          if (updates.length) {
            snapshot.set(collection, (zoom, bearing) => {
              for (const update of updates) update(zoom, bearing);
            });
          }
        }
        if (!(collection instanceof CircleCollection))
          continue;
        const bucket = record.buckets[collection.layerId];
        if (!(bucket instanceof CircleBucket))
          continue;
        const paint = collection.captureCameraPaint(bucket);
        if (paint)
          snapshot.set(collection, paint);
      }
    }
    return snapshot;
  }

  /** Held generations preserve schema and feature paint while camera paint stays live. */
  freezeExisting(snapshot = this.captureLivePaint()): void {
    for (const [collection, update] of snapshot) {
      if (!this._heldCameraPaint.has(collection))
        this._heldCameraPaint.set(collection, { update });
    }
    for (const [, record] of this._options.records()) {
      record.paint.frozen = true;
      discardPaintBuilds(record.paint);
    }
  }

  clearHeldPaint(): void {
    this._heldCameraPaint.clear();
  }

  /** Mandatory camera paint does not consume or complete deferred feature work. */
  updateLivePaint(frame: VectorPaintFrame): void {
    // Surface publication can delete the renderer record while SceneCollections
    // still draws its old owner. Ownership ends with collection destruction.
    for (const [collection, paint] of this._heldCameraPaint) {
      if (collection.isDestroyed()) {
        this._heldCameraPaint.delete(collection);
      }
      else if (paint.zoom !== frame.zoom || paint.bearing !== frame.bearing) {
        paint.update(frame.zoom, frame.bearing);
        paint.zoom = frame.zoom;
        paint.bearing = frame.bearing;
      }
    }
    for (const [, record] of this._options.records()) {
      if (record.paint.frozen) {
        continue;
      }
      this._updateExtrusionCameraPaint(record, frame);
      this._updateFillCameraPaint(record, frame);
      const lines = record.collections.get('lines');
      if (lines instanceof PrimitiveCollection) {
        updateUniformLinePaint(lines, record.buckets, frame.zoom);
      }
      for (const collection of record.collections.values()) {
        if (!(collection instanceof CircleCollection))
          continue;
        const bucket = record.buckets[collection.layerId];
        if (bucket instanceof CircleBucket) {
          collection.updatePolicy(bucket, frame.pixelRatio);
          collection.updateCamera(frame.zoom, frame.bearing);
        }
      }
    }
  }

  /**
   * Refresh paint values on already-created Buffer primitives. Geometry stays
   * in the collection, so continuous zoom expressions do not force a full ECEF
   * conversion on every frame.
   *
   * Line width and color update through a live uniform or per-instance
   * attribute. Their centerlines survive camera zoom changes.
   *
   * Returns collections whose baked geometry or line layout had to be rebuilt.
   * The caller retires the old scene owner and adds its replacement.
   */
  update(frame: VectorPaintFrame): VectorCollectionReplacement[] {
    const {
      zoom,
      force,
      styleRevision,
      pixelRatio,
      lightRevision,
      budget,
    } = frame;
    this.needsContinuation = false;
    if (!this._dirty && !force
      && samePaintZoom(this._lastZoom, zoom)
      && this._lastStyleRevision === styleRevision
      && this._lastPixelRatio === pixelRatio
      && this._lastLightRevision === lightRevision) {
      return [];
    }
    const replacements: Array<{ tileId: SceneTileId; old: VectorCollection; replacement: VectorCollection }> = [];
    const buildFrame = budget
      ? frame
      : { ...frame, budget: UNBOUNDED_BUDGET };
    for (const [tileId, record] of this._options.records()) {
      if (!this._updateRecord(tileId, record, buildFrame, replacements, budget)) {
        this.needsContinuation = true;
        break;
      }
    }
    if (this.needsContinuation) {
      this._dirty = true;
    }
    else {
      this._lastZoom = zoom;
      this._lastStyleRevision = styleRevision;
      this._lastPixelRatio = pixelRatio;
      this._lastLightRevision = lightRevision;
      this._dirty = false;
    }
    return replacements;
  }

  /** Refresh one restored owner before its collections can re-enter the scene. */
  refresh(tileId: SceneTileId, record: VectorTileRecord, frame: VectorPaintFrame): VectorPaintPreparation {
    const replacements: VectorCollectionReplacement[] = [];
    const ready = this._updateRecord(tileId, record, frame, replacements);
    if (!ready) {
      this.needsContinuation = true;
      this.invalidate();
    }
    return { replacements, ready };
  }

  private _updateFillCameraPaint(record: VectorTileRecord, frame: VectorPaintFrame): void {
    for (const collection of record.collections.values()) {
      const owners = fillCameraPaintOwners.get(collection);
      if (!owners)
        continue;
      for (const { layerId, paint } of owners) {
        const bucket = record.buckets[layerId];
        if (bucket instanceof FillBucket)
          paint.updateCameraPaint(layerFor(bucket, layerId), frame.zoom, frame.bearing);
      }
    }
  }

  private _updateRecord(tileId: SceneTileId, record: VectorTileRecord, frame: VectorPaintFrame, replacements: VectorCollectionReplacement[], budget?: Budget): boolean {
    const {
      zoom,
      force,
      styleRevision,
      transitionLayerIds,
      pixelRatio,
      lightRevision,
    } = frame;
    if (record.paint.frozen) {
      return true;
    }
    this._updateExtrusionCameraPaint(record, frame);
    this._updateFillCameraPaint(record, frame);
    for (const collection of record.collections.values()) {
      if (!(collection instanceof CircleCollection))
        continue;
      const bucket = record.buckets[collection.layerId];
      if (bucket instanceof CircleBucket) {
        collection.updatePolicy(bucket, pixelRatio);
        collection.updateCamera(zoom, frame.bearing);
      }
    }
    const styleChanged = record.paint.lastStyleRevision !== styleRevision;
    const zoomChanged = record.paint.lastZoom !== zoom;
    const paintChanged = !samePaintRevisions(record);
    // Line strips use Cesium's pixel-ratio uniform in every mode.
    const pixelRatioChanged = record.paint.lastPixelRatio !== pixelRatio;
    // Extrusion light uniforms change without a style revision
    // (setLight, light transitions).
    const lightChanged = record.paint.lastLightRevision !== lightRevision;
    const inputsChanged = styleChanged || zoomChanged || paintChanged || pixelRatioChanged || lightChanged;
    const alreadyEvaluated = record.paint.lastEvaluationId === frame.evaluationId;
    const forceRecord = force
      && !(alreadyEvaluated && !inputsChanged)
      && (!transitionLayerIds || record.layerIds.some(layerId => transitionLayerIds.has(layerId)));
    const pendingBuild = !!record.paint.lineBuild || !!record.paint.extrusionBuild;
    const unchanged = !pendingBuild && !forceRecord && !inputsChanged;
    if (unchanged) {
      record.paint.lastEvaluationId = frame.evaluationId;
      return true;
    }
    // A zoom change cannot affect source-data or truly constant paint
    // values. Do not walk every feature just because Style recalculated its
    // zoom. A style mutation or feature-state update still takes the normal
    // path; constant paints with zoom (camera) expressions take the walk.
    if (!forceRecord && zoomChanged && !styleChanged && !paintChanged && !pixelRatioChanged && !lightChanged
      && !record.paint.zoomDependentPaint && !pendingBuild) {
      record.paint.lastZoom = zoom;
      record.paint.lastEvaluationId = frame.evaluationId;
      return true;
    }
    // The Scene grants one cooperative unit to its selected stage. Consume
    // it once at record admission, and retain that admission if validation
    // spends the short allowance before the existing line build can resume.
    const minimumProgress = (budget ?? frame.budget)?.takeMinimumProgress?.() ?? false;
    if (pendingBuild && (!frame.budget || frame.budget.exhausted) && !minimumProgress) {
      return false;
    }
    // Upload preparation can already have refreshed this record. Only spend
    // the budget on remaining feature work; cheap cache checks must finish so
    // an exhausted frame does not keep a ready source replacement pending.
    if (budget?.exhausted && !minimumProgress) {
      return false;
    }
    // A style mutation can change which paints are zoom-dependent; refresh
    // the flags once this record can take its remaining feature work.
    if (styleChanged) {
      record.paint.zoomDependentPaint = hasZoomDependentPaint(record.paint.buckets);
      record.paint.extrusionZoomDependent = hasZoomDependentExtrusionPaint(record.paint.buckets);
      record.paint.surfaceZoomDependent = hasZoomDependentSurfacePaint(record.paint.buckets);
    }
    const paintRevisions = paintChanged
      ? record.paint.buckets.map(paintRevision)
      : record.paint.lastPaintRevisions!;
    const zoomBucket = Math.floor(zoom);
    // Native owners retain their applied paint across frames. The cache
    // records the inputs applied to those owners: the zoom key, the style
    // revision, and the paint revisions. Transition frames (forceRecord)
    // re-evaluate because transitioning paints change continuously.
    //
    // Zoom-dependent paints use a finer key: their values
    // interpolate with the camera zoom (ProgramConfiguration applies the
    // interpolation factor every frame), so a whole-bucket key would freeze
    // them for the bucket and make widths/colors step. They key on a
    // quantized zoom step instead: fine enough to keep the interpolation
    // looking continuous (see PAINT_ZOOM_STEP), coarse enough that the cache
    // survives the frames inside one step - which matters because a miss
    // re-evaluates every feature of the record.
    const styleCacheZoom = paintZoomKey(zoom, record.paint.surfaceZoomDependent);
    const styleCache = record.paint.styleCache;
    const styleCacheValid = styleCache !== undefined
      && styleCache.zoomBucket === styleCacheZoom
      && styleCache.styleRevision === styleRevision
      && sameRevisions(styleCache.paintRevisions, paintRevisions);
    const useStyleCache = !forceRecord && styleCacheValid;
    // Line paint follows continuous zoom independently of the style cache;
    // retaining an applied polygon color must not freeze a line uniform.
    const lineCache = record.paint.lineCache;
    const lineCacheValid = lineCache !== undefined
      && lineCache.styleRevision === styleRevision
      && lineCache.zoomBucket === zoomBucket
      && sameRevisions(lineCache.paintRevisions, paintRevisions);
    const dash = this._options.dashMaterial
      ? { material: this._options.dashMaterial, rows: record.dashRows }
      : undefined;
    const lines = record.collections.get('lines');
    if (lines instanceof PrimitiveCollection) {
      // Once admitted, validation and at least one feature form a progress
      // unit. Validation spending the deadline cannot strand every frame.
      const canBuild = frame.budget !== undefined && (!frame.budget.exhausted || minimumProgress);
      if ((!lineCacheValid || record.paint.lineBuild) && !canUpdateLinePaint(lines, record.buckets, dash)) {
        if (!canBuild) {
          return false;
        }
        if (!record.paint.lineBuild || !canResumeLineBuild(record.paint.lineBuild)) {
          if (record.paint.lineBuild)
            discardLineBuild(record.paint.lineBuild);
          record.paint.lineBuild = beginLineBuild(record.linePrimitives, record.buckets, tileId, record.tileID, zoom, record.mode !== SceneMode.SCENE3D, dash, this._options.picking, record.featureIndex);
        }
        const build = record.paint.lineBuild;
        build.zoom = zoom;
        if (!stepLineBuild(build, frame.budget!)) {
          return false;
        }
        const replacement = commitLineBuild(build) ?? new PrimitiveCollection();
        // Paint may have changed while geometry was built across frames.
        // Apply one current evaluation to every new instance before upload.
        updateLinePaint(replacement, record.buckets, zoom, true);
        record.paint.lineBuild = undefined;
        this._options.replace(tileId, 'lines', lines, replacement, replacements);
        record.paint.lineCache = { zoomBucket, styleRevision, paintRevisions };
      }
      else if (record.paint.lineBuild || !lineCacheValid || styleChanged || paintChanged || zoomChanged || forceRecord) {
        // A style reverting to the old layout cancels an unfinished rebuild.
        // Restored geometry must receive current paint before it draws.
        // A material-only revision needs no asynchronous scene handoff.
        const refresh = !!record.paint.lineBuild || !lineCacheValid || styleChanged || paintChanged;
        if (record.paint.lineBuild)
          discardLineBuild(record.paint.lineBuild);
        record.paint.lineBuild = undefined;
        updateLinePaint(lines, record.buckets, zoom, refresh || forceRecord, refresh ? undefined : transitionLayerIds);
        record.paint.lineCache = { zoomBucket, styleRevision, paintRevisions };
      }
    }
    if (!styleCacheValid) {
      record.paint.styleCache = {
        zoomBucket: styleCacheZoom,
        styleRevision,
        paintRevisions,
      };
    }
    if (record.standard) {
      if (!useStyleCache) {
        updateStandardRenderEntries(record, zoom);
      }
    }
    else {
      if (!useStyleCache) {
        const polygonMaterial = this._polygonMaterial ??= new BufferPolygonMaterial();
        // Native wrappers retain their collection and its CPU buffers after get().
        // Reuse them within this walk without keeping an evicted owner alive.
        const polygon = new BufferPolygon();
        for (const collection of record.collections.values()) {
          if (!(collection instanceof BufferPolygonCollection)) {
            continue;
          }
          const layerId = drawBatchForOwner(collection)!.layerId;
          const bucket = record.buckets[layerId];
          if (!(bucket instanceof FillBucket))
            throw new TypeError(`Missing fill bucket ${layerId}`);
          const features = bufferPolygonFeatureIndices.get(collection);
          if (!features || features.length !== collection.primitiveCount)
            throw new Error(`Fill collection ${layerId} is missing its paint feature ordinals`);
          let opaque = true;
          for (let index = 0; index < collection.primitiveCount; index++) {
            collection.get(index, polygon);
            const style = fillStyleForFeature(bucket, features[index], layerId, zoom);
            const currentMaterial = polygon.getMaterial(polygonMaterial);
            opaque &&= style.color.alpha >= 1;
            if (!samePackedColor(currentMaterial.color, style.color)) {
              Color.clone(style.color, currentMaterial.color);
              polygon.setMaterial(currentMaterial);
            }
            const show = style.color.alpha > 0;
            if (polygon.show !== show) {
              polygon.show = show;
            }
          }
          collection.blendOption = opaque ? BlendOption.OPAQUE : BlendOption.TRANSLUCENT;
        }
      }
    }
    for (const collection of record.collections.values()) {
      if (!(collection instanceof CircleCollection))
        continue;
      const bucket = record.buckets[collection.layerId];
      if (bucket instanceof CircleBucket && (forceRecord || styleChanged || paintChanged || pixelRatioChanged
        || (zoomChanged && collection.needsZoomPaint(bucket)))) {
        collection.updatePaint(bucket, zoom);
      }
    }
    if (!this._refreshExtrusions(
      tileId,
      record,
      zoom,
      zoomBucket,
      paintRevisions,
      lightRevision,
      replacements,
      frame.budget ?? UNBOUNDED_BUDGET,
    )) {
      return false;
    }
    record.paint.lastEvaluationId = frame.evaluationId;
    record.paint.lastZoom = zoom;
    record.paint.lastStyleRevision = styleRevision;
    record.paint.lastPaintRevisions = paintRevisions;
    record.paint.lastPixelRatio = pixelRatio;
    record.paint.lastLightRevision = lightRevision;

    return true;
  }

  private _updateExtrusionCameraPaint(record: VectorTileRecord, frame: VectorPaintFrame): void {
    const extrusions = record.collections.get('extrusions');
    if (!(extrusions instanceof PrimitiveCollection))
      return;
    for (let index = 0; index < extrusions.length; index++) {
      const primitive = extrusions.get(index) as ExtrusionPrimitive;
      const layerId = drawBatchForOwner(primitive)!.layerId;
      primitive.updateCameraPaint(record.buckets[layerId] as FillExtrusionBucket, layerId, frame.zoom, frame.bearing);
    }
  }

  /**
   * Apply extrusion paint through Native attributes and uniforms, rebuilding
   * only changed height/base or a layer's deferred first upload. Validate its
   * own revisions even when surface paint is cached. A rebuild extracts every
   * building of the tile, so it advances on the frame budget and returns
   * false until its replacement collection is complete.
   */
  private _refreshExtrusions(
    tileId: SceneTileId,
    record: VectorTileRecord,
    zoom: number,
    zoomBucket: number,
    paintRevisions: readonly number[],
    lightRevision: number,
    replacements: Array<{ tileId: SceneTileId; old: VectorCollection; replacement: VectorCollection }>,
    budget: Budget,
  ): boolean {
    const extrusions = record.collections.get('extrusions');
    if (!(extrusions instanceof PrimitiveCollection)) {
      return true;
    }
    // A pending rebuild continues while it still replaces the current owner.
    // Heights that change meanwhile (a running transition) are validated
    // against the finished owner, so the build is not restarted every frame.
    let build = record.paint.extrusionBuild;
    if (build && build.source !== extrusions) {
      discardExtrusionBuild(build.state);
      build = record.paint.extrusionBuild = undefined;
    }
    if (!build) {
      // Only zoom-dependent extrusion paint needs a zoom bucket. Constant
      // buildings keep their applied paint across unrelated camera changes.
      const extrusionZoomBucket = record.paint.extrusionZoomDependent ? zoomBucket : 0;
      const extrusionCache = record.paint.extrusionCache;
      let paintChanged = extrusionCache === undefined || extrusionCache.zoomBucket !== extrusionZoomBucket;
      if (!paintChanged) {
        for (let index = 0; index < record.paint.buckets.length; index++) {
          if (record.paint.buckets[index] instanceof FillExtrusionBucket
            && extrusionCache!.paintRevisions[index] !== paintRevisions[index]) {
            paintChanged = true;
            break;
          }
        }
      }
      const lightChanged = extrusionCache?.lightRevision !== lightRevision;
      if (!paintChanged && !lightChanged) {
        return true;
      }
      const lighting = this._options.lighting();
      // An initially invisible layer deferred extraction. Its first visible
      // paint needs geometry once; subsequent paint keeps that Native owner.
      let rebuild = paintChanged && (deferredExtrusionLayers.get(extrusions) ?? [])
        .some(layerId => constantValue(layerFor(record.buckets[layerId], layerId), 'fill-extrusion-opacity') !== 0);
      for (let index = 0; index < extrusions.length; index++) {
        const primitive = extrusions.get(index) as ExtrusionPrimitive;
        if (paintChanged) {
          const layerId = drawBatchForOwner(primitive)!.layerId;
          if (!primitive.updatePaint(record.buckets[layerId] as FillExtrusionBucket, layerId, zoom)) {
            rebuild = true;
            break;
          }
        }
        if (lightChanged) {
          primitive.setLighting(lighting);
        }
      }
      const cache = {
        zoomBucket: extrusionZoomBucket,
        paintRevisions,
        lightRevision,
      };
      if (!rebuild) {
        record.paint.extrusionCache = cache;
        return true;
      }
      build = record.paint.extrusionBuild = {
        state: beginExtrusionBuild(record.buckets, record.tileID, tileId, zoom, lighting, undefined, this._options.picking, record.featureIndex),
        source: extrusions,
        cache,
      };
    }
    if (!stepExtrusionBuild(build.state, budget))
      return false;
    record.paint.extrusionBuild = undefined;
    const replacement = finishExtrusionBuild(build.state) ?? new PrimitiveCollection();
    this._options.replace(tileId, 'extrusions', extrusions, replacement, replacements);
    record.paint.extrusionCache = build.cache;
    return true;
  }
}

function packedColorByte(value: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value)
    ? value
    : 0));
  return clamped === 1
    ? 255
    : Math.floor(clamped * 256);
}

function samePackedColor(a: Color | undefined, b: Color): boolean {
  return !!a
    && packedColorByte(a.red) === packedColorByte(b.red)
    && packedColorByte(a.green) === packedColorByte(b.green)
    && packedColorByte(a.blue) === packedColorByte(b.blue)
    && packedColorByte(a.alpha) === packedColorByte(b.alpha);
}

/**
 * A constant paint fed by a zoom (camera) expression changes value on every
 * zoom frame because Style.recalculate re-evaluates the expression at the
 * continuous camera zoom. Such paints are invisible to
 * ProgramConfiguration.hasCompositeProperties() (they produce uniform, not
 * vertex, binders), so the zoom walk must be kept alive for their layers too.
 */
function layerHasZoomDependentConstantPaint(layer: StyleLayer): boolean {
  // `_values` inherits every property's default from its prototype.
  for (const property in layer._transitionablePaint._values) {
    if (layer.paintExpressionKind(property) === 'camera')
      return true;
  }
  return false;
}

function hasZoomDependentPaint(buckets: readonly Bucket[]): boolean {
  return buckets.some(bucketHasZoomDependentPaint);
}

function hasZoomDependentSurfacePaint(buckets: readonly Bucket[]): boolean {
  return buckets.some(bucket => bucket instanceof FillBucket && bucketHasZoomDependentPaint(bucket));
}

function bucketHasZoomDependentPaint(bucket: Bucket): boolean {
  const configurations = (bucket as unknown as {
    programConfigurations?: { hasCompositeProperties?: () => boolean };
  }).programConfigurations;
  if (configurations?.hasCompositeProperties?.() ?? false) {
    return true;
  }
  return bucket.layers.some(layerHasZoomDependentConstantPaint);
}

/**
 * Whether the tile's extrusion paints depend on zoom. Extrusion geometry and
 * lighting are baked per feature, so a zoom-dependent extrusion paint needs a
 * zoom-bucket key; a constant one (Liberty's height/base/color are all
 * source-driven) must not rebuild when an unrelated zoom-dependent layer -
 * a road width ramp, a label size - moves the record's own zoom flag.
 */
function hasZoomDependentExtrusionPaint(buckets: readonly Bucket[]): boolean {
  return buckets.some(bucket => bucket instanceof FillExtrusionBucket && bucketHasZoomDependentPaint(bucket));
}

function samePaintRevisions(record: VectorTileRecord): boolean {
  const previous = record.paint.lastPaintRevisions;
  const buckets = record.paint.buckets;
  if (!previous || previous.length !== buckets.length) {
    return false;
  }
  for (let index = 0; index < buckets.length; index++) {
    if (previous[index] !== paintRevision(buckets[index])) {
      return false;
    }
  }
  return true;
}

function sameRevisions(a: readonly number[] | undefined, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function updateStandardRenderEntries(record: VectorTileRecord, zoom: number): void {
  const standard = record.standard;
  if (!standard) {
    return;
  }
  for (const entry of standard.polygons) {
    const { layerId, featureIndex } = entry;
    const bucket = record.buckets[layerId];
    if (!(bucket instanceof FillBucket)) {
      continue;
    }
    const style = fillStyleForFeature(bucket, featureIndex, layerId, zoom);
    const rgba = style.color.toRgba();
    const show = style.color.alpha > 0;
    if (entry.rgba !== rgba || entry.show !== show) {
      const attributes = entry.primitive.getGeometryInstanceAttributes(entry.id);
      if (!attributes) {
        throw new Error(`Missing Cesium geometry instance ${layerId}/${featureIndex}`);
      }
      if (entry.rgba !== rgba) {
        attributes.color = ColorGeometryInstanceAttribute.toValue(style.color, colorValue);
        entry.rgba = rgba;
      }
      if (entry.show !== show) {
        attributes.show = ShowGeometryInstanceAttribute.toValue(show, showValue);
        entry.show = show;
      }
    }
  }
}

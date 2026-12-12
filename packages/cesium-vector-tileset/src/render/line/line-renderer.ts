import type {
  Primitive,
} from 'cesium';
import type { Bucket } from '../../data/bucket';
import type { FeatureIndex } from '../../data/feature-index';
import type { PreparedLineGeometry } from '../../data/projected-geometry';
import type { DashRow } from '../../source/worker-source';
import type { StyleLayer } from '../../style/style-layer';
import type { FillStyleLayer } from '../../style/style-layer/fill-style-layer';
import type { LineStyleLayer } from '../../style/style-layer/line-style-layer';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { DrawBatch, LinePaintUniforms } from '../scene/draw-batch';
import type { Budget } from '../scene/frame-budget';
import type { LineFeatureStyle } from '../vector/feature-attributes';
import type { DashMaterial } from './dash-material';
import type { FrozenLineCameraPaint } from './frozen-line-paint';
import type { LineFamilyLayer } from './line-family';
import type { LineGeometryOptions } from './line-geometry';
import {
  Color as CesiumColor,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryInstance,
  GeometryInstanceAttribute,
  PrimitiveCollection,
  PrimitiveType,
  ShowGeometryInstanceAttribute,
} from 'cesium';
import { ContextLimits } from '../../cesium-internals';
import { FillBucket, LineBucket } from '../../data/bucket-runtime';
import { fillCameraPaintOwners } from '../geometry/fill-camera-paint';
import { FillGeometryPrimitive } from '../geometry/fill-geometry-primitive';
import { geometryBoundingSphere } from '../geometry/geometry-bounds';
import { GeometryPrimitive } from '../geometry/geometry-primitive';
import { lineInputs } from '../geometry/line-input';
import { isPatternStyleLayer } from '../pattern/pattern-layer';
import { registerDrawBatch, registerLinePaint } from '../scene/draw-batch';
import { FeaturePicking } from '../scene/feature-picking';
import { MAX_LINE_INSTANCES } from '../scene/frame-budget';
import { constantValue, fillStyleForFeature, hasExplicitFillOutline, layerFor, lineStyleForFeature } from '../vector/feature-attributes';
import { dashRowsForFeature } from './dash-material';
import { freezeLineCameraPaint, freezeLineFeaturePaint } from './frozen-line-paint';
import { lineAppearanceForMode } from './line-appearance-mode';
import { DashLineAppearance, FillOutlineAppearance, LineAAAppearance } from './line-appearances';
import { LineFamilyChunk, linePaintUniforms, updateLineUniforms } from './line-family';
import { LineGeometryCache, lineLayoutKey } from './line-geometry';
import { lineGroundScale } from './line-ground-scale';
import { LineTileClip } from './line-tile-clip';
import { restorePreparedLineGeometry } from './prepared-line-geometry';

/** A line pattern takes precedence over its dash array. */
function isDashStyleLayer(layer: StyleLayer): layer is LineStyleLayer {
  if (layer.type !== 'line' || isPatternStyleLayer(layer)) {
    return false;
  }
  const paint = layer.serialize().paint as Record<string, unknown> | undefined;
  return paint?.['line-dasharray'] != null;
}

/**
 * One line (a line layer feature or a fill outline ring) to render.
 * The positions are the ECEF centerline. Width and color change without
 * rebuilding it in either scene mode.
 */
export interface LinePrimitiveSource {
  layerId: string;
  featureIndex: number;
  positions: Float64Array;
  /** Canonical tile coordinates, paired with each ECEF source point. */
  tilePositions: Float64Array;
  prepared?: PreparedLineGeometry;
}

export type LinePrimitiveSourceList = LinePrimitiveSource[];

export type { LineFeatureStyle } from '../vector/feature-attributes';

function lineFeatureStyle(bucket: Bucket, featureIndex: number, layerId: string, zoom: number): LineFeatureStyle {
  if (bucket instanceof LineBucket) {
    return lineStyleForFeature(bucket, featureIndex, layerId, zoom);
  }
  if (bucket instanceof FillBucket) {
    const style = fillStyleForFeature(bucket, featureIndex, layerId, zoom);
    return {
      color: style.outlineColor,
      widthPx: style.outlineWidthPx,
      gapWidthPx: 0,
      offsetPx: 0,
      blurPx: 0,
    };
  }
  throw new TypeError(`linePrimitives reference a non-line bucket for layer ${layerId}`);
}

export interface LineDashResources {
  material: DashMaterial;
  rows?: Record<string, DashRow>;
}

function lineGeometryOptions(bucket: Bucket | undefined, layerId: string, featureIndex: number, dash: LineDashResources | undefined, dashed: boolean, resolveRows: typeof dashRowsForFeature): LineGeometryOptions | undefined {
  if (!(bucket instanceof LineBucket) && !(bucket instanceof FillBucket))
    return undefined;
  const joinCap = bucket instanceof LineBucket
    ? bucket.featureLineJoinCaps[featureIndex] ?? bucket.lineJoinCap
    : {
        join: 'miter',
        cap: 'butt',
        miterLimit: 2,
        roundLimit: 1.05,
      };
  if (bucket instanceof LineBucket && dashed) {
    if (!dash)
      throw new Error('A line atlas is required to render dash layers');
    const rows = resolveRows(bucket, featureIndex, layerId, dash.rows, dash.material.atlas);
    if (!rows)
      return undefined;
    return {
      ...joinCap,
      widthPx: 255,
      dashFrom: rows.from,
      dashTo: rows.to,
    };
  }
  return {
    ...joinCap,
    widthPx: bucket instanceof LineBucket
      ? 255
      : 1,
  };
}

function lineGeometryKey(bucket: Bucket | undefined, layerId: string, featureIndex: number, dash: LineDashResources | undefined, dashed: boolean, resolveRows: typeof dashRowsForFeature): string {
  const options = lineGeometryOptions(bucket, layerId, featureIndex, dash, dashed, resolveRows);
  return options
    ? lineLayoutKey(options)
    : 'omitted';
}

function lineLayout(bucket: Bucket | undefined, featureIndex: number): Pick<LineGeometryOptions, 'join' | 'cap' | 'miterLimit' | 'roundLimit'> | undefined {
  return bucket instanceof LineBucket
    ? bucket.featureLineJoinCaps[featureIndex] ?? bucket.lineJoinCap
    : undefined;
}

/**
 * Resumable point and instance line build. A layer keeps its own geometry instances
 * through commit; merging different style layers would lose painter order.
 *
 * Instances always share the translucent appearance: the fragment shader's
 * edge-coverage ramp rides in the alpha channel, and Cesium's opaque pass
 * ignores alpha (blending disabled), so an opaque appearance would drop the
 * antialiasing and leave hard, jagged edges on every line.
 */
export interface LineBuildState {
  picking: FeaturePicking;
  featureIndex?: FeatureIndex;
  clip: LineTileClip;
  geometryCache?: LineGeometryCache;
  byLayer: Array<{
    layerId: string;
    sources: LinePrimitiveSource[];
    paintMode: 'uniform' | 'instance';
    zoomDependent: boolean;
    familyRoot?: string;
    instancePaint?: Map<number, LineFeatureStyle>;
    instanceCameraPaint?: Map<number, FrozenLineCameraPaint>;
    dash: boolean;
    geometryInputs: Array<{ positions: Float64Array; tilePositions: Float64Array; key: string; featureIndex: number; layout?: Pick<LineGeometryOptions, 'join' | 'cap' | 'miterLimit' | 'roundLimit'> }>;
    instances?: GeometryInstance[];
    maximumMiterLimit?: number;
    outlineInstances?: GeometryInstance[];
  }>;
  buckets: { [layerId: string]: Bucket };
  tileId: string;
  generationId: number;
  zoom: number;
  planar: boolean;
  dash?: LineDashResources;
  layerIndex: number;
  sourceIndex: number;
  iterator?: Generator<void>;
  collection?: PrimitiveCollection;
  complete: boolean;
}

export function beginLineBuild(
  sources: LinePrimitiveSourceList,
  buckets: { [layerId: string]: Bucket },
  tileId: string,
  tileID: CanonicalTileID | OverscaledTileID,
  generationId: number,
  zoom: number,
  planar = false,
  dash?: LineDashResources,
  picking = new FeaturePicking(),
  featureIndex?: FeatureIndex,
): LineBuildState {
  const state: LineBuildState = {
    picking,
    featureIndex,
    clip: new LineTileClip(tileID),
    geometryCache: new LineGeometryCache(tileID),
    byLayer: [],
    buckets,
    tileId,
    generationId,
    zoom,
    planar,
    dash,
    layerIndex: 0,
    sourceIndex: 0,
    complete: false,
  };
  state.iterator = compileLineBuild(state, sources);
  return state;
}

function* compileLineBuild(state: LineBuildState, sources: LinePrimitiveSourceList): Generator<void> {
  // Grouping and input snapshots are cheap; bound their work without reading
  // the frame clock per road. Geometry below keeps its own point quanta.
  const bookkeepingQuantum = 32;
  let pendingWork = 0;
  const byLayer = new Map<string, LinePrimitiveSource[]>();
  for (const source of sources) {
    const list = byLayer.get(source.layerId);
    if (list)
      list.push(source);
    else byLayer.set(source.layerId, [source]);
    if (++pendingWork === bookkeepingQuantum) {
      pendingWork = 0;
      yield;
    }
  }
  if (pendingWork) {
    pendingWork = 0;
    yield;
  }
  const families = new Map<LineBucket, string[]>();
  for (const layerId of byLayer.keys()) {
    const bucket = state.buckets[layerId];
    if (bucket instanceof LineBucket && !isDashStyleLayer(layerFor(bucket, layerId))) {
      const members = families.get(bucket);
      if (members)
        members.push(layerId);
      else families.set(bucket, [layerId]);
    }
    if (++pendingWork === bookkeepingQuantum) {
      pendingWork = 0;
      yield;
    }
  }
  if (pendingWork) {
    pendingWork = 0;
    yield;
  }
  for (const [layerId, layerSources] of byLayer) {
    const bucket = state.buckets[layerId];
    const dashed = bucket instanceof LineBucket && isDashStyleLayer(layerFor(bucket, layerId));
    const family = bucket instanceof LineBucket
      ? families.get(bucket)
      : undefined;
    const layer: LineBuildState['byLayer'][number] = {
      layerId,
      sources: layerSources,
      dash: dashed,
      geometryInputs: [],
      paintMode: linePaintMode(bucket, layerId),
      zoomDependent: linePaintUsesZoom(bucket, layerId),
      familyRoot: family && family.length > 1
        ? family[0]
        : undefined,
    };
    state.byLayer.push(layer);
    for (const source of layerSources) {
      // Replay layers have no separate construction GeometryInstances. Keep
      // their committed paint within this budgeted, bounded build scan so a
      // frozen family can upload before any live style evaluation is allowed.
      if (layer.familyRoot && layer.paintMode === 'instance') {
        layer.instancePaint ??= new Map();
        if (!layer.instancePaint.has(source.featureIndex)) {
          layer.instancePaint.set(source.featureIndex, lineFeatureStyle(bucket, source.featureIndex, layerId, state.zoom));
          layer.instanceCameraPaint ??= new Map();
          layer.instanceCameraPaint.set(source.featureIndex, freezeLineFeaturePaint(bucket as LineBucket, layerId, [source.featureIndex]).get(source.featureIndex)!);
        }
      }
      const layout = lineLayout(bucket, source.featureIndex);
      layer.geometryInputs.push({
        positions: source.positions,
        tilePositions: source.tilePositions,
        featureIndex: source.featureIndex,
        layout: layout
          ? { ...layout }
          : undefined,
        key: lineGeometryKey(bucket, layerId, source.featureIndex, state.dash, dashed, dashRowsForFeature),
      });
      if (++pendingWork === bookkeepingQuantum) {
        pendingWork = 0;
        yield;
      }
    }
    if (pendingWork) {
      pendingWork = 0;
      yield;
    }
  }
  while (state.layerIndex < state.byLayer.length) {
    const layer = state.byLayer[state.layerIndex];
    if (!layer.familyRoot || layer.familyRoot === layer.layerId) {
      const { layerId } = layer;
      const bucket = state.buckets[layerId];
      for (; state.sourceIndex < layer.sources.length; state.sourceIndex++) {
        const source = layer.sources[state.sourceIndex];
        if (bucket instanceof FillBucket) {
          layer.outlineInstances ??= [];
          yield* appendFillOutlineInstances(layer.outlineInstances, source, bucket, state.tileId, state.generationId, layerId, state.zoom, state.picking, state.featureIndex);
        }
        else {
          layer.instances ??= [];
          const miterLimit = yield* appendLineLayerInstances(layer.instances, source, bucket, state.tileId, state.generationId, layerId, state.zoom, state.planar, layer.paintMode, state.geometryCache!, state.dash, layer.dash, layer.instanceCameraPaint ??= new Map(), state.picking, state.featureIndex);
          if (miterLimit !== undefined)
            layer.maximumMiterLimit = Math.max(layer.maximumMiterLimit ?? 0, miterLimit);
        }
        yield;
      }
    }
    state.layerIndex++;
    state.sourceIndex = 0;
    yield;
  }
  yield* assembleLineCollection(state);
}

/** Advance at least one small work unit even when the budget is already spent. */
export function stepLineBuild(state: LineBuildState, budget: Budget): boolean {
  if (state.complete)
    return true;
  if (!state.iterator)
    return false;
  do {
    if (state.iterator.next().done) {
      state.complete = true;
      state.iterator = undefined;
      return true;
    }
  } while (!budget.exhausted);
  return false;
}

/** Release unpublished primitives as well as the unfinished compiler arrays. */
export function discardLineBuild(state: LineBuildState): void {
  state.iterator?.return(undefined);
  state.iterator = undefined;
  state.collection?.destroy();
  state.collection = undefined;
  state.geometryCache = undefined;
  state.byLayer = [];
}

/** Shared appearance: stateless across primitives, so one for all tiles. */
const translucentLineAppearance = new LineAAAppearance();
// Dense outlines need a vertex bound as well as an instance bound. Planar
// chunks project repeated neighbours once and can amortize larger uploads.
const MAX_LINE_BATCH_VERTICES = 6000;
const MAX_PLANAR_LINE_BATCH_VERTICES = 24000;
// Native also counts ordinary fill-outline Geometry, which has no line flags.
const numberOfVertices = (Geometry as typeof Geometry & {
  computeNumberOfVertices: (geometry: Geometry) => number;
}).computeNumberOfVertices;

function* lineChunks(instances: GeometryInstance[], planar: boolean): Generator<GeometryInstance[]> {
  const maxVertices = planar ? MAX_PLANAR_LINE_BATCH_VERTICES : MAX_LINE_BATCH_VERTICES;
  for (let offset = 0; offset < instances.length;) {
    let end = Math.min(instances.length, offset + MAX_LINE_INSTANCES);
    let vertices = 0;
    for (let index = offset; index < end; index++) {
      const count = numberOfVertices(instances[index].geometry);
      // A single feature remains indivisible, preserving its joins and caps.
      if (index > offset && vertices + count > maxVertices) {
        end = index;
        break;
      }
      vertices += count;
    }
    yield offset === 0 && end === instances.length
      ? instances
      : instances.slice(offset, end);
    offset = end;
  }
}

/** Representation limits, rather than cold work quanta, bound permanent pages. */
export function* linePages(instances: GeometryInstance[]): Generator<GeometryInstance[]> {
  const maximumTextureSize = ContextLimits.maximumTextureSize;
  // Each centerline record occupies twelve uint32 values per track. Planar
  // scenes need both tracks; before a Native context exists, only the FLOAT
  // address limit is known. Do not assume a hardware texture size then.
  const maximumRecords = maximumTextureSize > 0
    ? Math.min(2 ** 24, Math.floor(maximumTextureSize ** 2 / 6))
    : 2 ** 24;
  for (let offset = 0; offset < instances.length;) {
    let end = offset;
    let records = 0;
    while (end < instances.length && end - offset < 65536) {
      const count = lineInputs.get(instances[end].geometry)!.positions.length / 3;
      if (count > maximumRecords)
        throw new RangeError('A line feature exceeds its geometry page record capacity');
      if (records + count > maximumRecords)
        break;
      records += count;
      end++;
    }
    yield offset === 0 && end === instances.length
      ? instances
      : instances.slice(offset, end);
    offset = end;
  }
}

interface LineInstanceId {
  layerId: string;
  featureIndex: number;
}
type LineGroup = {
  instanceIds: LineInstanceId[];
  zoomDependent: boolean;
  layerId: string;
} & ({ kind: 'outline'; batch: Extract<DrawBatch, { kind: 'fill-outline' }> } | {
  kind: 'line';
  firstFeatureIndex: number;
  paintMode: 'uniform' | 'instance';
  uniforms: LinePaintUniforms;
  committedPaint?: ReadonlyMap<number, FrozenLineCameraPaint>;
  instances: GeometryInstance[];
});
const lineGroups = new WeakMap<Primitive, LineGroup>();
const lineFamilies = new WeakMap<LineFamilyChunk, LineFamilyLayer[]>();
const lineGeometryInputs = new WeakMap<PrimitiveCollection, Array<Pick<LineBuildState['byLayer'][number], 'layerId' | 'dash' | 'sources' | 'geometryInputs'>>>();

function linePaintKinds(bucket: Bucket | undefined, layerId: string): Array<ReturnType<StyleLayer['paintExpressionKind']>> {
  if (!(bucket instanceof LineBucket) && !(bucket instanceof FillBucket)) {
    return [];
  }
  const layer = layerFor(bucket, layerId);
  const properties = bucket instanceof LineBucket
    ? [
        'line-width',
        'line-gap-width',
        'line-offset',
        'line-blur',
        'line-color',
        'line-opacity',
        'line-layer-opacity',
      ]
    : [
        'fill-outline-color',
        'fill-color',
        'fill-opacity',
        'fill-layer-opacity',
        'fill-antialias',
      ];
  return properties.map(property => layer.paintExpressionKind(property));
}

function linePaintUsesZoom(bucket: Bucket | undefined, layerId: string): boolean {
  return linePaintKinds(bucket, layerId).some(kind => kind === 'camera' || kind === 'composite');
}

function linePaintMode(bucket: Bucket | undefined, layerId: string): 'uniform' | 'instance' {
  if (!(bucket instanceof LineBucket) && !(bucket instanceof FillBucket)) {
    return 'uniform';
  }
  const properties = bucket instanceof LineBucket
    ? [
        'line-width',
        'line-gap-width',
        'line-offset',
        'line-blur',
        'line-color',
        'line-opacity',
      ]
    : ['fill-outline-color', 'fill-color', 'fill-opacity'];
  const configuration = bucket.programConfigurations.get(layerId);
  return properties.some(property => !!configuration.getAttributeArray(property))
    ? 'instance'
    : 'uniform';
}

function lineWidth(width: number): number {
  return Math.max(0, width);
}

/**
 * Each upload chunk belongs to one style layer, preserving painter order
 * while bounding Native upload preparation.
 */
export function commitLineBuild(state: LineBuildState): PrimitiveCollection | undefined {
  if (!state.complete)
    throw new Error('cannot commit unfinished line build');
  const collection = state.collection;
  state.collection = undefined;
  state.geometryCache = undefined;
  if (collection?.length)
    return collection;
  collection?.destroy();
  return undefined;
}

function* assembleLineCollection(state: LineBuildState): Generator<void> {
  const collection = new PrimitiveCollection();
  const fillOwners: Array<{ layerId: string; paint: FillGeometryPrimitive }> = [];
  fillCameraPaintOwners.set(collection, fillOwners);
  state.collection = collection;
  for (const layer of state.byLayer) {
    if (layer.familyRoot && layer.familyRoot !== layer.layerId) {
      continue;
    }
    for (const instances of lineChunks(layer.outlineInstances ?? [], state.planar)) {
      const primitive = new FillGeometryPrimitive(instances, new FillOutlineAppearance(), 'native', false, state.picking.enabled('fill'));
      fillOwners.push({ layerId: layer.layerId, paint: primitive });
      primitive.updateCameraPaint(layerFor(state.buckets[layer.layerId], layer.layerId) as FillStyleLayer, state.zoom);
      registerLinePaint(primitive, linePaintUniforms(state.clip));
      const batch: Extract<DrawBatch, { kind: 'fill-outline' }> = {
        layerId: layer.layerId,
        tileId: state.tileId,
        kind: 'fill-outline',
        explicit: hasExplicitFillOutline(layerFor(state.buckets[layer.layerId], layer.layerId)),
      };
      lineGroups.set(primitive, {
        kind: 'outline',
        batch,
        instanceIds: instances.map(instance => instance.id as LineInstanceId),
        zoomDependent: layer.zoomDependent,
        layerId: layer.layerId,
      });
      registerDrawBatch(primitive, batch);
      collection.add(primitive);
      yield;
    }
    for (const instances of state.buckets[layer.layerId] instanceof LineBucket
      ? linePages(layer.instances ?? [])
      : lineChunks(layer.instances ?? [], state.planar)) {
      if (layer.familyRoot) {
        const layers = state.byLayer
          .filter(candidate => candidate.familyRoot === layer.layerId)
          .map(candidate => ({
            layerId: candidate.layerId,
            bucket: state.buckets[candidate.layerId] as LineBucket,
            paintMode: candidate.paintMode,
            zoomDependent: candidate.zoomDependent,
            instancePaint: candidate.instancePaint,
            instanceCameraPaint: candidate.instanceCameraPaint,
          }));
        const chunk = new LineFamilyChunk(
          instances,
          layers,
          state.tileId,
          state.generationId,
          state.zoom,
          translucentLineAppearance,
          state.clip,
          layer.maximumMiterLimit,
          state.picking,
          state.featureIndex,
        );
        lineFamilies.set(chunk, layers);
        collection.add(chunk as unknown as Primitive);
        yield;
        continue;
      }
      const primitive = new GeometryPrimitive({
        allowPicking: state.picking.enabled(state.buckets[layer.layerId] instanceof FillBucket
          ? 'fill'
          : 'line'),
        geometryInstances: instances,
        appearance: layer.dash
          ? new DashLineAppearance({ material: state.dash!.material.material, translucent: true })
          : translucentLineAppearance,
      }, 'line', lineAppearanceForMode);
      registerDrawBatch(primitive, {
        layerId: layer.layerId,
        tileId: state.tileId,
        kind: layer.dash ? 'dash' : 'line',
      });
      const first = instances[0].id as LineInstanceId;
      const bucket = state.buckets[layer.layerId];
      const style = layer.paintMode === 'uniform' && bucket
        ? lineFeatureStyle(bucket, first.featureIndex, layer.layerId, state.zoom)
        : undefined;
      const uniforms = linePaintUniforms(
        state.clip,
        style
          ? lineWidth(style.widthPx)
          : 1,
        style?.color,
        state.zoom,
      );
      if (style) {
        uniforms.shape.x = style.gapWidthPx;
        uniforms.shape.y = style.offsetPx;
        uniforms.shape.z = style.blurPx;
      }
      registerLinePaint(primitive, uniforms, layer.paintMode === 'uniform' && layer.maximumMiterLimit !== undefined
        ? { widthFactor: 1, miterLimit: layer.maximumMiterLimit }
        : undefined);
      lineGroups.set(primitive, {
        kind: 'line',
        firstFeatureIndex: first.featureIndex,
        instanceIds: layer.paintMode === 'instance'
          ? instances.map(instance => instance.id as LineInstanceId)
          : [],
        paintMode: layer.paintMode,
        zoomDependent: layer.zoomDependent,
        layerId: layer.layerId,
        uniforms,
        committedPaint: layer.instanceCameraPaint,
        instances,
      });
      collection.add(primitive);
      yield;
    }
    yield;
  }
  lineGeometryInputs.set(collection, state.byLayer.map(({ layerId, dash, sources, geometryInputs }) => ({
    layerId,
    dash,
    sources,
    geometryInputs,
  })));
  state.geometryCache = undefined;
}

function* appendFillOutlineInstances(
  instances: GeometryInstance[],
  source: LinePrimitiveSource,
  bucket: FillBucket,
  tileId: string,
  generationId: number,
  layerId: string,
  zoom: number,
  picking: FeaturePicking,
  featureIndex: FeatureIndex | undefined,
): Generator<void> {
  const style = fillStyleForFeature(bucket, source.featureIndex, layerId, zoom);
  // Existing outline sources survive hidden paint so opacity transitions can
  // update Native attributes without rebuilding the other layers' geometry.
  const strip = source.positions;
  const count = strip.length / 3;
  if (count < 2)
    return;
  const indices = count < 65536
    ? new Uint16Array((count - 1) * 2)
    : new Uint32Array((count - 1) * 2);
  for (let i = 0; i < count - 1; i++) {
    indices[i * 2] = i;
    indices[i * 2 + 1] = i + 1;
    yield;
  }
  const attributes: Record<string, GeometryAttribute> = {
    position: new GeometryAttribute({
      componentDatatype: ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: strip,
    }),
  };
  const geometry = new Geometry({
    attributes: attributes as never,
    indices,
    primitiveType: PrimitiveType.LINES,
    boundingSphere: yield* geometryBoundingSphere(strip),
  });
  instances.push(new GeometryInstance({
    geometry,
    id: {
      type: 'line',
      tileId,
      layerId,
      featureIndex: source.featureIndex,
      generationId,
      ...(picking.enabled('fill')
        ? picking.feature(layerFor(bucket, layerId), featureIndex, source.featureIndex)
        : {}),
    },
    attributes: {
      color: ColorGeometryInstanceAttribute.fromColor(style.outlineColor),
      ...(picking.enabled('fill')
        ? {
            show: new ShowGeometryInstanceAttribute(true),
          }
        : {}),
    },
  }));
}

/**
 * Append one feature's strips to its layer. Colors ride per instance;
 * the layer id survives in the pick id.
 */
function* appendLineLayerInstances(
  instances: GeometryInstance[],
  source: LinePrimitiveSource,
  bucket: Bucket | undefined,
  tileId: string,
  generationId: number,
  layerId: string,
  zoom: number,
  planar: boolean,
  paintMode: 'uniform' | 'instance',
  geometryCache: LineGeometryCache,
  dash: LineDashResources | undefined,
  dashed: boolean,
  cameraPaint: Map<number, FrozenLineCameraPaint>,
  picking: FeaturePicking,
  featureIndex: FeatureIndex | undefined,
): Generator<void, number | undefined> {
  if (!(bucket instanceof LineBucket) && !(bucket instanceof FillBucket)) {
    return;
  }
  const style = paintMode === 'instance'
    ? lineFeatureStyle(bucket, source.featureIndex, layerId, zoom)
    : undefined;
  if (style && bucket instanceof LineBucket)
    cameraPaint.set(source.featureIndex, freezeLineFeaturePaint(bucket, layerId, [source.featureIndex]).get(source.featureIndex)!);
  // Keep zero paint: camera zoom and transitions can reveal the same strip.
  if (source.positions.length < 6) {
    return;
  }
  const options = lineGeometryOptions(bucket, layerId, source.featureIndex, dash, dashed, dashRowsForFeature);
  if (!options)
    return;
  const geometry = !planar && !dashed && source.prepared?.layoutKey === lineLayoutKey(options)
    && source.prepared.originalPositions === source.positions && source.prepared.originalTilePositions === source.tilePositions
    ? restorePreparedLineGeometry(source.prepared)
    : yield* geometryCache.compile(source, options, planar);
  if (geometry) {
    const miterLimit = Math.fround(options.join === 'bevel'
      ? 1.05
      : options.miterLimit);
    instances.push(new GeometryInstance({
      geometry,
      id: {
        type: 'line',
        tileId,
        layerId,
        featureIndex: source.featureIndex,
        generationId,
        ...(picking.enabled(bucket instanceof FillBucket
          ? 'fill'
          : 'line')
          ? picking.feature(layerFor(bucket, layerId), featureIndex, source.featureIndex)
          : {}),
      },
      attributes: {
        ...(picking.enabled(bucket instanceof FillBucket
          ? 'fill'
          : 'line')
          ? {
              show: new ShowGeometryInstanceAttribute(true),
            }
          : {}),
        color: ColorGeometryInstanceAttribute.fromColor(style ? style.color : CesiumColor.WHITE),
        lineWidth: new GeometryInstanceAttribute({
          componentDatatype: ComponentDatatype.FLOAT,
          componentsPerAttribute: 4,
          value: style
            ? [
                lineWidth(style.widthPx),
                style.gapWidthPx,
                style.offsetPx,
                style.blurPx,
              ]
            : [1, 0, 0, 0],
        }),
        lineMiterLimit: new GeometryInstanceAttribute({
          componentDatatype: ComponentDatatype.FLOAT,
          componentsPerAttribute: 1,
          value: [miterLimit],
        }),
      },
    }));
    return miterLimit;
  }
}

type LineGeometryInputs = LineBuildState['byLayer'][number]['geometryInputs'];
const validatedLineInputs = new WeakMap<LineGeometryInputs, { dependencies: unknown[]; count: number }>();

/** Revisions cover in-place feature paint; evaluated constants also change at zoom boundaries. */
function lineValidationDependencies(bucket: Bucket | undefined, layerId: string, dashed: boolean, dash?: LineDashResources): unknown[] {
  if (!(bucket instanceof LineBucket) && !(bucket instanceof FillBucket))
    return [bucket];
  const layer = layerFor(bucket, layerId);
  const configuration = bucket.programConfigurations.get(layerId);
  const dependencies: unknown[] = [
    bucket,
    layer,
    layer.paintRevision,
    bucket.programConfigurations,
    bucket.programConfigurations.paintRevision,
    configuration,
  ];
  if (dashed) {
    const array = configuration.getAttributeArray('line-dasharray');
    const constant = constantValue(layer, 'line-dasharray') as number[] | { from?: number[]; to?: number[] } | undefined;
    const from = Array.isArray(constant)
      ? constant
      : constant?.from;
    const to = Array.isArray(constant)
      ? constant
      : constant?.to;
    // Worker rows are normally replaced as one payload; their values remain
    // part of the proof so a row edited in place cannot reuse stale geometry.
    const rows = dash?.rows;
    const rowValues = rows
      ? Object.entries(rows).map(([key, row]) => `${key}:${row.dasharray.join(',')}`).join('|')
      : undefined;
    // Worker row keys and values do not read the atlas. Appending an unrelated
    // texture row only invalidates the constant branch that looks rows up there.
    const atlasRevision = array && rows
      ? undefined
      : dash?.material.atlas.revision;
    dependencies.push(array, array?.arrayBuffer, array?.length, array?.bytesPerElement, from?.join(','), to?.join(','), dash?.material, dash?.material.atlas, atlasRevision, rows, rowValues);
  }
  return dependencies;
}

/** One validation shares feature keys and constant rows; every path still checks its layout. */
function lineGeometryKeys(bucket: Bucket | undefined, layerId: string, dashed: boolean, dash: LineDashResources | undefined): (featureIndex: number) => string {
  const keys = new Map<number, string>();
  let resolveRows = dashRowsForFeature;
  if (dashed && bucket instanceof LineBucket
    && !(bucket.programConfigurations.get(layerId).getAttributeArray('line-dasharray') && dash?.rows)) {
    const rows = new Map<boolean, ReturnType<typeof dashRowsForFeature>>();
    resolveRows = (bucket, featureIndex, layerId, dashRows, atlas) => {
      const round = (bucket.featureLineJoinCaps[featureIndex] ?? bucket.lineJoinCap).cap === 'round';
      if (!rows.has(round))
        rows.set(round, dashRowsForFeature(bucket, featureIndex, layerId, dashRows, atlas));
      return rows.get(round);
    };
  }
  return (featureIndex) => {
    let key = keys.get(featureIndex);
    if (key === undefined) {
      key = lineGeometryKey(bucket, layerId, featureIndex, dash, dashed, resolveRows);
      keys.set(featureIndex, key);
    }
    return key;
  };
}

function sameLineGeometry(
  layers: Array<Pick<LineBuildState['byLayer'][number], 'layerId' | 'dash' | 'sources' | 'geometryInputs'>>,
  buckets: { [layerId: string]: Bucket },
  dash?: LineDashResources,
): boolean {
  for (const layer of layers) {
    const bucket = buckets[layer.layerId];
    const dashed = bucket instanceof LineBucket && isDashStyleLayer(layerFor(bucket, layer.layerId));
    if (layer.dash !== dashed)
      return false;
    const inputs = layer.geometryInputs;
    const dependencies = lineValidationDependencies(bucket, layer.layerId, dashed, dash);
    const validated = validatedLineInputs.get(inputs);
    const reusable = validated && dependencies.length === validated.dependencies.length
      && dependencies.every((value, index) => Object.is(value, validated.dependencies[index]));
    let keys: ReturnType<typeof lineGeometryKeys> | undefined;
    for (let index = 0; index < inputs.length; index++) {
      const input = inputs[index];
      const source = layer.sources[index];
      const layout = source && lineLayout(bucket, source.featureIndex);
      // Source references and layout scalars are checked even when revision
      // evidence lets us skip feature-range and atlas lookups.
      if (!source || source.positions !== input.positions || source.tilePositions !== input.tilePositions
        || source.featureIndex !== input.featureIndex
        || layout?.join !== input.layout?.join || layout?.cap !== input.layout?.cap
        || layout?.miterLimit !== input.layout?.miterLimit || layout?.roundLimit !== input.layout?.roundLimit) {
        return false;
      }
      if (!reusable || index >= validated.count) {
        keys ??= lineGeometryKeys(bucket, layer.layerId, dashed, dash);
        if (keys(source.featureIndex) !== input.key)
          return false;
      }
    }
    validatedLineInputs.set(inputs, { dependencies, count: inputs.length });
  }
  return true;
}

/** Paint and camera changes keep a pending build; layout or representation changes cancel it. */
export function canResumeLineBuild(state: LineBuildState): boolean {
  return sameLineGeometry(state.byLayer, state.buckets, state.dash)
    && state.byLayer.every(layer => layer.paintMode === linePaintMode(state.buckets[layer.layerId], layer.layerId));
}

/** Paint can reuse geometry when its rows, layout and attribute representation still match. */
export function canUpdateLinePaint(collection: PrimitiveCollection, buckets: { [layerId: string]: Bucket }, dash?: LineDashResources): boolean {
  if (!sameLineGeometry(lineGeometryInputs.get(collection) ?? [], buckets, dash)) {
    return false;
  }
  for (let index = 0; index < collection.length; index++) {
    const child = collection.get(index);
    const layers = child instanceof LineFamilyChunk
      ? lineFamilies.get(child)
      : [
          lineGroups.get(child as Primitive),
        ];
    if (!layers) {
      return false;
    }
    for (const layer of layers) {
      if (!layer) {
        return false;
      }
      if ('kind' in layer && layer.kind === 'outline') {
        continue;
      }
      const kinds = linePaintKinds(buckets[layer.layerId], layer.layerId);
      const mode = kinds.some(kind => kind === 'source' || kind === 'composite')
        ? 'instance'
        : 'uniform';
      if (layer.paintMode !== mode) {
        return false;
      }
    }
  }
  return true;
}

/** Update only live uniforms; no geometry validation or per-instance writes. */
/** Capture the committed camera expressions of actual uploaded uniform owners. */
export function captureUniformLinePaint(collection: PrimitiveCollection, buckets: { [layerId: string]: Bucket }): (zoom: number) => void {
  const updates: Array<(zoom: number) => void> = [];
  for (let index = 0; index < collection.length; index++) {
    const child = collection.get(index);
    if (child instanceof LineFamilyChunk) {
      updates.push(child.captureCameraPaint());
      continue;
    }
    const group = lineGroups.get(child);
    const bucket = group ? buckets[group.layerId] : undefined;
    if (group?.kind !== 'line')
      continue;
    updates.push(zoom => group.uniforms.metersPerPixel = lineGroundScale(zoom));
    if (group.paintMode === 'instance') {
      const committed = group.committedPaint;
      let appliedZoom: number;
      updates.push((zoom) => {
        if (appliedZoom === zoom)
          return;
        appliedZoom = zoom;
        for (const [index, id] of group.instanceIds.entries()) {
          const style = committed!.get(id.featureIndex)!(zoom);
          const value = [
            lineWidth(style.widthPx),
            style.gapWidthPx,
            style.offsetPx,
            style.blurPx,
          ];
          if (child.ready) {
            const attributes = child.getGeometryInstanceAttributes(id);
            attributes.lineWidth = value;
            attributes.color = ColorGeometryInstanceAttribute.toValue(style.color);
          }
          else {
            group.instances[index].attributes.lineWidth.value = value;
            group.instances[index].attributes.color.value = ColorGeometryInstanceAttribute.toValue(style.color);
          }
        }
      });
      continue;
    }
    if (!(bucket instanceof LineBucket))
      continue;
    const evaluate = freezeLineCameraPaint(bucket.layers.find(layer => layer.id === group.layerId)!);
    updates.push((zoom) => {
      const style = evaluate(zoom);
      group.uniforms.width = lineWidth(style.widthPx);
      group.uniforms.shape.x = style.gapWidthPx;
      group.uniforms.shape.y = style.offsetPx;
      group.uniforms.shape.z = style.blurPx;
      CesiumColor.clone(style.color, group.uniforms.color);
    });
  }
  return (zoom) => {
    for (const update of updates) update(zoom);
  };
}

export function updateUniformLinePaint(collection: PrimitiveCollection, buckets: { [layerId: string]: Bucket }, zoom: number): void {
  for (let index = 0; index < collection.length; index++) {
    const child = collection.get(index);
    if (child instanceof LineFamilyChunk) {
      child.updateUniformPaint(zoom);
      continue;
    }
    const group = lineGroups.get(child as Primitive);
    if (group?.kind !== 'line') {
      continue;
    }
    group.uniforms.metersPerPixel = lineGroundScale(zoom);
    if (group.paintMode !== 'uniform')
      continue;
    const bucket = buckets[group.layerId];
    if (bucket instanceof LineBucket) {
      updateLineUniforms(group.uniforms, bucket, group.firstFeatureIndex, group.layerId, zoom);
    }
    else if (bucket) {
      const style = lineFeatureStyle(bucket, group.firstFeatureIndex, group.layerId, zoom);
      group.uniforms.width = lineWidth(style.widthPx);
      group.uniforms.shape.x = style.gapWidthPx;
      group.uniforms.shape.y = style.offsetPx;
      group.uniforms.shape.z = style.blurPx;
      CesiumColor.clone(style.color, group.uniforms.color);
    }
  }
}

/** Change line paint without rebuilding or reuploading its centerlines. */
export function updateLinePaint(
  collection: PrimitiveCollection,
  buckets: { [layerId: string]: Bucket },
  zoom: number,
  force: boolean,
  transitionLayerIds?: ReadonlySet<string>,
): void {
  const color = new Uint8Array(4);
  for (let i = 0; i < collection.length; i++) {
    const child = collection.get(i);
    if (child instanceof LineFamilyChunk) {
      if (force) {
        for (const layer of lineFamilies.get(child)!) {
          layer.zoomDependent = linePaintUsesZoom(buckets[layer.layerId], layer.layerId);
        }
      }
      child.updatePaint(zoom, force, transitionLayerIds);
      continue;
    }
    const primitive = child as Primitive;
    const group = lineGroups.get(primitive);
    if (group?.kind === 'line')
      group.uniforms.metersPerPixel = lineGroundScale(zoom);
    if (group && force) {
      group.zoomDependent = linePaintUsesZoom(buckets[group.layerId], group.layerId);
      if (group.kind === 'outline')
        group.batch.explicit = hasExplicitFillOutline(layerFor(buckets[group.layerId], group.layerId));
    }
    if (!group || (!group.zoomDependent && !(force && (!transitionLayerIds || transitionLayerIds.has(group.layerId))))) {
      continue;
    }
    if (group.kind === 'line' && group.paintMode === 'uniform') {
      const bucket = buckets[group.layerId];
      if (bucket instanceof LineBucket) {
        updateLineUniforms(group.uniforms, bucket, group.firstFeatureIndex, group.layerId, zoom);
      }
      else if (bucket) {
        const style = lineFeatureStyle(bucket, group.firstFeatureIndex, group.layerId, zoom);
        group.uniforms.width = lineWidth(style.widthPx);
        CesiumColor.clone(style.color, group.uniforms.color);
      }
      continue;
    }
    if (group.kind === 'line' && buckets[group.layerId] instanceof LineBucket)
      group.committedPaint = freezeLineFeaturePaint(buckets[group.layerId] as LineBucket, group.layerId, group.instanceIds.map(id => id.featureIndex));
    const styles = new Map<number, LineFeatureStyle>();
    for (const id of group.instanceIds) {
      const bucket = buckets[id.layerId];
      if (!bucket) {
        continue;
      }
      let style = styles.get(id.featureIndex);
      if (!style) {
        style = lineFeatureStyle(bucket, id.featureIndex, id.layerId, zoom);
        styles.set(id.featureIndex, style);
      }
      const attributes = primitive.getGeometryInstanceAttributes(id);
      if (group.kind === 'line') {
        const next = [
          lineWidth(style.widthPx),
          style.gapWidthPx,
          style.offsetPx,
          style.blurPx,
        ].map(Math.fround);
        if (next.some((value, index) => attributes.lineWidth[index] !== value)) {
          attributes.lineWidth = next;
        }
      }
      ColorGeometryInstanceAttribute.toValue(style.color, color);
      const current = attributes.color;
      if (current[0] !== color[0] || current[1] !== color[1]
        || current[2] !== color[2] || current[3] !== color[3]) {
        attributes.color = color;
      }
    }
  }
}

import type {
  Primitive,
} from 'cesium';
import type { ImageAtlas } from '../../assets/image-atlas';
import type { Bucket } from '../../data/bucket';
import type { FeatureIndex } from '../../data/feature-index';
import type { FillExtrusionStyleLayer } from '../../style/style-layer/fill-extrusion-style-layer';
import type { FillStyleLayer } from '../../style/style-layer/fill-style-layer';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { FrozenLineCameraPaint } from '../line/frozen-line-paint';
import type { TilesetPickObject } from '../scene/feature-picking';

import type { Budget } from '../scene/frame-budget';
import type { MemoryBudgetVisitor } from '../scene/gpu-memory-budget';
import type { RetainedSurface } from '../scene/scene-collections';
import type { ExtrusionLighting, ExtrusionPrimitiveGeometry } from '../vector/extrusion-geometry';
import type { PatternAtlasRect } from './pattern-geometry';
import type { PatternStyleLayer } from './pattern-layer';
import {
  BoundingSphere,
  Cartesian2,
  Cartesian4,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  EllipsoidSurfaceAppearance,
  Geometry,
  GeometryAttribute,
  GeometryInstance,
  GeometryInstanceAttribute,
  Material,
  PrimitiveCollection,
  PrimitiveType,
  SceneMode,
  ShowGeometryInstanceAttribute,
  TextureMagnificationFilter,
  TextureMinificationFilter,
} from 'cesium';
import {
  atlasLayoutKey,
  SharedAtlasTextures,
} from '../../assets/shared-atlas-textures';
import { FillBucket, FillExtrusionBucket, LineBucket } from '../../data/bucket-runtime';
import { FILL_TRANSLATION_SHADER, FillGeometryPrimitive } from '../geometry/fill-geometry-primitive';
import { geometryBytes } from '../geometry/geometry-bytes';
import { ExtrusionGeometryPrimitive, GeometryPrimitive } from '../geometry/geometry-primitive';
import { freezeLineFeaturePaint } from '../line/frozen-line-paint';
import { lineAppearanceForMode } from '../line/line-appearance-mode';
import { linePaintUniforms } from '../line/line-family';
import { createLineGeometry } from '../line/line-geometry';
import { lineGroundScale } from '../line/line-ground-scale';
import { linePages, PatternLineAppearance } from '../line/line-renderer';
import { LineTileClip, SURFACE_TILE_CLIP_FRAGMENT } from '../line/line-tile-clip';
import { linePaintForOwner, registerDrawBatch, registerLinePaint, registerTileClip } from '../scene/draw-batch';
import { FeaturePicking } from '../scene/feature-picking';
import { LayerCollections } from '../scene/layer-collections';
import { RetiredPool } from '../scene/retired-pool';
import { fillBucketPrimitives, lineBucketPrimitives } from '../vector/bucket-geometry';
import { extrusionBucketPrimitives, freezeExtrusionTranslation } from '../vector/extrusion-geometry';
import {
  constantValue,
  extrusionPatternOpacityForFeature,
  extrusionStyleForFeature,
  fillPatternOpacityForFeature,
  linePatternOpacityForFeature,
  lineStyleForFeature,
} from '../vector/feature-attributes';
import { PatternExtrusionAppearance } from './pattern-extrusion-appearance';
import {
  constantPatternName,
  extrusionPatternUVs,
  patternAtlasRectForFeature,
  patternPosition,
  patternTileCoordinates,
  patternUVs,
} from './pattern-geometry';

type TileID = CanonicalTileID | OverscaledTileID;

export interface PatternPrimitiveID extends TilesetPickObject {
  type: 'fill' | 'line' | 'fill-extrusion';
  featureIndex: number;
}

/** Required by paint refresh and Native instance attributes without picking. */
interface PatternFeatureID {
  featureIndex: number;
}

export interface PatternTileUpdate {
  removed: Primitive[];
  added: Primitive[];
  removedMaterials: Material[];
  tileId?: string;
  parents?: ReadonlyMap<Primitive, PrimitiveCollection>;
  retained?: RetainedSurface;
}

interface PatternPrimitiveEntry {
  primitive: Primitive;
  /** Paint visibility before the tileset temporarily hides this tile. */
  paintVisible: boolean;
  material: Material;
  materialKey: string;
  /**
   * Content key of the shared atlas this entry samples (see
   * patternAtlasKey). Entries never hold the per-tile atlas object: tiles
   * with byte-identical atlases share one GPU texture, and the key (not
   * object identity) decides reuse.
   */
  atlasKey: string;
  atlasVersion: string;
  tileId: string;
  collection: PrimitiveCollection;
  id: PatternFeatureID;
  layer: PatternStyleLayer;
  styleZoom: number | undefined;
  styleRevision: number;
  styleMutationRevision: number;
  paintRevision: number;
  zoomDependentPaint: boolean;
  mode: SceneMode | undefined;
  layerKey: string;
  styleSignature: string;
  /**
   * CPU-retained geometry bytes feeding the entry's primitive (see
   * geometryBytes): the memory budget's per-tile estimate. Shared atlas
   * textures are owned once and excluded.
   */
  bytes: number;
}

export type PatternImageSource = HTMLCanvasElement | OffscreenCanvas;

interface PatternAtlasEntry {
  /** Content key in _atlases and the shared texture registry (see patternAtlasKey). */
  key: string;
  source: PatternImageSource;
  materials: Map<string, { material: Material; refs: number }>;
}

/**
 * Identity of one shareable pattern atlas: the packed pattern layout
 * (names + rects + sprite versions). Per-vertex pattern UVs are
 * repeat-unit based (see patternUVs) and materials normalize rects by the
 * shared canvas dims, so tiles whose patterns pack identically share one
 * canvas and one GPU texture even when their icon regions or canvas dims
 * differ - pattern materials never sample outside the pattern rects, where
 * identical names + versions guarantee identical pixels.
 */
export function patternAtlasKey(atlas: ImageAtlas): string {
  return `pattern/${atlasLayoutKey(atlas.patternPositions)}`;
}

interface PendingPatternEntry {
  rect: PatternAtlasRect;
  geometryInstance: GeometryInstance;
  material: Material;
  materialKey: string;
  opacity: number;
  id: PatternFeatureID;
  styleSignature: string;
}

interface PatternGeometryGroup {
  rect: PatternAtlasRect;
  material: Material;
  materialKey: string;
  opacity: number;
  geometryInstances: GeometryInstance[];
  entries: PendingPatternEntry[];
}

interface PatternExtrusionPaint {
  appearance: PatternExtrusionAppearance;
  layer: FillExtrusionStyleLayer;
  lighting?: ExtrusionLighting;
  translation?: ReturnType<typeof freezeExtrusionTranslation>;
  frozen: boolean;
}

interface PatternFillPaint {
  layer: FillStyleLayer;
  translation?: ReturnType<FillGeometryPrimitive['captureCameraPaint']>;
}

type PatternPaintSnapshot = {
  kind: 'extrusion';
  lighting?: ExtrusionLighting;
  translation: ReturnType<typeof freezeExtrusionTranslation>;
} | {
  kind: 'fill';
  translation: ReturnType<FillGeometryPrimitive['captureCameraPaint']>;
};

export type PatternLightingSnapshot = ReadonlyMap<Primitive, PatternPaintSnapshot>;

interface PatternLinePaint {
  instances: GeometryInstance[];
  evaluate: ReadonlyMap<number, FrozenLineCameraPaint>;
  zoom: number;
}

interface PatternSurfaceCoordinates {
  tileID: TileID;
  rect: PatternAtlasRect;
  zoom: number;
  uniforms: { u_pattern_scale: number; u_pattern_offset: Cartesian2 };
}

/** One layer's detached staging collection plus what it is staged for. */
interface PatternStagedLayer {
  layerId: string;
  staging: PrimitiveCollection;
}

/** Resume cursor for a suspended fill-branch extraction. */
export interface PatternFillResume {
  fillIndex: number;
  groups: Map<string, PatternGeometryGroup>;
}

/**
 * A begun pattern build: either already complete or resumable state.
 *
 * Discriminated by the string literal `status` rather than a boolean
 * `complete` flag: the library compiles with `strictNullChecks: false`
 * (MapLibre heritage), and that mode widens boolean literals to `boolean`,
 * which disables narrowing on a boolean discriminant.
 */
export type PatternBuildBegun
  = | { status: 'complete'; update: PatternTileUpdate }
    | { status: 'resumable'; state: PatternBuildState };

export interface PatternBuildInput {
  tileId: string;
  tileID: TileID;
  tileFeatureIndex: FeatureIndex | undefined;
  buckets: { [layerId: string]: Bucket };
  atlas: ImageAtlas | undefined;
  layers: readonly PatternStyleLayer[];
  sourceId?: string;
  styleZoom?: number;
  mode?: SceneMode;
  styleRevision?: number;
  styleMutationRevision?: number;
  transitions?: boolean;
}

/** Resumable per-layer pattern build state (see beginPatternBuild). */
export interface PatternBuildState {
  patternGeometry: Map<string, string>;
  tileId: string;
  tileID: TileID;
  tileFeatureIndex: FeatureIndex | undefined;
  buckets: { [layerId: string]: Bucket };
  atlas: ImageAtlas | undefined;
  layers: PatternStyleLayer[];
  sourceId?: string;
  styleZoom?: number;
  mode?: SceneMode;
  layerKey: string;
  atlasVersion: string;
  styleRevision: number;
  styleMutationRevision: number;
  atlasState: PatternAtlasEntry | undefined;
  layerIndex: number;
  layerResume: PatternFillResume | undefined;
  entries: PatternPrimitiveEntry[];
  staged: PatternStagedLayer[];
  addedPrimitives: Set<Primitive>;
}

interface PatternTileState {
  patternGeometry: Map<string, string>;
  tileFeatureIndex: FeatureIndex | undefined;
  atlas: ImageAtlas | undefined;
  mode: SceneMode | undefined;
  layerKey: string;
  atlasVersion: string;
  layerIds: string[];
  buckets: Map<string, Bucket>;
  paintRevisions: Map<string, number>;
  zoomDependentPaint: boolean;
  styleRevision: number;
  styleMutationRevision: number;
  styleZoom: number | undefined;
}

const TILE_SIZE_PX = 512;
function samePatternGeometry(previous: Map<string, string>, current: Map<string, string>): boolean {
  return previous.size === current.size
    && [...current].every(([layerId, key]) => previous.get(layerId) === key);
}

/**
 * Cesium material equivalent of MapLibre's fill/line pattern sampling. The
 * atlas is shared by all primitives produced from one worker ImageAtlas.
 * Line repeat counts live in vertex coordinates, so lines of different
 * lengths can share a material and one draw command.
 */
export const PATTERN_MATERIAL_SOURCE = `
vec2 patternCoordinate(vec2 coordinate)
{
    return mod(coordinate, vec2(1.0));
}

czm_material czm_getMaterial(czm_materialInput materialInput)
{
    czm_material material = czm_getDefaultMaterial(materialInput);
    vec2 coordinate = materialInput.st;
    coordinate = patternCoordinate(coordinate);

    vec2 topLeft = vec2(patternRect.x / atlasSize.x, 1.0 - patternRect.y / atlasSize.y);
    vec2 bottomRight = vec2(patternRect.z / atlasSize.x, 1.0 - patternRect.w / atlasSize.y);
    vec2 uv = mix(topLeft, bottomRight, coordinate);
    vec4 patternColor = texture(image, uv);
    material.diffuse = patternColor.rgb;
    material.alpha = patternColor.a * opacity;
    return material;
}
`;

function isPatternBucket(bucket: Bucket | undefined): bucket is FillBucket | LineBucket | FillExtrusionBucket {
  return bucket instanceof FillBucket || bucket instanceof LineBucket || bucket instanceof FillExtrusionBucket;
}

function createAtlasCanvas(width: number, height: number): PatternImageSource {
  let canvas: PatternImageSource | undefined;
  if (typeof OffscreenCanvas !== 'undefined') {
    const candidate = new OffscreenCanvas(width, height);
    // Some node test environments expose a placeholder OffscreenCanvas
    // constructor without the 2D API. Do not select it as the source.
    if (typeof candidate.getContext === 'function') {
      canvas = candidate;
    }
  }
  if (!canvas && typeof document !== 'undefined') {
    const candidate = document.createElement('canvas');
    candidate.width = width;
    candidate.height = height;
    canvas = candidate;
  }
  if (!canvas) {
    throw new Error('A canvas implementation is required to upload pattern atlases');
  }
  return canvas;
}

function createAtlasSource(atlas: ImageAtlas): PatternImageSource {
  const canvas = createAtlasCanvas(atlas.image.width, atlas.image.height);
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) {
    throw new Error('A 2D canvas context is required to upload pattern atlases');
  }
  const data = new Uint8ClampedArray(atlas.image.data);
  context.putImageData(new ImageData(data, atlas.image.width, atlas.image.height), 0, 0);
  return canvas;
}

function rectForFeature(
  bucket: FillBucket | LineBucket | FillExtrusionBucket,
  layer: PatternStyleLayer,
  featureIndex: number,
  atlas: ImageAtlas,
): PatternAtlasRect | undefined {
  const range = bucket.programConfigurations.getFeatureRange(featureIndex);
  if (!range) {
    return undefined;
  }

  const dataDriven = patternAtlasRectForFeature(bucket, range, layer.id);
  if (dataDriven) {
    return dataDriven;
  }

  const name = constantPatternName(layer);
  const position = patternPosition(atlas.patternPositions, name ?? null);
  return position
    ? { tlbr: position.tlbr, pixelRatio: position.pixelRatio }
    : undefined;
}

function patternStyleSignature(
  bucket: FillBucket | LineBucket | FillExtrusionBucket,
  layer: PatternStyleLayer,
  featureIndex: number,
  atlas: ImageAtlas,
  styleZoom: number | undefined,
): string | undefined {
  const rect = rectForFeature(bucket, layer, featureIndex, atlas);
  if (!rect) {
    return undefined;
  }
  const rectKey = `${rect.tlbr.join(',')}/${rect.pixelRatio}`;
  if (bucket instanceof FillBucket) {
    return `fill/${rectKey}/${fillPatternOpacityForFeature(bucket, featureIndex, layer.id, styleZoom)}`;
  }
  if (bucket instanceof LineBucket) {
    const style = lineStyleForFeature(bucket, featureIndex, layer.id, styleZoom);
    return `line/${rectKey}/${style.widthPx}/${style.gapWidthPx}/${style.offsetPx}/${style.blurPx}/${linePatternOpacityForFeature(bucket, featureIndex, layer.id, styleZoom)}`;
  }
  const style = extrusionStyleForFeature(bucket, featureIndex, layer.id, styleZoom);
  return `extrusion/${rectKey}/${style.height}/${style.base}/${style.verticalGradient}/${extrusionPatternOpacityForFeature(bucket, featureIndex, layer.id, styleZoom)}`;
}

function patternMaterial(
  source: PatternImageSource,
  rect: PatternAtlasRect,
  opacity: number,
  atlas: ImageAtlas,
): Material {
  let translucent = opacity < 1;
  const [left, top, right, bottom] = rect.tlbr;
  // Material creation is shared by rect/opacity. Inspect only this sprite;
  // the wrapped border copies its edge pixels, so other atlas rects do not
  // determine its blending or depth writes.
  for (let y = top; y < bottom && !translucent; y++) {
    for (let x = left; x < right; x++) {
      if (atlas.image.data[(y * atlas.image.width + x) * 4 + 3] < 255) {
        translucent = true;
        break;
      }
    }
  }
  return new Material({
    translucent,
    minificationFilter: TextureMinificationFilter.LINEAR,
    magnificationFilter: TextureMagnificationFilter.LINEAR,
    fabric: {
      uniforms: {
        image: source,
        // Normalized against the SHARED canvas (which the material samples),
        // not the tile's own atlas: tiles sharing a pattern layout may pack
        // different canvas dims, and patternUVs are repeat-unit based so only
        // this uniform ties rects to pixels.
        atlasSize: new Cartesian2(source.width, source.height),
        patternRect: new Cartesian4(...rect.tlbr),
        opacity,
      },
      source: PATTERN_MATERIAL_SOURCE,
    },
  });
}

function patternMaterialKey(rect: PatternAtlasRect, opacity: number): string {
  return `${rect.tlbr.join(',')}/${rect.pixelRatio}/${opacity}`;
}

function detachPatternMaterial(atlasState: PatternAtlasEntry, key: string): Material | undefined {
  const entry = atlasState.materials.get(key);
  if (!entry || --entry.refs > 0) {
    return undefined;
  }
  atlasState.materials.delete(key);
  return entry.material;
}

/** Cancel the material ownership of groups that have not sealed a primitive. */
function destroyPendingPatternGroups(atlasState: PatternAtlasEntry, resume: PatternFillResume | undefined): void {
  if (!resume) {
    return;
  }
  for (const key of resume.groups.keys()) {
    const material = detachPatternMaterial(atlasState, key);
    if (material) {
      material.destroy();
    }
  }
}

function surfaceGeometry(
  positions: Float64Array,
  tilePositions: Float64Array,
  triangles: Uint32Array,
  rect: PatternAtlasRect,
): Geometry {
  return new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: positions,
      }),
      st: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 2,
        values: patternUVs(tilePositions, rect),
      }),
    } as Geometry['attributes'],
    indices: triangles,
    primitiveType: PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(positions),
  });
}

function patternExtrusionGeometry(geometry: ExtrusionPrimitiveGeometry, rect: PatternAtlasRect, tileID: TileID): Geometry {
  const attributes: Geometry['attributes'] & Record<string, GeometryAttribute | undefined> = {
    position: new GeometryAttribute({ componentDatatype: ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: geometry.positions }),
    st: new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 2,
      values: extrusionPatternUVs(geometry, rect, tileID),
    }),
    a_extrusionNormal: new GeometryAttribute({ componentDatatype: ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: geometry.normals }),
    a_extrusionTop: new GeometryAttribute({ componentDatatype: ComponentDatatype.FLOAT, componentsPerAttribute: 1, values: geometry.topWeights }),
    normal: undefined,
    bitangent: undefined,
    tangent: undefined,
    color: undefined,
  };
  return new Geometry({
    attributes,
    indices: geometry.triangles,
    primitiveType: PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(geometry.positions),
  });
}

function patternPrimitive(
  instances: GeometryInstance[],
  material: Material,
  uniforms: PatternSurfaceCoordinates['uniforms'],
  allowPicking: boolean,
): FillGeometryPrimitive {
  const appearance = new EllipsoidSurfaceAppearance({
    aboveGround: true,
    faceForward: true,
    flat: true,
    material,
    translucent: true,
    vertexShaderSource: `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec2 st;
in float batchId;
uniform float u_pattern_scale;
uniform vec2 u_pattern_offset;
out vec3 v_centerEye;
out vec2 v_st;
${FILL_TRANSLATION_SHADER}
void main()
{
    vec4 p = czm_computePosition();
    if (any(notEqual(u_fillTranslate, vec2(0.0)))) {
        vec3 normal = vec3(1.0, 0.0, 0.0);
        if (czm_morphTime > 0.0 || !u_fillMercator)
            normal = normalize((position3DHigh + position3DLow) / (czm_ellipsoidRadii * czm_ellipsoidRadii));
        p = cvt_translateFillPosition(p, normal);
    }
    v_centerEye = (czm_modelViewRelativeToEye * p).xyz;
    v_st = st * u_pattern_scale + u_pattern_offset;
    gl_Position = czm_modelViewProjectionRelativeToEye * p;
}
`,
    fragmentShaderSource: `
in vec2 v_st;
${SURFACE_TILE_CLIP_FRAGMENT}
void main()
{
    clipSurfaceTile();
    czm_materialInput materialInput;
    materialInput.s = v_st.x;
    materialInput.st = v_st;
    materialInput.str = vec3(v_st, 0.0);
    materialInput.normalEC = vec3(0.0, 0.0, 1.0);
    materialInput.positionToEyeEC = -v_centerEye;
    czm_material material = czm_getMaterial(materialInput);
    out_FragColor = vec4(material.diffuse + material.emission, material.alpha);
}
`,
  });
  Object.assign(appearance, { uniforms });
  return new FillGeometryPrimitive(instances, appearance, 'native', false, allowPicking);
}

/**
 * Owns pattern primitives and their shared atlas textures. Tiles whose
 * atlases pack the same sprite set share one atlas entry (keyed by content,
 * see patternAtlasKey) and one GPU texture, so a sprite atlas costs one
 * upload no matter how many tiles x layers sample it - matching MapLibre's
 * global image atlas instead of one texture per material.
 */
export class PatternTileRenderer {
  private readonly _picking: FeaturePicking;

  private readonly _layerCollections = new LayerCollections();

  private _tiles = new Map<string, PatternPrimitiveEntry[]>();

  private readonly _builds = new Set<PatternBuildState>();

  private readonly _retainedSurfaces = new Set<RetainedSurface & { tileId: string; entries: PatternPrimitiveEntry[] }>();

  private _hiddenTiles = new Set<string>();

  private _tileIdsCache?: string[];

  private _tileStates = new Map<string, PatternTileState>();

  private _atlases = new Map<string, PatternAtlasEntry>();

  private _shared = new SharedAtlasTextures();

  lighting?: ExtrusionLighting;

  private readonly _extrusionPaint = new WeakMap<Primitive, PatternExtrusionPaint>();

  private readonly _fillPaint = new WeakMap<FillGeometryPrimitive, PatternFillPaint>();
  private _cameraBearing?: number;

  private readonly _linePaint = new WeakMap<Primitive, PatternLinePaint>();

  private readonly _surfaceCoordinates = new WeakMap<Primitive, PatternSurfaceCoordinates>();
  /**
   * Device-pixel scale applied to line widths, refreshed by the tileset before
   * every frame. Cesium's polyline shader multiplies by scene.pixelRatio, so
   * this only compensates for the tileset's devicePixelRatio (see
   * CesiumVectorTileset._pixelRatioCompensation).
   */
  pixelRatio = 1;

  constructor(picking = new FeaturePicking()) {
    this._picking = picking;
  }

  get collections(): ReadonlyMap<string, PrimitiveCollection> {
    return this._layerCollections.collections;
  }

  get tileIds(): ReadonlyArray<string> {
    return this._tileIdsCache ??= [
      ...this._tiles.keys(),
    ];
  }

  /** Detached cache entries and staged builds still need their layer parents. */
  collectUnusedLayerCollections(): PrimitiveCollection[] {
    if (!this._layerCollections.hasUnused)
      return [];
    const retained = new Set<PrimitiveCollection>();
    for (const entries of this._retired.values()) {
      for (const entry of entries)
        retained.add(entry.collection);
    }
    for (const state of this._builds) {
      for (const layer of state.layers) {
        const collection = this._layerCollections.collections.get(layer.id);
        if (collection)
          retained.add(collection);
      }
    }
    return this._layerCollections.collectUnused(retained);
  }

  /** Toggle only this tile's live primitives without changing their paint visibility. */
  setTileVisible(tileId: string, visible: boolean): void {
    if (visible) {
      this._hiddenTiles.delete(tileId);
    }
    const entries = this._tiles.get(tileId);
    if (!entries) {
      return;
    }
    if (!visible) {
      this._hiddenTiles.add(tileId);
    }
    for (const entry of entries) {
      entry.primitive.show = visible && entry.paintVisible;
    }
  }

  /** Live/retired tile and layer-collection counts for diagnostics. */
  get stats(): { tiles: number; retiredTiles: number; layerCollections: number } {
    return {
      tiles: this._tiles.size,
      retiredTiles: this._retired.size,
      layerCollections: this._layerCollections.collections.size,
    };
  }

  /**
   * Per-tile byte estimates for the memory budget, live then retired
   * oldest-first (the budget's LRU order). Shared atlas textures are owned
   * once and excluded; only entry geometry counts. Live tiles are pinned
   * (attached to the scene); only pooled retired tiles are evictable.
   */
  visitMemoryEntries(visit: MemoryBudgetVisitor): void {
    const seen = new Set<Primitive>();
    const bytesOf = (entries: readonly PatternPrimitiveEntry[]): number => {
      let bytes = 0;
      for (const entry of entries) {
        if (seen.has(entry.primitive))
          continue;
        seen.add(entry.primitive);
        bytes += entry.bytes ?? 0;
      }
      return bytes;
    };
    const pinned = new Map<string, number>();
    for (const [tileId, entries] of this._tiles)
      pinned.set(tileId, bytesOf(entries));
    for (const retained of this._retainedSurfaces)
      pinned.set(retained.tileId, (pinned.get(retained.tileId) ?? 0) + bytesOf(retained.entries));
    for (const [tileId, bytes] of pinned)
      visit(tileId, bytes, true);
    for (const [tileId, entries] of this._retired.entries())
      visit(tileId, bytesOf(entries));
  }

  captureLivePaint(): PatternLightingSnapshot {
    const snapshot = new Map<Primitive, PatternPaintSnapshot>();
    for (const entries of this._tiles.values()) {
      for (const { primitive } of entries) {
        if (primitive instanceof FillGeometryPrimitive) {
          const fill = this._fillPaint.get(primitive);
          if (fill && !fill.translation && !snapshot.has(primitive)) {
            snapshot.set(primitive, {
              kind: 'fill',
              translation: primitive.captureCameraPaint(fill.layer),
            });
          }
        }
        const paint = this._extrusionPaint.get(primitive);
        if (paint && !paint.frozen && !snapshot.has(primitive)) {
          snapshot.set(primitive, {
            kind: 'extrusion',
            lighting: paint.appearance.captureLighting(),
            translation: freezeExtrusionTranslation(paint.layer),
          });
        }
      }
    }
    return snapshot;
  }

  freezePaint(snapshot: PatternLightingSnapshot): void {
    for (const [primitive, snapshotPaint] of snapshot) {
      if (primitive.isDestroyed())
        continue;
      if (snapshotPaint.kind === 'fill') {
        if (primitive instanceof FillGeometryPrimitive) {
          const fill = this._fillPaint.get(primitive);
          if (fill)
            fill.translation = snapshotPaint.translation;
        }
        continue;
      }
      const paint = this._extrusionPaint.get(primitive);
      if (!paint)
        continue;
      paint.frozen = true;
      paint.lighting = snapshotPaint.lighting;
      paint.translation = snapshotPaint.translation;
      paint.appearance.setLighting(snapshotPaint.lighting);
    }
  }

  private _thawPaint(entries: readonly PatternPrimitiveEntry[], layers: readonly PatternStyleLayer[]): void {
    for (const { primitive, layer: previousLayer } of entries) {
      const layer = layers.find(candidate => candidate.id === previousLayer.id)!;
      if (primitive instanceof FillGeometryPrimitive) {
        const fill = this._fillPaint.get(primitive);
        if (fill) {
          fill.layer = layer as FillStyleLayer;
          fill.translation = undefined;
        }
      }
      const paint = this._extrusionPaint.get(primitive);
      if (!paint)
        continue;
      paint.layer = layer as FillExtrusionStyleLayer;
      if (!paint.frozen && paint.lighting === this.lighting)
        continue;
      paint.frozen = false;
      paint.translation = undefined;
      paint.lighting = this.lighting;
      paint.appearance.setLighting(this.lighting);
    }
  }

  setLayers(layers: readonly PatternStyleLayer[], layerOrder?: ReadonlyMap<string, number>): PatternTileUpdate {
    const update: PatternTileUpdate = { removed: [], added: [], removedMaterials: [] };
    this._layerCollections.setLayers(layers.map(layer => layer.id));
    // Deleted layers have no successor. Layers changing render track keep
    // their current primitives until the tile's new vector stage is ready.
    if (layerOrder) {
      for (const [tileId, entries] of this._tiles) {
        const deleted = entries.filter(entry => !layerOrder.has(entry.layer.id));
        if (deleted.length === 0) {
          continue;
        }
        const removed = this._retireEntries(deleted);
        update.removed.push(...removed.removed);
        update.removedMaterials.push(...removed.removedMaterials);
        this._tiles.set(tileId, entries.filter(entry => layerOrder.has(entry.layer.id)));
        this._tileStates.delete(tileId);
      }
    }
    return update;
  }

  /**
   * Transfer replaced entries to the scene handoff without detaching them.
   * @internal
   */
  private _retainEntries(entries: PatternPrimitiveEntry[]): PatternTileUpdate['retained'] {
    if (entries.length === 0)
      return undefined;
    for (const { primitive } of entries) {
      if (primitive instanceof FillGeometryPrimitive) {
        const fill = this._fillPaint.get(primitive);
        if (fill)
          fill.translation ??= primitive.captureCameraPaint(fill.layer);
      }
      const paint = this._extrusionPaint.get(primitive);
      if (paint) {
        paint.translation ??= freezeExtrusionTranslation(paint.layer);
        paint.frozen = true;
      }
    }
    const retained: RetainedSurface & { tileId: string; entries: PatternPrimitiveEntry[] } = {
      tileId: entries[0].tileId,
      entries,
      parents: new Map(entries.map(entry => [entry.primitive, entry.collection])),
      get visible() {
        return entries.some(entry => !entry.primitive.isDestroyed() && entry.primitive.show);
      },
      setVisible: (visible, hiddenLayers) => {
        if (!this._retainedSurfaces.has(retained))
          return;
        for (const entry of entries)
          entry.primitive.show = visible && entry.paintVisible && !hiddenLayers?.has(entry.layer.id);
      },
      release: () => {
        if (!this._retainedSurfaces.delete(retained))
          return;
        const removed = this._retireEntries(entries);
        destroyPatternResources({ ...removed, added: [] });
      },
    };
    this._retainedSurfaces.add(retained);
    return retained;
  }

  takeDisplacedTile(tileId: string, layers: readonly PatternStyleLayer[]): PatternTileUpdate['retained'] {
    const entries = this._tiles.get(tileId);
    if (!entries) {
      return undefined;
    }
    const ids = new Set(layers.map(layer => layer.id));
    const displaced = entries.filter(entry => !ids.has(entry.layer.id));
    this._tiles.set(tileId, entries.filter(entry => ids.has(entry.layer.id)));
    return this._retainEntries(displaced);
  }

  getTilePrimitives(tileId: string): readonly Primitive[] {
    return [
      ...new Set(this._tiles.get(tileId)?.map(entry => entry.primitive) ?? []),
    ];
  }

  /** Read-only query; shared primitives may be visited more than once. */
  someTilePrimitive(tileId: string, predicate: (primitive: Primitive) => boolean): boolean {
    const entries = this._tiles.get(tileId);
    if (entries) {
      for (const entry of entries) {
        if (predicate(entry.primitive))
          return true;
      }
    }
    return false;
  }

  /**
   * @internal
   */
  private _createTileState(
    tileFeatureIndex: FeatureIndex | undefined,
    buckets: { [layerId: string]: Bucket },
    layers: readonly PatternStyleLayer[],
    atlas: ImageAtlas | undefined,
    mode: SceneMode | undefined,
    layerKey: string,
    atlasVersion: string,
    styleRevision: number,
    styleMutationRevision: number,
    styleZoom: number | undefined,
    patternGeometry: Map<string, string>,
  ): PatternTileState {
    const layerIds: string[] = [];
    const bucketByLayer = new Map<string, Bucket>();
    const paintRevisions = new Map<string, number>();
    let zoomDependentPaint = false;
    for (const layer of layers) {
      const bucket = buckets[layer.id];
      if (!isPatternBucket(bucket)) {
        continue;
      }
      layerIds.push(layer.id);
      bucketByLayer.set(layer.id, bucket);
      paintRevisions.set(layer.id, bucket.programConfigurations.paintRevision);
      zoomDependentPaint = zoomDependentPaint || bucket.programConfigurations.hasCompositeProperties();
    }
    return {
      patternGeometry,
      tileFeatureIndex,
      atlas,
      mode,
      layerKey,
      atlasVersion,
      layerIds,
      buckets: bucketByLayer,
      paintRevisions,
      zoomDependentPaint,
      styleRevision,
      styleMutationRevision,
      styleZoom,
    };
  }

  /**
   * @internal
   */
  private _patternGeometryInputs(buckets: { [layerId: string]: Bucket }, layers: readonly PatternStyleLayer[], zoom: number | undefined): Map<string, string> {
    const inputs = new Map<string, string>();
    for (const layer of layers) {
      const bucket = buckets[layer.id];
      if (!isPatternBucket(bucket))
        continue;
      const properties = bucket instanceof FillBucket
        ? ['fill-pattern', 'fill-opacity', 'fill-layer-opacity']
        : bucket instanceof LineBucket
          ? [
              'line-pattern',
              'line-width',
              'line-gap-width',
              'line-offset',
              'line-blur',
              'line-opacity',
              'line-layer-opacity',
            ]
          : [
              'fill-extrusion-pattern',
              'fill-extrusion-height',
              'fill-extrusion-base',
              'fill-extrusion-vertical-gradient',
              'fill-extrusion-opacity',
            ];
      // Constant geometry paint is held by the layer, including omitted
      // transparent features. Source/composite paint changes are represented
      // by the binder revision; composite interpolation also depends on zoom.
      inputs.set(layer.id, JSON.stringify([
        bucket.programConfigurations.paintRevision,
        bucket.programConfigurations.hasCompositeProperties()
          ? zoom
          : undefined,
        ...properties.map(property => constantValue(layer as Parameters<typeof constantValue>[0], property)),
      ]));
    }
    return inputs;
  }

  /**
   * @internal
   */
  private _sameTileInputs(
    state: PatternTileState,
    tileFeatureIndex: FeatureIndex | undefined,
    buckets: { [layerId: string]: Bucket },
    layers: readonly PatternStyleLayer[],
    atlas: ImageAtlas | undefined,
    mode: SceneMode | undefined,
    layerKey: string,
    atlasVersion: string,
  ): boolean {
    if (state.tileFeatureIndex !== tileFeatureIndex
      || state.atlas !== atlas
      || state.mode !== mode
      || state.layerKey !== layerKey
      || state.atlasVersion !== atlasVersion) {
      return false;
    }
    let layerCount = 0;
    let zoomDependentPaint = false;
    for (const layer of layers) {
      const bucket = buckets[layer.id];
      if (!isPatternBucket(bucket)) {
        continue;
      }
      layerCount++;
      if (state.buckets.get(layer.id) !== bucket) {
        return false;
      }
      if (state.paintRevisions.get(layer.id) !== bucket.programConfigurations.paintRevision) {
        return false;
      }
      zoomDependentPaint = zoomDependentPaint || bucket.programConfigurations.hasCompositeProperties();
    }
    return layerCount === state.layerIds.length
      && zoomDependentPaint === state.zoomDependentPaint;
  }

  /**
   * @internal
   */
  private _updateTileState(
    state: PatternTileState | undefined,
    styleRevision: number,
    styleMutationRevision: number,
    styleZoom: number | undefined,
  ): void {
    if (!state) {
      return;
    }
    state.styleRevision = styleRevision;
    state.styleMutationRevision = styleMutationRevision;
    state.styleZoom = styleZoom;
  }

  /**
   * Start a budgeted pattern build. Cache checks (which return completed
   * updates without touching the scene) run here, atomically and cheaply;
   * real builds assemble detached and commit whole via step/commit below.
   */
  beginPatternBuild({
    tileId,
    tileID,
    tileFeatureIndex,
    buckets,
    atlas,
    layers,
    sourceId,
    styleZoom,
    mode,
    styleRevision = 0,
    styleMutationRevision = styleRevision,
    transitions = false,
  }: PatternBuildInput): PatternBuildBegun {
    // Geometry stores local repeats; owner uniforms apply the live map zoom.
    const layerKey = layers.map(layer => layer.id).join('|');
    const atlasVersion = atlas
      ? String(atlas.revision ?? 0)
      : '';
    const existing = this._tiles.get(tileId);
    const tileState = this._tileStates.get(tileId);
    const patternGeometry = this._patternGeometryInputs(buckets, layers, styleZoom);
    if (tileState
      && this._sameTileInputs(tileState, tileFeatureIndex, buckets, layers, atlas, mode, layerKey, atlasVersion)
      && samePatternGeometry(tileState.patternGeometry, patternGeometry)
      && tileState.styleMutationRevision === styleMutationRevision
      && !transitions
      && (!tileState.zoomDependentPaint || tileState.styleZoom === styleZoom)) {
      this._thawPaint(existing ?? [], layers);
      this._updateTileState(tileState, styleRevision, styleMutationRevision, styleZoom);
      return {
        status: 'complete',
        update: { removed: [], added: [], removedMaterials: [] },
      };
    }
    // Hashed on demand below (see the content-keyed reuse comment): steady
    // frames leave through the fast path above without paying for it.
    let atlasKey: string | undefined;
    if (existing && existing.length > 0 && tileState
      && tileState.tileFeatureIndex === tileFeatureIndex
      && samePatternGeometry(tileState.patternGeometry, patternGeometry)
      && layers.every(layer => tileState.buckets.get(layer.id) === buckets[layer.id])
      && existing.every((entry) => {
      // Reuse geometry only for the same source buckets. Equal atlas bytes
      // and paint signatures do not imply equal feature positions after a
      // worker reload. Hash the atlas lazily after the fast path above.
        atlasKey ??= atlas
          ? patternAtlasKey(atlas)
          : '';
        if (entry.atlasKey !== atlasKey) {
          return false;
        }
        if (entry.mode !== mode || entry.layerKey !== layerKey) {
          return false;
        }
        const bucket = buckets[entry.layer.id];
        const layer = entry.styleRevision === styleRevision
          ? entry.layer
          : layers.find(candidate => candidate.id === entry.layer.id);
        if (!bucket || !layer || !atlas || !isPatternBucket(bucket)) {
          return false;
        }
        const paintRevision = bucket.programConfigurations.paintRevision;
        if (entry.atlasVersion === atlasVersion
          && entry.paintRevision === paintRevision) {
          if (entry.styleMutationRevision === styleMutationRevision
            && !transitions
            && (!entry.zoomDependentPaint || entry.styleZoom === styleZoom)) {
            return true;
          }
        }
        return entry.styleSignature === patternStyleSignature(bucket, layer, entry.id.featureIndex, atlas, styleZoom);
      })) {
      this._thawPaint(existing, layers);
      for (const entry of existing) {
        entry.styleRevision = styleRevision;
        entry.styleMutationRevision = styleMutationRevision;
        entry.styleZoom = styleZoom;
        entry.layer = layers.find(candidate => candidate.id === entry.layer.id) ?? entry.layer;
        const bucket = buckets[entry.layer.id] as FillBucket | LineBucket | FillExtrusionBucket;
        entry.paintRevision = bucket.programConfigurations.paintRevision;
      }
      this._tileStates.set(tileId, this._createTileState(tileFeatureIndex, buckets, layers, atlas, mode, layerKey, atlasVersion, styleRevision, styleMutationRevision, styleZoom, patternGeometry));
      return {
        status: 'complete',
        update: { removed: [], added: [], removedMaterials: [] },
      };
    }

    // A build owns only staged resources. The live tile stays registered and
    // visible until commit, including the empty-atlas replacement case.
    let atlasState: PatternAtlasEntry | undefined;
    if (atlas && layers.length > 0) {
      atlasKey ??= patternAtlasKey(atlas);
      atlasState = this._atlases.get(atlasKey);
      if (!atlasState) {
        atlasState = {
          key: atlasKey,
          source: this._shared.canvas(atlasKey, atlas.image.width, atlas.image.height, () => createAtlasSource(atlas)) as PatternImageSource,
          materials: new Map(),
        };
        this._atlases.set(atlasKey, atlasState);
      }
      this._shared.retain(atlasKey);
    }
    const entries: PatternPrimitiveEntry[] = [];
    const addedPrimitives = new Set<Primitive>();
    const staged: PatternStagedLayer[] = [];
    const state: PatternBuildState = {
      patternGeometry: new Map(),
      tileId,
      tileID,
      tileFeatureIndex,
      buckets,
      atlas,
      layers: [...layers],
      sourceId,
      styleZoom,
      mode,
      layerKey,
      atlasVersion,
      styleRevision,
      styleMutationRevision,
      atlasState,
      layerIndex: 0,
      layerResume: undefined,
      entries,
      staged,
      addedPrimitives,
    };
    this._builds.add(state);
    return { status: 'resumable', state };
  }

  /**
   * Advance a pattern build while budget allows; true when every layer is
   * built and committed. Layers assemble into per-layer staging collections
   * that move to the shared layer collections only at commit, so an
   * unfinished or abandoned build never pops half a tile into the scene.
   */
  stepPatternBuild(state: PatternBuildState, budget: Budget): boolean {
    if (!state.atlas || !state.atlasState) {
      return true;
    }
    // Always finish at least one layer per call to prevent livelock.
    let first = true;
    while (state.layerIndex < state.layers.length) {
      if (!first && budget.exhausted) {
        return false;
      }
      first = false;
      const layer = state.layers[state.layerIndex];
      const bucket = state.buckets[layer.id];
      const collection = this._layerCollections.collections.get(layer.id);
      if (!isPatternBucket(bucket) || !collection) {
        destroyPendingPatternGroups(state.atlasState, state.layerResume);
        state.layerIndex++;
        state.layerResume = undefined;
        continue;
      }
      let staged = state.staged.find(candidate => candidate.layerId === layer.id);
      if (!staged) {
        // Staging collections must not destroy their primitives: commit
        // moves them into the shared layer collections (PrimitiveCollection
        // removes destroy the primitive when destroyPrimitives is set, and
        // the default differs per construction site, so state it).
        staged = {
          layerId: layer.id,
          staging: new PrimitiveCollection({ destroyPrimitives: false }),
        };
        state.staged.push(staged);
      }
      if (!state.patternGeometry.has(layer.id)) {
        const inputs = this._patternGeometryInputs(state.buckets, [layer], state.styleZoom);
        state.patternGeometry.set(layer.id, inputs.get(layer.id)!);
      }
      const rendered = this._renderLayer(
        state.tileId,
        state.tileID,
        state.tileFeatureIndex,
        bucket,
        layer,
        state.atlas,
        state.atlasState,
        staged.staging,
        state.styleZoom,
        state.mode,
        state.layerKey,
        state.atlasVersion,
        state.styleRevision,
        state.styleMutationRevision,
        state.layerResume,
        budget,
      );
      state.entries.push(...rendered.entries);
      for (const entry of rendered.entries) {
        state.addedPrimitives.add(entry.primitive);
      }
      if (rendered.resume) {
        state.layerResume = rendered.resume;
        return false;
      }
      state.layerResume = undefined;
      state.layerIndex++;
    }
    return true;
  }

  /**
   * Move a finished build's staged primitives into the shared layer
   * collections and register the tile. Runs exactly once per build, on the
   * frame the build completes.
   */
  commitPatternBuild(state: PatternBuildState): PatternTileUpdate {
    const wasHidden = this._hiddenTiles.has(state.tileId);
    const update: PatternTileUpdate = {
      tileId: state.tileId,
      removed: [],
      added: [],
      removedMaterials: this._evictRetiredEntry(state.tileId),
      retained: this._retainEntries(this._tiles.get(state.tileId) ?? []),
    };
    if (wasHidden) {
      this._hiddenTiles.add(state.tileId);
    }
    for (const staged of state.staged) {
      const collection = this._layerCollections.collections.get(staged.layerId);
      if (!collection) {
        // The layer left the style mid-build: release its staged primitives.
        for (let i = 0; i < staged.staging.length; i++) {
          (staged.staging.get(i) as Primitive).destroy();
        }
        staged.staging.destroy();
        continue;
      }
      // Drain from the head: removing by index while iterating would skip
      // every other primitive as the remainder shifts down.
      while (staged.staging.length > 0) {
        const primitive = staged.staging.get(0) as Primitive;
        staged.staging.remove(primitive);
        collection.add(primitive);
      }
      staged.staging.destroy();
      for (const entry of state.entries) {
        if (entry.collection === (staged.staging as unknown as PrimitiveCollection)) {
          entry.collection = collection;
        }
      }
    }
    state.staged = [];
    // Convert the build hold (taken in beginPatternBuild) into per-primitive
    // refs; a zero-primitive build releases its hold and drops an entry no
    // live tile uses. Refs live in the shared texture registry so tiles with
    // byte-identical atlases share one entry and one GPU texture.
    if (state.atlasState) {
      for (let i = 0; i < state.addedPrimitives.size; i++) {
        this._shared.retain(state.atlasState.key);
      }
      this._shared.release(state.atlasState.key);
      if (!this._shared.has(state.atlasState.key)) {
        this._atlases.delete(state.atlasState.key);
      }
    }
    // Retain an empty state as well. A fully transparent pattern layer should
    // not re-run geometry extraction on every frame, but it must remain visible
    // to the tileset's tile cleanup when the layer leaves the style.
    this._tiles.set(state.tileId, state.entries);
    if (this._hiddenTiles.has(state.tileId)) {
      this.setTileVisible(state.tileId, false);
    }
    this._tileIdsCache = undefined;
    this._tileStates.set(state.tileId, this._createTileState(
      state.tileFeatureIndex,
      state.buckets,
      state.layers,
      state.atlas,
      state.mode,
      state.layerKey,
      state.atlasVersion,
      state.styleRevision,
      state.styleMutationRevision,
      state.styleZoom,
      state.patternGeometry,
    ));
    update.added.push(...state.addedPrimitives);
    update.parents = new Map(state.entries.map(entry => [entry.primitive, entry.collection]));
    // The live tile owns the original entries array. Disconnect the build
    // handle without truncating that array or any Native geometry input.
    state.entries = [];
    state.addedPrimitives = new Set();
    state.layerResume = undefined;
    state.atlasState = undefined;
    this._builds.delete(state);
    return update;
  }

  /**
   * Drop an unfinished staged build: detach staged primitives (never shown)
   * and release their shared material references plus the build hold taken
   * in beginPatternBuild. Abandoned builds hold no tile-map state, so
   * nothing else needs unwinding.
   */
  abandonPatternBuild(state: PatternBuildState): void {
    const retired = this._retireEntries(state.entries, false);
    for (const primitive of retired.removed) {
      primitive.destroy();
    }
    if (state.atlasState) {
      destroyPendingPatternGroups(state.atlasState, state.layerResume);
      this._shared.release(state.atlasState.key);
      if (!this._shared.has(state.atlasState.key)) {
        this._atlases.delete(state.atlasState.key);
      }
    }
    for (const material of retired.removedMaterials) {
      if (!material.isDestroyed()) {
        material.destroy();
      }
    }
    for (const staged of state.staged) {
      if (!staged.staging.isDestroyed()) {
        staged.staging.destroy();
      }
    }
    state.entries = [];
    state.staged = [];
    state.addedPrimitives = new Set();
    state.layerResume = undefined;
    state.atlasState = undefined;
    this._builds.delete(state);
  }

  /**
   * @internal
   */
  private _renderLayer(
    tileId: string,
    tileID: TileID,
    tileFeatureIndex: FeatureIndex | undefined,
    bucket: FillBucket | LineBucket | FillExtrusionBucket,
    layer: PatternStyleLayer,
    atlas: ImageAtlas,
    atlasState: PatternAtlasEntry,
    collection: PrimitiveCollection,
    styleZoom: number | undefined,
    mode: SceneMode | undefined,
    layerKey: string,
    atlasVersion: string,
    styleRevision: number,
    styleMutationRevision: number,
    resume?: PatternFillResume,
    budget?: Budget,
  ): { entries: PatternPrimitiveEntry[]; resume?: PatternFillResume } {
    const entries: PatternPrimitiveEntry[] = [];
    const lineLayer = bucket instanceof LineBucket
      ? bucket.layers.find(candidate => candidate.id === layer.id)
      : undefined;
    const cameraShape = lineLayer
      ? ([
          'line-width',
          'line-gap-width',
          'line-offset',
          'line-blur',
        ] as const).map((property) => {
          const kind = lineLayer._transitionablePaint._values[property]?.value.expression.kind;
          return kind === 'camera' || kind === 'composite';
        })
      : [];
    const shapeUsesZoom = lineLayer?.hasTransition() || cameraShape.some(Boolean);
    const radiusUsesZoom = lineLayer?.hasTransition() || cameraShape[0] || cameraShape[1];
    const planar = mode !== undefined && mode !== SceneMode.SCENE3D;
    const materialFor = (rect: PatternAtlasRect, opacity: number): { material: Material; key: string } => {
      const key = patternMaterialKey(rect, opacity);
      let entry = atlasState.materials.get(key);
      if (!entry) {
        entry = {
          material: patternMaterial(atlasState.source, rect, opacity, atlas),
          refs: 0,
        };
        atlasState.materials.set(key, entry);
        // One GPU texture per atlas content: every material sampling this
        // canvas adopts the shared texture (which Cesium uses verbatim)
        // instead of minting its own full-atlas upload on first render.
        this._shared.track(atlasState.key, entry.material, 'image');
      }
      return { material: entry.material, key };
    };
    const groups = resume?.groups ?? new Map<string, PatternGeometryGroup>();
    const addToGroup = (entry: PendingPatternEntry): void => {
      let group = groups.get(entry.materialKey);
      if (!group) {
        group = {
          rect: entry.rect,
          material: entry.material,
          materialKey: entry.materialKey,
          opacity: entry.opacity,
          geometryInstances: [],
          entries: [],
        };
        groups.set(entry.materialKey, group);
        // A suspended group already uses this material. Sealing transfers
        // this one reference to its primitive rather than acquiring another.
        atlasState.materials.get(entry.materialKey)!.refs++;
      }
      group.geometryInstances.push(entry.geometryInstance);
      group.entries.push(entry);
    };
    const allowPicking = this._picking.enabled(layer.type as PatternPrimitiveID['type']);
    const makeId = (featureIndex: number): PatternFeatureID => allowPicking
      ? {
          ...this._picking.feature(layer, tileFeatureIndex, featureIndex),
          featureIndex,
        }
      : { featureIndex };

    if (bucket instanceof FillBucket) {
      // The fill branch dominates pattern build time (pattern-space UV
      // mapping plus a radial walk per feature), so only it suspends
      // mid-layer; the line/extrusion branches below stay atomic.
      // Groups accumulate across suspends and finalize once, at layer end.
      const geometries = fillBucketPrimitives(bucket, tileID, mode, 'pattern');
      const startIndex = resume?.fillIndex ?? 0;
      let first = resume === undefined;
      for (let gi = startIndex; gi < geometries.length; gi++) {
        if (!first && budget?.exhausted) {
          return {
            entries,
            resume: { fillIndex: gi, groups },
          };
        }
        first = false;
        const geometry = geometries[gi];
        const rect = rectForFeature(bucket, layer, geometry.featureIndex, atlas);
        if (!rect) {
          continue;
        }
        const opacity = fillPatternOpacityForFeature(bucket, geometry.featureIndex, layer.id, styleZoom);
        if (opacity <= 0) {
          continue;
        }
        const id = makeId(geometry.featureIndex);
        const material = materialFor(rect, opacity);
        addToGroup({
          rect,
          geometryInstance: new GeometryInstance({
            geometry: surfaceGeometry(
              geometry.positions,
              geometry.tilePositions,
              geometry.triangles,
              rect,
            ),
            id,
            attributes: allowPicking
              ? {
                  show: new ShowGeometryInstanceAttribute(true),
                }
              : undefined,
          }),
          material: material.material,
          materialKey: material.key,
          opacity,
          id,
          styleSignature: patternStyleSignature(bucket, layer, geometry.featureIndex, atlas, styleZoom) ?? '',
        });
      }
    }
    else if (bucket instanceof LineBucket) {
      for (const geometry of lineBucketPrimitives(bucket, tileID, mode)) {
        const style = lineStyleForFeature(bucket, geometry.featureIndex, layer.id, styleZoom);
        const opacity = linePatternOpacityForFeature(bucket, geometry.featureIndex, layer.id, styleZoom);
        if (geometry.positions.length < 6 || style.widthPx <= 0 || opacity <= 0) {
          continue;
        }
        const id = makeId(geometry.featureIndex);
        const rect = rectForFeature(bucket, layer, geometry.featureIndex, atlas);
        if (!rect) {
          continue;
        }
        const layout = bucket.featureLineJoinCaps[geometry.featureIndex] ?? bucket.lineJoinCap;
        const canonical = 'canonical' in tileID
          ? tileID.canonical
          : tileID;
        const lineGeometry = createLineGeometry(geometry.positions, {
          ...layout,
          widthPx: radiusUsesZoom
            ? 255
            : style.gapWidthPx > 0
              ? style.gapWidthPx + style.widthPx * 2
              : style.widthPx,
          textureDistance: true,
        }, planar, { tileID: canonical, tilePositions: geometry.tilePositions });
        if (!lineGeometry) {
          continue;
        }
        const patternWidth = (rect.tlbr[2] - rect.tlbr[0]) / rect.pixelRatio;
        const zoom = 'overscaledZ' in tileID
          ? tileID.overscaledZ
          : tileID.z;
        const distances = (lineGeometry.attributes as Geometry['attributes'] & { a_linesofar: GeometryAttribute }).a_linesofar.values as Float32Array;
        const scale = TILE_SIZE_PX * 2 ** zoom / patternWidth;
        for (let index = 0; index < distances.length; index++) distances[index] *= scale;
        const material = materialFor(rect, opacity);
        addToGroup({
          rect,
          geometryInstance: new GeometryInstance({
            geometry: lineGeometry,
            id,
            attributes: {
              ...(allowPicking
                ? {
                    show: new ShowGeometryInstanceAttribute(true),
                  }
                : {}),
              color: ColorGeometryInstanceAttribute.fromColor(Color.WHITE),
              lineWidth: new GeometryInstanceAttribute({
                componentDatatype: ComponentDatatype.FLOAT,
                componentsPerAttribute: 4,
                value: [
                  style.widthPx,
                  style.gapWidthPx,
                  style.offsetPx,
                  style.blurPx,
                ],
              }),
              lineMiterLimit: new GeometryInstanceAttribute({
                componentDatatype: ComponentDatatype.FLOAT,
                componentsPerAttribute: 1,
                value: [
                  layout.join === 'bevel'
                    ? 1.05
                    : layout.miterLimit,
                ],
              }),
            },
          }),
          material: material.material,
          materialKey: material.key,
          opacity,
          id,
          styleSignature: patternStyleSignature(bucket, layer, geometry.featureIndex, atlas, styleZoom) ?? '',
        });
      }
    }
    else {
      for (const geometry of extrusionBucketPrimitives(bucket, tileID, layer.id, SceneMode.SCENE3D, styleZoom)) {
        const rect = rectForFeature(bucket, layer, geometry.featureIndex, atlas);
        if (!rect || geometry.triangles.length === 0) {
          continue;
        }
        const opacity = extrusionPatternOpacityForFeature(bucket, geometry.featureIndex, layer.id, styleZoom);
        if (opacity <= 0) {
          continue;
        }
        const id = makeId(geometry.featureIndex);
        const material = materialFor(rect, opacity);
        addToGroup({
          rect,
          geometryInstance: new GeometryInstance({
            geometry: patternExtrusionGeometry(geometry, rect, tileID),
            id,
            attributes: {
              ...(allowPicking
                ? {
                    show: new ShowGeometryInstanceAttribute(true),
                  }
                : {}),
              extrusionShape: new GeometryInstanceAttribute({
                componentDatatype: ComponentDatatype.FLOAT,
                componentsPerAttribute: 3,
                value: [
                  geometry.style.base,
                  geometry.style.height,
                  geometry.style.verticalGradient ? 1 : 0,
                ],
              }),
            },
          }),
          material: material.material,
          materialKey: material.key,
          opacity,
          id,
          styleSignature: patternStyleSignature(bucket, layer, geometry.featureIndex, atlas, styleZoom) ?? '',
        });
      }
    }

    const paintRevision = bucket.programConfigurations.paintRevision;
    const zoomDependentPaint = bucket.programConfigurations.hasCompositeProperties();
    const clip = bucket instanceof LineBucket || bucket instanceof FillBucket
      ? new LineTileClip(tileID)
      : undefined;
    for (const group of groups.values()) {
      const pages = bucket instanceof LineBucket
        ? linePages(group.geometryInstances)
        : [group.geometryInstances];
      let first = true;
      let pendingOffset = 0;
      for (const instances of pages) {
        if (!first)
          atlasState.materials.get(group.materialKey)!.refs++;
        first = false;
        let surfaceCoordinates: PatternSurfaceCoordinates | undefined;
        if (!(bucket instanceof LineBucket)) {
          const zoom = Math.max(0, Math.floor(styleZoom ?? bucket.zoom));
          const coordinates = patternTileCoordinates(tileID, group.rect, zoom);
          surfaceCoordinates = {
            tileID,
            rect: group.rect,
            zoom,
            uniforms: {
              u_pattern_scale: coordinates.scale,
              u_pattern_offset: new Cartesian2(...coordinates.offset),
            },
          };
        }
        const primitive = bucket instanceof LineBucket
          ? new GeometryPrimitive({
              geometryInstances: instances,
              appearance: new PatternLineAppearance(group.material),
              allowPicking,
            }, 'line', lineAppearanceForMode)
          : bucket instanceof FillExtrusionBucket
            ? new ExtrusionGeometryPrimitive({
                geometryInstances: instances,
                appearance: new PatternExtrusionAppearance(group.material, surfaceCoordinates!.uniforms, this.lighting),
                compressVertices: false,
                allowPicking,
              })
            : patternPrimitive(instances, group.material, surfaceCoordinates!.uniforms, allowPicking);
        if (primitive instanceof FillGeometryPrimitive) {
          const fillLayer = layer as FillStyleLayer;
          primitive.updateCameraPaint(fillLayer, styleZoom ?? bucket.zoom, this._cameraBearing);
          this._fillPaint.set(primitive, { layer: fillLayer });
          // Fill owners add translation uniforms while keeping surface repeat
          // writes on the actual appearance used by Native.
          surfaceCoordinates!.uniforms = (primitive.appearance as EllipsoidSurfaceAppearance & { uniforms: PatternSurfaceCoordinates['uniforms'] }).uniforms;
          registerTileClip(primitive, clip!);
        }
        if (bucket instanceof FillExtrusionBucket) {
          const extrusionLayer = layer as FillExtrusionStyleLayer;
          const appearance = primitive.appearance as PatternExtrusionAppearance;
          appearance.setTranslation(extrusionLayer.paint.get('fill-extrusion-translate'), extrusionLayer.paint.get('fill-extrusion-translate-anchor') === 'viewport', styleZoom ?? bucket.zoom, this._cameraBearing);
          this._extrusionPaint.set(primitive, {
            appearance,
            layer: extrusionLayer,
            lighting: this.lighting,
            frozen: false,
          });
        }
        if (surfaceCoordinates)
          this._surfaceCoordinates.set(primitive, surfaceCoordinates);
        if (bucket instanceof LineBucket && shapeUsesZoom) {
          this._linePaint.set(primitive, {
            instances,
            evaluate: freezeLineFeaturePaint(bucket, layer.id, instances.map(instance => (instance.id as PatternFeatureID).featureIndex)),
            zoom: styleZoom ?? bucket.zoom,
          });
        }
        primitive.show = group.opacity > 0;
        if (bucket instanceof LineBucket)
          registerLinePaint(primitive, linePaintUniforms(clip!, 1, Color.WHITE, styleZoom ?? bucket.zoom));
        registerDrawBatch(primitive, {
          layerId: layer.id,
          tileId,
          kind: bucket instanceof FillExtrusionBucket
            ? 'extrusion'
            : 'pattern',
        });
        collection.add(primitive);
        const groupBytes = instances.reduce((bytes, instance) => bytes + geometryBytes(instance.geometry), 0);
        const pendingEntries = group.entries.slice(pendingOffset, pendingOffset + instances.length);
        pendingOffset += instances.length;
        for (const pending of pendingEntries) {
          entries.push({
            primitive,
            paintVisible: primitive.show,
            material: group.material,
            materialKey: group.materialKey,
            atlasKey: atlasState.key,
            atlasVersion,
            tileId,
            collection,
            id: pending.id,
            layer,
            styleZoom,
            styleRevision,
            styleMutationRevision,
            paintRevision,
            zoomDependentPaint,
            mode,
            layerKey,
            styleSignature: pending.styleSignature,
            bytes: groupBytes,
          });
        }
      }
    }
    return { entries };
  }

  removeTile(tileId: string): PatternTileUpdate {
    this._hiddenTiles.delete(tileId);
    const entries = this._tiles.get(tileId);
    // A retired tile dropped by direct removal (style teardown paths) must
    // release and destroy like an eviction, not leak.
    const evictedMaterials = this._evictRetiredEntry(tileId);
    if (!entries) {
      return { removed: [], added: [], removedMaterials: evictedMaterials };
    }
    const released = this._retireEntries(entries);
    this._tiles.delete(tileId);
    this._tileIdsCache = undefined;
    this._tileStates.delete(tileId);
    return {
      removed: released.removed,
      added: [],
      removedMaterials: [
        ...released.removedMaterials,
        ...evictedMaterials,
      ],
    };
  }

  /**
   * Maximum retired (out-of-view) tiles, mirroring
   * VectorTileRenderer.MAX_RETIRED_TILES. Retired entries keep their primitives
   * (detached from the layer collections) and shared atlas refs, so a
   * pan-back re-attaches without rebuilding or re-uploading.
   */
  static readonly MAX_RETIRED_TILES = 64;

  private _retired = new RetiredPool<PatternPrimitiveEntry[]>(PatternTileRenderer.MAX_RETIRED_TILES);

  /**
   * Take a retired entry, releasing and destroying it like an eviction.
   * @internal
   */
  private _evictRetiredEntry(tileId: string): Material[] {
    const retired = this._retired.take(tileId);
    return retired
      ? this._evictRetiredEntries(tileId, retired)
      : [];
  }

  /**
   * @internal
   */
  private _evictRetiredEntries(tileId: string, entries: PatternPrimitiveEntry[]): Material[] {
    // A completed state is owned by its live or pooled entries, including
    // legitimate empty tiles. Replacing a pooled owner must preserve the
    // state of a newer live/pooled owner with the same key.
    if (!this._tiles.has(tileId) && !this._retired.get(tileId)) {
      this._tileStates.delete(tileId);
    }
    return this._evictEntries(entries);
  }

  /**
   * Cache a live tile's entries out of the scene. Primitives detach from
   * their layer collections but stay alive under the entry's retained atlas
   * refs; returns only LRU-evicted materials for destruction (the detached
   * primitives are pooled, never destroyed - routing them through the
   * removal queue would destroy the pool).
   */
  retireTile(tileId: string): PatternTileUpdate {
    const entries = this._tiles.get(tileId);
    if (!entries) {
      // No live entries: a leftover retired entry is gone for good, release
      // it instead of dropping its refs silently.
      return {
        removed: [],
        added: [],
        removedMaterials: this._evictRetiredEntry(tileId),
      };
    }
    this.setTileVisible(tileId, true);
    const seen = new Set<Primitive>();
    for (const entry of entries) {
      if (seen.has(entry.primitive)) {
        continue;
      }
      seen.add(entry.primitive);
      entry.collection.remove(entry.primitive);
    }
    this._tiles.delete(tileId);
    this._tileIdsCache = undefined;
    // The pooled entries keep their completed state for a cheap restore.
    const removedMaterials: Material[] = [];
    for (const gone of this._retired.retire(tileId, entries)) {
      removedMaterials.push(...this._evictRetiredEntries(gone.key, gone.value));
    }
    return { removed: [], added: [], removedMaterials };
  }

  /**
   * Re-attach a retired tile's primitives to their layer collections.
   * Returns false when nothing was retired (caller falls through to a full
   * build). No rebuild, no re-upload: refs never left.
   */
  restoreTile(tileId: string): boolean {
    const entries = this._retired.take(tileId);
    if (!entries) {
      return false;
    }
    const seen = new Set<Primitive>();
    for (const entry of entries) {
      if (seen.has(entry.primitive)) {
        continue;
      }
      seen.add(entry.primitive);
      if (!entry.primitive.isDestroyed()) {
        entry.collection.add(entry.primitive);
      }
    }
    this._tiles.set(tileId, entries);
    this._tileIdsCache = undefined;
    return true;
  }

  /** Drop retired entries (style/layer change invalidates pooled paints). */
  clearRetired(): PatternTileUpdate {
    const removedMaterials: Material[] = [];
    for (const [tileId] of this._retired.entries()) {
      removedMaterials.push(...this._evictRetiredEntry(tileId));
    }
    return { removed: [], added: [], removedMaterials };
  }

  /**
   * Rescale the retired pool from the renderable footprint (see
   * retiredPoolCapacity); shrinking past the new capacity evicts
   * oldest-first for destruction.
   */
  setRetiredCapacity(capacity: number): PatternTileUpdate {
    const removedMaterials: Material[] = [];
    for (const gone of this._retired.setCapacity(capacity)) {
      removedMaterials.push(...this._evictRetiredEntries(gone.key, gone.value));
    }
    return { removed: [], added: [], removedMaterials };
  }

  /**
   * Release a retired entry for good: detach (no-op when already detached),
   * release shared refs, destroy the orphaned primitives, and return
   * orphaned materials for tileset destruction.
   * @internal
   */
  private _evictEntries(entries: PatternPrimitiveEntry[]): Material[] {
    const released = this._retireEntries(entries);
    for (const primitive of released.removed) {
      if (!primitive.isDestroyed()) {
        primitive.destroy();
      }
    }
    return released.removedMaterials;
  }

  /**
   * Detach entries' primitives from their collections and release their
   * material references. Shared by removeTile and by abandoning a staged
   * build (whose entries were assembled detached and must never reach the
   * tile maps). Atlas refs are released only for committed tiles: an
   * abandoned build never converted its build hold into per-primitive refs,
   * so releasing per entry would drive the shared count negative.
   * @internal
   */
  private _retireEntries(entries: PatternPrimitiveEntry[], releaseAtlasRefs = true): { removed: Primitive[]; removedMaterials: Material[] } {
    const removed: Primitive[] = [];
    const removedPrimitives = new Set<Primitive>();
    for (const entry of entries) {
      if (removedPrimitives.has(entry.primitive)) {
        continue;
      }
      removedPrimitives.add(entry.primitive);
      removed.push(entry.primitive);
      entry.collection.remove(entry.primitive);
    }

    const removedMaterials: Material[] = [];
    const atlasCounts = new Map<string, number>();
    const releasedPrimitives = new Set<Primitive>();
    for (const entry of entries) {
      if (releasedPrimitives.has(entry.primitive)) {
        continue;
      }
      releasedPrimitives.add(entry.primitive);
      if (releaseAtlasRefs) {
        atlasCounts.set(entry.atlasKey, (atlasCounts.get(entry.atlasKey) ?? 0) + 1);
      }
      const state = this._atlases.get(entry.atlasKey);
      const material = state && detachPatternMaterial(state, entry.materialKey);
      if (material) {
        removedMaterials.push(material);
      }
    }
    for (const [atlasKey, count] of atlasCounts) {
      const state = this._atlases.get(atlasKey);
      if (!state) {
        continue;
      }
      for (let i = 0; i < count; i++) {
        this._shared.release(atlasKey);
      }
      if (!this._shared.has(atlasKey)) {
        for (const material of state.materials.values()) {
          removedMaterials.push(material.material);
        }
        state.materials.clear();
        this._atlases.delete(atlasKey);
      }
    }
    return {
      removed,
      removedMaterials: [
        ...new Set(removedMaterials),
      ],
    };
  }

  /** Mandatory owner paint runs before cold submission and does not rebuild UVs. */
  updateCameraPaint(zoom: number, bearing?: number): void {
    this._cameraBearing = bearing;
    for (const collection of this._layerCollections.collections.values()) {
      for (let index = 0; index < collection.length; index++) {
        const primitive = collection.get(index) as Primitive;
        if (primitive instanceof FillGeometryPrimitive) {
          const fill = this._fillPaint.get(primitive);
          if (fill?.translation)
            fill.translation(zoom, bearing);
          else if (fill)
            primitive.updateCameraPaint(fill.layer, zoom, bearing);
        }
        const paint = this._extrusionPaint.get(primitive);
        if (!paint)
          continue;
        const translation = paint.frozen
          ? paint.translation!(zoom)
          : {
              pixels: paint.layer.paint.get('fill-extrusion-translate'),
              viewport: paint.layer.paint.get('fill-extrusion-translate-anchor') === 'viewport',
            };
        paint.appearance.setTranslation(translation.pixels, translation.viewport, zoom, bearing);
      }
    }
  }

  update(context: unknown, zoom: number, bearing = this._cameraBearing): void {
    this.updateCameraPaint(zoom, bearing);
    const metersPerPixel = lineGroundScale(zoom);
    const patternZoom = Math.max(0, Math.floor(zoom));
    for (const collection of this._layerCollections.collections.values()) {
      for (let index = 0; index < collection.length; index++) {
        const primitive = collection.get(index) as Primitive;
        const paint = linePaintForOwner(primitive);
        if (paint) {
          paint.metersPerPixel = metersPerPixel;
          paint.width = this.pixelRatio;
        }
        const line = this._linePaint.get(primitive);
        if (line && line.zoom !== zoom) {
          for (const instance of line.instances) {
            const style = line.evaluate.get((instance.id as PatternFeatureID).featureIndex)!(zoom);
            const value = [
              Math.max(0, style.widthPx),
              style.gapWidthPx,
              style.offsetPx,
              style.blurPx,
            ];
            if (primitive.ready)
              primitive.getGeometryInstanceAttributes(instance.id).lineWidth = value;
            else instance.attributes.lineWidth.value = value;
          }
          line.zoom = zoom;
        }
        const extrusion = this._extrusionPaint.get(primitive);
        if (extrusion && !extrusion.frozen && extrusion.lighting !== this.lighting) {
          extrusion.appearance.setLighting(this.lighting);
          extrusion.lighting = this.lighting;
        }
        const surface = this._surfaceCoordinates.get(primitive);
        if (surface && surface.zoom !== patternZoom) {
          const coordinates = patternTileCoordinates(surface.tileID, surface.rect, patternZoom);
          surface.uniforms.u_pattern_scale = coordinates.scale;
          surface.uniforms.u_pattern_offset.x = coordinates.offset[0];
          surface.uniforms.u_pattern_offset.y = coordinates.offset[1];
          surface.zoom = patternZoom;
        }
      }
    }
    this._shared.adopt(context as { [key: string]: unknown } | undefined);
  }

  clear(): PatternTileUpdate {
    for (const retained of this._retainedSurfaces)
      retained.release();
    const result: PatternTileUpdate = { removed: [], added: [], removedMaterials: [] };
    for (const tileId of [
      ...this._tiles.keys(),
    ]) {
      const update = this.removeTile(tileId);
      result.removed.push(...update.removed);
      result.removedMaterials.push(...update.removedMaterials);
    }
    const retired = this.clearRetired();
    result.removedMaterials.push(...retired.removedMaterials);
    return result;
  }
}

export function destroyPatternResources(update: PatternTileUpdate): void {
  for (const primitive of update.removed) {
    if (!primitive.isDestroyed()) {
      primitive.destroy();
    }
  }
  for (const material of new Set(update.removedMaterials)) {
    if (!material.isDestroyed()) {
      material.destroy();
    }
  }
}

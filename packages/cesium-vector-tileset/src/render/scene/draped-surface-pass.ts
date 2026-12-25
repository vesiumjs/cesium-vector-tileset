import type { BufferPolygonCollection, HeightReference as HeightReferenceType, SceneMode as SceneModeType, TilingScheme } from 'cesium';
import type { NativeRenderState } from '../../cesium-internals';
import type { VectorDrapingProvider } from '../vector/vector-tile-renderer';
import type { DrawBatch } from './draw-batch';
import type { DrawVisibility } from './draw-visibility';
import type { MemoryBudgetVisitor } from './gpu-memory-budget';
import type { RenderFrameState } from './render-frame';
import type { SceneTileId } from './scene-tile-id';
import type { TerrainMesh } from './terrain-height';
import type { RetainedSourceStyle } from './tile-residency';
import { BlendingState, BoundingSphere, Cartesian2, Cartesian3, Cartesian4, DepthFunction, HeightReference, Intersect, Matrix4, OrientedBoundingBox, Rectangle, SceneMode } from 'cesium';
import { ClearCommand, DrawCommand, EncodedCartesian3, GlobeSurfaceShaderSet, Pass, RenderState, ShaderProgram, ShaderSource, VectorCommon, VectorProvider } from '../../cesium-internals';
import { DrapedTerrain, fillCoverage } from './draped-fill-coverage';
import { drawBatchForOwner, registerDrawBatch } from './draw-batch';
import { DrawCommandReplay } from './draw-command-replay';
import { restorePickDepth } from './draw-commands';
import { GLOBE_SURFACE_DEPTH } from './terrain-atlas';

interface Texture { readonly sizeInBytes: number }
interface VectorData {
  show: boolean;
  hasPolygons: boolean;
  polygonRings?: readonly Float64Array[];
  collectionVersions: Map<BufferPolygonCollection, number>;
  widthTexture?: Texture;
  colorTexture?: Texture;
  pickColorTexture?: Texture;
  polygonEdgeTexture?: Texture;
  polygonEdgePrimitiveIndicesTexture?: Texture;
  polygonGridCellIndicesTexture?: Texture;
}
export interface DrapingProviderRuntime extends VectorDrapingProvider {
  tilingScheme: TilingScheme;
  antialias: boolean;
  makeClean: () => void;
  requestDataForRectangle: (rectangle: Rectangle, context: object, reference: HeightReferenceType) => VectorData;
  updateDataForRectangle: (rectangle: Rectangle, context: object, data: VectorData, reference: HeightReferenceType) => VectorData;
  releaseTileData: (data: VectorData) => void;
}
export interface SurfaceShaderSource { clone: () => SurfaceShaderSource }
interface Shader { fragmentShaderSource: { defines: string[] }; vertexShaderSource: { defines: string[] } }
interface SurfaceTile {
  readonly terrainData?: object;
  readonly tileBoundingRegion: { minimumHeight: number; maximumHeight: number };
  readonly renderedMesh: TerrainMesh & { encoding: { hasGeodeticSurfaceNormals: boolean } };
  vectorData?: VectorData;
  surfaceShader?: object;
}
export interface TerrainTile { rectangle: Rectangle; data: SurfaceTile }
interface SurfaceState {
  depthMask: boolean;
  depthTest: { enabled: boolean; func: number };
}
interface SurfaceCommand {
  boundingVolume?: BoundingSphere;
  owner?: object;
  pass: number;
  shaderProgram?: Shader;
  renderState?: SurfaceState;
  uniformMap?: Record<string, () => unknown>;
  castShadows?: boolean;
  receiveShadows?: boolean;
  pickId?: string;
}
interface TerrainCommand extends SurfaceCommand {
  owner: TerrainTile;
  shaderProgram: Shader;
  renderState: SurfaceState;
  uniformMap: Record<string, () => unknown>;
}
export interface SurfaceShaderSet {
  baseVertexShaderSource?: SurfaceShaderSource;
  baseFragmentShaderSource?: SurfaceShaderSource;
  getShaderProgram: (options: object) => Shader;
  destroy: () => void;
}
interface TileProvider {
  _surfaceShaderSet: SurfaceShaderSet;
  _clippingPlanes?: object;
  _clippingPolygons?: object;
}
interface SurfaceGlobe {
  readonly tilesLoaded?: boolean;
  render: (frame: RenderFrameState) => void;
  _surface: { _tilesToRender: readonly TerrainTile[]; _tileProvider: TileProvider };
}
export interface DrapedSurfaceScene {
  globe?: SurfaceGlobe;
  vectorProvider?: DrapingProviderRuntime;
  updateDerivedCommands?: (command: object) => void;
}

const FRAGMENT = `
in vec3 v_textureCoordinates;
uniform vec4 u_fillUv;
#ifdef TILE_LIMIT_RECTANGLE
uniform vec4 u_cartographicLimitRectangle;
#endif
#ifdef ENABLE_CLIPPING_PLANES
uniform highp sampler2D u_clippingPlanes;
uniform mat4 u_clippingPlanesMatrix;
#endif
void main() {
    #ifdef TILE_LIMIT_RECTANGLE
    if (v_textureCoordinates.x < u_cartographicLimitRectangle.x || v_textureCoordinates.x > u_cartographicLimitRectangle.z ||
        v_textureCoordinates.y < u_cartographicLimitRectangle.y || v_textureCoordinates.y > u_cartographicLimitRectangle.w) discard;
    #endif
    #ifdef ENABLE_CLIPPING_PLANES
    clip(gl_FragCoord, u_clippingPlanes, u_clippingPlanesMatrix);
    #endif
    #ifdef ENABLE_CLIPPING_POLYGONS
    bool inside = vectorClip(v_textureCoordinates.xy);
    #ifdef CLIPPING_INVERSE
    if (!inside) discard;
    #else
    if (inside) discard;
    #endif
    #endif
    vec2 uv = (v_textureCoordinates.xy - u_fillUv.xy) * u_fillUv.zw;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) discard;
    out_FragColor = vectorPolygonRender(uv, vec4(0.0));
}`;

// The globe depth already includes terrain exaggeration, clipping and the
// current frustum. Reconstruct geodetic offsets from the grid center, keeping
// the small camera-relative terms separate from Earth-sized coordinates.
const DEPTH_FRAGMENT = `
${GLOBE_SURFACE_DEPTH}
uniform vec3 u_centerHigh;
uniform vec3 u_centerLow;
uniform vec2 u_horizontal;
uniform vec4 u_latitude; // sin, cos, prime vertical radius N, eccentricity squared
uniform vec2 u_inverseSpan;

void main() {
    float depth = czm_unpackDepth(texelFetch(czm_globeDepthTexture, ivec2(gl_FragCoord.xy), 0));
    float resolved = cvt_groundDepth(depth);
    if (depth <= 0.0 || depth >= 1.0) discard;
    vec4 eye = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth);
    vec3 relative = (czm_encodedCameraPositionMCHigh - u_centerHigh)
        + (czm_encodedCameraPositionMCLow - u_centerLow)
        + czm_inverseViewRotation * (eye.xyz / eye.w);
    float east = dot(relative.xy, vec2(-u_horizontal.y, u_horizontal.x));
    float horizontal = dot(relative.xy, u_horizontal);
    float s = u_latitude.x;
    float c = u_latitude.y;
    float n = u_latitude.z;
    float e2 = u_latitude.w;
    float rho0 = n * c;
    float longitude = atan(east, rho0 + horizontal);
    if (abs(longitude) * u_inverseSpan.x > 0.5) discard;
    float rho = length(vec2(rho0 + horizontal, east));
    // Rationalize rho - rho0 to retain precision near the grid center.
    float dr = (horizontal * (2.0 * rho0 + horizontal) + east * east) / (rho + rho0);
    // Geodetic latitude satisfies tan(phi) = (z + e² N sin(phi)) / rho.
    // Iterate on the small change in N sin(phi) from the reference latitude.
    float dz = relative.z;
    for (int i = 0; i < 3; ++i) {
        float lengthDelta = (dr * (2.0 * rho0 + dr) + dz * (2.0 * n * s + dz))
            / (length(vec2(rho, n * s + dz)) + n);
        float ds = (dz - s * lengthDelta) / (n + lengthDelta);
        float ratio = e2 * ds * (2.0 * s + ds) / (1.0 - e2 * s * s);
        float scale = sqrt(1.0 - ratio);
        dz = relative.z + e2 * n * (ds + s * ratio / (1.0 + scale)) / scale;
    }
    float latitude = atan(dz * c - dr * s, n + dr * c + dz * s);
    vec2 uv = vec2(longitude, latitude) * u_inverseSpan + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) discard;
    gl_FragDepth = resolved;
    out_FragColor = vectorPolygonRender(uv, vec4(0.0));
}`;

export interface DepthCommand extends SurfaceCommand {
  shaderProgram: Shader & { destroy: () => void };
}
interface DepthContext {
  depthTexture: boolean;
  getViewportQuadVertexArray: () => object;
}

const textureFields = [
  'colorTexture',
  'pickColorTexture',
  'polygonEdgeTexture',
  'polygonEdgePrimitiveIndicesTexture',
  'polygonGridCellIndicesTexture',
  'widthTexture',
] as const;
const textureUniforms = [
  'u_vectorColorTexture',
  'u_vectorPickColorTexture',
  'u_vectorPolygonEdgeTexture',
  'u_vectorPolygonEdgePrimitiveIndicesTexture',
  'u_vectorPolygonGridCellIndicesTexture',
  'u_vectorWidthTexture',
] as const;
const scratchIntersection = new Rectangle();
const sceneHubs = new WeakMap<object, SceneHub>();

/**
 * `RenderState.fromCache` serializes its argument to look up the cache and
 * adds a reference that is never released, so derived states are resolved
 * once: the slot state once, and the per-terrain-command state once per
 * terrain source state (itself a cached, immutable RenderState).
 */
// VectorCommon.vectorAlphaOver returns straight RGB even for translucent fills.
// Both the depth quad and terrain mesh use that same fragment output.
const surfaceDepthTest = { enabled: true, func: DepthFunction.LESS_OR_EQUAL };
let slotRenderState: NativeRenderState | undefined;
const drapedRenderStates = new WeakMap<SurfaceState, NativeRenderState>();

function drapedRenderState(source: SurfaceState): NativeRenderState {
  let state = drapedRenderStates.get(source);
  if (!state) {
    state = RenderState.fromCache({
      ...source,
      depthTest: surfaceDepthTest,
      depthMask: false,
      blending: BlendingState.ALPHA_BLEND,
    });
    drapedRenderStates.set(source, state);
  }
  return state;
}

interface FillLookup {
  members: readonly BufferPolygonCollection[];
  provider: DrapingProviderRuntime;
  rectangle: Rectangle;
  radius: number;
  data: VectorData;
  surfaces: Map<TerrainTile, SurfaceEntry>;
  clip: Cartesian4;
  coverage?: ReturnType<typeof fillCoverage>;
  quad?: DepthCommand;
  logDepth?: boolean;
}

function drapedBatch(collection: BufferPolygonCollection) {
  const batch = drawBatchForOwner(collection);
  if (batch?.kind !== 'fill' || !batch.drape)
    throw new Error('A draped polygon collection requires its source tile rectangle');
  return { tileId: batch.tileId, ...batch.drape };
}

// Drape rings are clipped in source-tile coordinates. A sphere projected
// back onto the globe can cut off corners of large or high-latitude tiles.
function lookupRectangle(collection: BufferPolygonCollection, scheme: TilingScheme): Rectangle {
  const { rectangle, radius } = drapedBatch(collection);
  const bounds = collection.boundingVolume;
  if (radius === bounds.radius)
    return rectangle;
  // FillBufferPaint expands the sphere when translating the source rings.
  return Rectangle.union(rectangle, Rectangle.fromBoundingSphere(bounds, scheme.ellipsoid));
}

const scratchBox = new OrientedBoundingBox();
const scratchProjection = new Matrix4();

const DEPTH_VERTEX = `
in vec4 position;
uniform vec4 u_fillClip;
void main() {
    gl_Position = vec4(mix(u_fillClip.xy, u_fillClip.zw, position.xy * 0.5 + 0.5), 0.0, 1.0);
}`;

function depthCommand(lookup: FillLookup, context: DepthContext, logDepth: boolean, slot: SurfaceCommand): DepthCommand {
  if (lookup.quad && lookup.logDepth === logDepth)
    return lookup.quad;
  lookup.quad?.shaderProgram.destroy();
  const { rectangle, provider } = lookup;
  const { ellipsoid } = provider.tilingScheme;
  const center = Rectangle.center(rectangle);
  const position = ellipsoid.cartographicToCartesian(center);
  const encoded = EncodedCartesian3.fromCartesian(position, {
    high: new Cartesian3(),
    low: new Cartesian3(),
  });
  const horizontal = new Cartesian2(Math.cos(center.longitude), Math.sin(center.longitude));
  const e2 = 1 - ellipsoid.radiiSquared.z / ellipsoid.radiiSquared.x;
  const sin = Math.sin(center.latitude);
  const latitude = new Cartesian4(sin, Math.cos(center.latitude), ellipsoid.radii.x / Math.sqrt(1 - e2 * sin * sin), e2);
  const inverseSpan = new Cartesian2(1 / rectangle.width, 1 / rectangle.height);
  const uniformMap: Record<string, () => unknown> = {
    u_fillClip: () => lookup.clip,
    u_centerHigh: () => encoded.high,
    u_centerLow: () => encoded.low,
    u_horizontal: () => horizontal,
    u_latitude: () => latitude,
    u_inverseSpan: () => inverseSpan,
  };
  for (const [index, field] of textureFields.entries())
    uniformMap[textureUniforms[index]] = () => lookup.data[field];
  const defines = ['HAS_VECTOR_POLYGONS'];
  if (logDepth)
    defines.push('LOG_DEPTH_READ_ONLY');
  lookup.logDepth = logDepth;
  lookup.quad = new DrawCommand({
    vertexArray: context.getViewportQuadVertexArray(),
    cull: false,
    shaderProgram: ShaderProgram.fromCache({
      context,
      vertexShaderSource: DEPTH_VERTEX,
      fragmentShaderSource: new ShaderSource({
        sources: [VectorCommon, DEPTH_FRAGMENT],
        defines,
      }),
      attributeLocations: { position: 0 },
    }),
    owner: slot.owner,
    pass: Pass.OPAQUE,
    renderState: slotRenderState,
    uniformMap,
  });
  lookup.quad.pickId = 'vectorPickColorOver(vec4(0.0))';
  return lookup.quad;
}

function releaseLookup(lookup: FillLookup): void {
  lookup.quad?.shaderProgram.destroy();
  lookup.provider.releaseTileData(lookup.data);
}

interface SurfaceEntry {
  uv: Cartesian4;
  surface?: SurfaceTile;
  replay?: DrawCommandReplay;
  uniformSource?: object;
  uniformMap?: Record<string, () => unknown>;
}
interface Run {
  id: number;
  layerId: string;
  style?: RetainedSourceStyle;
  shaderSet?: SurfaceShaderSet;
  slot: SurfaceCommand;
  entries: Map<BufferPolygonCollection, FillLookup>;
  output: SurfaceCommand[];
  nextPosition: number;
  sourceOrder: BufferPolygonCollection[];
  layerIndex: number;
  position: number;
  translated: boolean;
  groups: Map<BufferPolygonCollection, BufferPolygonCollection[]>;
}

function sameCollections(a: readonly BufferPolygonCollection[], b: readonly BufferPolygonCollection[]): boolean {
  return a.length === b.length && a.every((member, index) => member === b[index]);
}

// Native composites in registration order. Moving later fills to the first
// slot for their tile is safe only across disjoint tiles. Retain the original
// layer-major order during parent/child overlap and for translated geometry.
function groupFills(runs: readonly Run[]): void {
  if (runs.length === 1) {
    const run = runs[0];
    for (const collection of run.sourceOrder)
      run.groups.set(collection, [collection]);
    return;
  }
  const tiles = new Map<SceneTileId, { rectangle: Rectangle; overlap: boolean; members: BufferPolygonCollection[] }>();
  for (const run of runs) {
    for (const collection of run.sourceOrder) {
      const { tileId, rectangle } = drapedBatch(collection);
      const tile = tiles.get(tileId);
      if (tile) {
        tile.members.push(collection);
      }
      else {
        tiles.set(tileId, {
          rectangle,
          overlap: false,
          members: [collection],
        });
      }
    }
  }
  // Limit invalidation to overlapping footprints as LOD replacements arrive.
  // A rectangle spanning the date line can also intersect the western end.
  const sorted = [
    ...tiles.values(),
  ].sort((a, b) => a.rectangle.west - b.rectangle.west);
  const wraps = sorted.some(({ rectangle }) => rectangle.east < rectangle.west);
  for (let i = 0; i < sorted.length; i++) {
    const tile = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      if (!wraps && sorted[j].rectangle.west >= tile.rectangle.east)
        break;
      if (Rectangle.intersection(tile.rectangle, sorted[j].rectangle, scratchIntersection)) {
        tile.overlap = true;
        sorted[j].overlap = true;
      }
    }
  }
  for (const run of runs) {
    for (const collection of run.sourceOrder) {
      const tile = tiles.get(drawBatchForOwner(collection)!.tileId!)!;
      if (tile.overlap)
        run.groups.set(collection, [collection]);
      else if (tile.members[0] === collection)
        run.groups.set(collection, tile.members);
    }
  }
}

/**
 * One hook per scene routes owned terrain colors out of Native's fused surface.
 *
 * Cesium bakes every terrain-clamped BufferPolygonCollection into the globe's
 * own surface textures and draws them in the GLOBE pass, so style paint order
 * against backgrounds, rasters and other layers is lost, and Cesium has no
 * public hook to order those contributions. This hub therefore replaces two
 * instance methods for the scene's lifetime: `VectorProvider.markForFrame`
 * (keep owned collections out of the terrain bake) and `Globe.render` (re-emit
 * the owned terrain draws in ordered runs). Every tileset in the scene shares
 * the hub; the originals are restored when the last owner releases it or the
 * scene swaps its provider or globe. These are Cesium internals, so each
 * Cesium upgrade must re-verify draped rendering.
 */
class SceneHub {
  readonly slots = new Map<SurfaceCommand, Run>();
  readonly terrain = new DrapedTerrain();
  readonly scene: DrapedSurfaceScene;
  provider: DrapingProviderRuntime;
  readonly owners = new Set<DrapedSurfacePass>();
  readonly collections = new Map<BufferPolygonCollection, DrapedSurfacePass>();
  private _mark: DrapingProviderRuntime['markForFrame'];
  private _globe?: SurfaceGlobe;
  private _render?: SurfaceGlobe['render'];
  private readonly _output: SurfaceCommand[] = [];
  private _routingDirty = false;
  private readonly _globeBounds = new BoundingSphere();

  constructor(scene: DrapedSurfaceScene, provider: DrapingProviderRuntime) {
    this.scene = scene;
    this.provider = provider;
    this._mark = provider.markForFrame;
    provider.markForFrame = this._markOwned;
    this.syncGlobe();
  }

  private _markOwned: DrapingProviderRuntime['markForFrame'] = (collection, frameNumber, reference) => {
    const owner = this.collections.get(collection);
    // CLAMP_TO_GROUND keeps the existing model backend. Only its terrain
    // contribution moves to an ordered run; models remain explicitly pending.
    if (owner) {
      if (reference === HeightReference.CLAMP_TO_TERRAIN)
        return;
      if (reference === HeightReference.CLAMP_TO_GROUND)
        reference = HeightReference.CLAMP_TO_3D_TILE;
    }
    this._mark.call(this.provider, collection, frameNumber, reference);
  };

  markModel(collection: BufferPolygonCollection, frameNumber: number, reference: HeightReferenceType): void {
    this._markOwned(collection, frameNumber, reference);
  }

  claim(collection: BufferPolygonCollection, owner: DrapedSurfacePass): void {
    this.provider.remove(collection);
    this.collections.set(collection, owner);
    this._routingDirty = true;
  }

  syncGlobe(): void {
    const provider = this.scene.vectorProvider!;
    const providerChanged = this.provider !== provider;
    if (this._globe === this.scene.globe && !providerChanged)
      return;
    if (this._globe && this._globe.render === this._renderOwned)
      this._globe.render = this._render!;
    for (const owner of this.owners)
      owner.releaseSurfaces();
    if (providerChanged) {
      if (this.provider.markForFrame === this._markOwned)
        this.provider.markForFrame = this._mark;
      for (const collection of this.collections.keys()) {
        this.provider.remove(collection);
        provider.remove(collection);
      }
      this.provider = provider;
      this._mark = provider.markForFrame;
      provider.markForFrame = this._markOwned;
      this._routingDirty = true;
    }
    this._globe = this.scene.globe;
    this._render = this._globe?.render;
    if (this._globe)
      this._globe.render = this._renderOwned;
  }

  private _renderOwned = (frame: RenderFrameState): void => {
    if (this._routingDirty && frame.context) {
      // Native beginFrame precedes primitive updates. On scene/globe handoff
      // it may already have baked an owned collection into terrain. Re-bake
      // only packets that actually contain it, before Native emits commands.
      for (const tile of this._globe!._surface._tilesToRender) {
        const data = tile.data.vectorData;
        if (data && data.collectionVersions.size && Array.from(data.collectionVersions.keys()).some(collection => this.collections.has(collection))) {
          this.provider.releaseTileData(data);
          tile.data.vectorData = this.provider.requestDataForRectangle(tile.rectangle, frame.context, HeightReference.CLAMP_TO_TERRAIN);
        }
      }
      // Leave Native's dirty regions intact for loaded, unrendered packets.
      this._routingDirty = false;
    }
    const first = frame.commandList?.length ?? 0;
    this._render!.call(this._globe, frame);
    const commands = frame.commandList as SurfaceCommand[] | undefined;
    if (!commands)
      return;
    const terrain: TerrainCommand[] = [];
    let hasModels = false;
    const tiles = new Set<TerrainTile>();
    for (let index = first; index < commands.length; index++) {
      const command = commands[index];
      if (command.pass === Pass.CESIUM_3D_TILE)
        hasModels = true;
      if (command.pass !== Pass.GLOBE)
        continue;
      const source = command as TerrainCommand;
      // A terrain tile can emit several imagery commands with the same VA.
      if (!tiles.has(source.owner)) {
        tiles.add(source.owner);
        terrain.push(source);
      }
    }
    // Unbounded screen quads force View.createPotentiallyVisibleSet to
    // partition the entire camera range, repeating all fills in empty bins.
    // These two passes only read globe depth. Cover every terrain command,
    // including skirts and exaggerated meshes, with one shared sphere.
    let bounds: BoundingSphere | undefined;
    if (frame.passes?.render && !frame.passes.pick) {
      for (const command of terrain) {
        if (!command.boundingVolume) {
          bounds = undefined;
          break;
        }
        bounds = bounds
          ? BoundingSphere.union(bounds, command.boundingVolume, bounds)
          : BoundingSphere.clone(command.boundingVolume, this._globeBounds);
      }
    }
    let hasFills = false;
    // Promoted symbols keep their array slots but Cesium executes OVERLAY
    // after all opaque commands. Counting those slots as barriers repeatedly
    // splits and re-bakes the same terrain grids as labels appear and fade.
    let position = 0;
    for (let index = 0; index < first; index++) {
      const command = commands[index];
      if (command.pass === Pass.OVERLAY)
        continue;
      if (command.pass === Pass.CESIUM_3D_TILE)
        hasModels = true;
      const run = this.slots.get(command);
      if (run) {
        hasFills = true;
        run.nextPosition = position;
      }
      position++;
      if (command.pass === Pass.TERRAIN_CLASSIFICATION && drawBatchForOwner(command.owner)?.kind === 'background')
        command.boundingVolume = bounds;
    }
    // Even a wholly culled run must release its previous lookup textures.
    for (const owner of this.owners)
      owner.syncGroups();
    if (!hasFills) {
      this.terrain.clear();
      return;
    }
    // 3D Tiles can overwrite globe depth before OPAQUE. Only replaying
    // terrain itself can keep model and terrain fills separate in that case.
    const view = frame.camera.viewMatrix;
    const context = frame.context as DepthContext | undefined;
    const useDepth = !hasModels && view instanceof Matrix4 && context?.depthTexture && frame.passes?.render && !frame.passes.pick;
    const projection = useDepth
      ? Matrix4.multiply(frame.camera.frustum.projectionMatrix, view, scratchProjection)
      : undefined;
    this.terrain.update(frame, tiles, this.provider.tilingScheme.ellipsoid, !!projection && !!this._globe!.tilesLoaded);
    for (const owner of this.owners)
      owner.resolve(frame, terrain, this._globe!, projection, bounds);
    // Expand the reserved slots in order, leaving unrelated commands intact.
    const output = this._output;
    for (const command of commands) {
      const run = this.slots.get(command);
      if (run) {
        for (const draw of run.output)
          output.push(draw);
        run.output.length = 0;
      }
      else {
        output.push(command);
      }
    }
    commands.length = output.length;
    for (let i = 0; i < output.length; i++)
      commands[i] = output[i];
    output.length = 0;
  };

  detach(owner: DrapedSurfacePass): void {
    this.owners.delete(owner);
    if (this.owners.size)
      return;
    if (this.provider.markForFrame === this._markOwned)
      this.provider.markForFrame = this._mark;
    if (this._globe && this._globe.render === this._renderOwned)
      this._globe.render = this._render!;
    sceneHubs.delete(this.scene);
  }
}

/** Owner-scoped terrain lookup resources and their ordered submission slots. */
export class DrapedSurfacePass {
  private readonly _memoryChanged: () => void;
  private _hub?: SceneHub;
  private readonly _collections = new Map<BufferPolygonCollection, number>();
  private readonly _runs: Run[] = [];
  private _nextRun = 0;
  private _groupsDirty = false;
  private _memoryBytes = 0;
  private _memoryDirty = false;

  readonly provider: VectorDrapingProvider = {
    markForFrame: (collection, frameNumber, heightReference) => {
      const hub = this._hub!;
      if (!this._collections.has(collection)) {
        // Replace a possibly pre-existing automatic Native registration,
        // including its target, before the next terrain lookup is baked.
        hub.claim(collection, this);
      }
      this._collections.set(collection, frameNumber);
      hub.markModel(collection, frameNumber, heightReference);
    },
    remove: (collection) => {
      this._collections.delete(collection);
      this._hub?.collections.delete(collection);
      this._hub?.provider.remove(collection);
    },
  };

  constructor(memoryChanged: () => void) {
    this._memoryChanged = memoryChanged;
  }

  bind(scene: DrapedSurfaceScene | undefined, mode: SceneModeType, reference: HeightReferenceType): VectorDrapingProvider | undefined {
    const terrain = mode === SceneMode.SCENE3D && scene?.globe && scene.vectorProvider
      && (reference === HeightReference.CLAMP_TO_TERRAIN || reference === HeightReference.CLAMP_TO_GROUND);
    if (!terrain) {
      this.release();
      return scene?.vectorProvider;
    }
    if (this._hub?.scene !== scene) {
      this.release();
      let hub = sceneHubs.get(scene);
      if (!hub) {
        hub = new SceneHub(scene, scene.vectorProvider!);
        sceneHubs.set(scene, hub);
      }
      this._hub = hub;
      hub.owners.add(this);
    }
    this._hub!.syncGlobe();
    return this.provider;
  }

  prepare(frame: RenderFrameState, visibility: DrawVisibility): void {
    if (!this._hub || !frame.commandList || frame.frameNumber === undefined)
      return;
    const groups = new Map<Run, BufferPolygonCollection[]>();
    for (const [collection, frameNumber] of this._collections) {
      const batch = drawBatchForOwner(collection);
      if (frameNumber !== frame.frameNumber || !collection.show || !batch || visibility.hides(batch)) {
        continue;
      }
      const style = visibility.retainedStyleOf(batch);
      let run = this._runs.find(candidate => candidate.layerId === batch.layerId && candidate.style === style);
      if (!run) {
        run = {
          id: ++this._nextRun,
          layerId: batch.layerId,
          style,
          slot: new ClearCommand({ pass: Pass.OPAQUE }),
          entries: new Map(),
          sourceOrder: [],
          groups: new Map(),
          layerIndex: -1,
          position: -1,
          nextPosition: -1,
          output: [],
          translated: false,
        };
        this._runs.push(run);
        this._hub.slots.set(run.slot, run);
      }
      const group = groups.get(run) ?? [];
      group.push(collection);
      groups.set(run, group);
    }
    for (const run of [...this._runs]) {
      const group = groups.get(run);
      if (!group) {
        this._groupsDirty = true;
        this._releaseRun(run);
        this._runs.splice(this._runs.indexOf(run), 1);
        continue;
      }
      group.sort((a, b) => {
        const aRank = visibility.tileRanks.get(drawBatchForOwner(a)!.tileId!);
        const bRank = visibility.tileRanks.get(drawBatchForOwner(b)!.tileId!);
        return aRank === undefined || bRank === undefined
          ? 0
          : bRank - aRank;
      });
      const translated = group.some((collection) => {
        const batch = drawBatchForOwner(collection);
        return batch?.kind !== 'fill' || batch.drape?.radius !== collection.boundingVolume.radius;
      });
      const layerIndex = (run.style?.layerOrder ?? visibility.layerOrder).get(run.layerId) ?? -1;
      this._groupsDirty ||= run.layerIndex !== layerIndex || run.translated !== translated || !sameCollections(group, run.sourceOrder);
      run.layerIndex = layerIndex;
      run.translated = translated;
      run.sourceOrder = group;
      const owner = run.slot.owner ??= {};
      // Filtering uses each real tile above, before grouping. The surviving
      // representative also carries the exact held source/style identity.
      registerDrawBatch(owner, {
        ...drawBatchForOwner(group[0])!,
        kind: 'fill',
      } as DrawBatch);
      run.slot.renderState = slotRenderState ??= RenderState.fromCache({
        depthTest: surfaceDepthTest,
        depthMask: false,
        blending: BlendingState.ALPHA_BLEND,
      });
      frame.commandList.push(run.slot);
    }
    this._updateMemory();
  }

  // Only the sorted command list reveals barriers such as an intervening
  // outline or a different tileset. Reuse groups on camera-only frames.
  syncGroups(): void {
    for (const run of this._runs) {
      this._groupsDirty ||= run.position !== run.nextPosition;
      run.position = run.nextPosition;
      run.nextPosition = -1;
      run.output.length = 0;
    }
    if (!this._groupsDirty)
      return;
    this._groupsDirty = false;
    for (const run of this._runs)
      run.groups.clear();
    const ordered = this._runs.filter(run => run.position >= 0).sort((a, b) => a.position - b.position);
    for (let start = 0; start < ordered.length;) {
      const first = ordered[start];
      let end = start + 1;
      // A culled layer may reappear on the next frame. Keep its boundary
      // even while it has no commands, to avoid rebuilding unrelated tiles.
      while (end < ordered.length && first.layerIndex >= 0 && !first.translated && !ordered[end].translated
        && ordered[end].style === first.style && ordered[end].layerIndex === ordered[end - 1].layerIndex + 1
        && ordered[end].position === ordered[end - 1].position + 1) {
        end++;
      }
      groupFills(ordered.slice(start, end));
      start = end;
    }
    for (const run of this._runs) {
      for (const [collection, lookup] of run.entries) {
        const members = run.groups.get(collection);
        if (!members || !sameCollections(members, lookup.members)) {
          releaseLookup(lookup);
          run.entries.delete(collection);
          this._memoryDirty = true;
        }
      }
    }
    if (!ordered.length)
      this._updateMemory();
  }

  resolve(frame: RenderFrameState, terrain: readonly TerrainCommand[], globe: SurfaceGlobe, projection?: Matrix4, globeBounds?: BoundingSphere): void {
    const logDepth = !!(frame as RenderFrameState & { useLogDepth?: boolean }).useLogDepth;
    const hub = this._hub!;
    for (const run of this._runs) {
      if (run.position < 0)
        continue;
      const { output } = run;
      if (!frame.context || frame.frameNumber === undefined)
        continue;
      const { tilingScheme, antialias } = hub.provider;
      // A coarse terrain tile can cover thousands of source tiles. Keep
      // source-local grids across terrain refinements to avoid crowding
      // unrelated edges into a few cells of the terrain grid.
      for (const [collection, members] of run.groups) {
        let lookup = run.entries.get(collection);
        const bounds = collection.boundingVolume;
        if (!lookup) {
          // This private provider owns exactly this immutable group. A
          // membership or order change replaces the whole lookup. Native
          // still checks every baked version, including drillPick changes.
          const provider = new VectorProvider({ tilingScheme, antialias });
          for (const member of members)
            provider.markForFrame(member, frame.frameNumber, HeightReference.CLAMP_TO_TERRAIN);
          provider.makeClean();
          const rectangle = lookupRectangle(collection, tilingScheme);
          lookup = {
            members,
            provider,
            rectangle,
            radius: bounds.radius,
            data: provider.requestDataForRectangle(rectangle, frame.context, HeightReference.CLAMP_TO_TERRAIN),
            surfaces: new Map(),
            clip: new Cartesian4(),
          };
          run.entries.set(collection, lookup);
          this._memoryDirty = true;
        }
        else {
          // Native checks the baked versions of every collection, including
          // per-feature changes to show during drillPick.
          if (lookup.radius !== bounds.radius) {
            lookup.radius = bounds.radius;
            lookup.rectangle = lookupRectangle(collection, tilingScheme);
            lookup.surfaces.clear();
            lookup.quad?.shaderProgram.destroy();
            lookup.quad = undefined;
          }
          const data = lookup.provider.updateDataForRectangle(lookup.rectangle, frame.context, lookup.data, HeightReference.CLAMP_TO_TERRAIN);
          if (data !== lookup.data) {
            lookup.data = data;
            this._memoryDirty = true;
            lookup.coverage = undefined;
          }
        }
        for (const tile of lookup.surfaces.keys()) {
          if (!hub.terrain.regions.has(tile))
            lookup.surfaces.delete(tile);
        }
        if (!lookup.data.show || !lookup.data.hasPolygons)
          continue;
        const coverage = lookup.coverage ??= fillCoverage(lookup.rectangle, lookup.data.polygonRings);
        if (projection) {
          if (hub.terrain.project(coverage, lookup.clip, projection, frame.context)) {
            const quad = depthCommand(lookup, frame.context as DepthContext, logDepth, run.slot);
            quad.boundingVolume = globeBounds;
            output.push(quad);
          }
          continue;
        }
        const rect = lookup.rectangle;
        // Do not retain old quadtree tiles when 3D Tiles takes over depth.
        if (coverage.revision !== hub.terrain.revision) {
          coverage.boxes.clear();
          coverage.local = undefined;
        }
        for (const source of terrain) {
          const tile = source.owner;
          // Pick uses a narrow frustum. Bound the actual intersection rather
          // than the entire terrain command, including its exaggerated relief.
          if (!Rectangle.intersection(tile.rectangle, coverage.rectangle, scratchIntersection))
            continue;
          if (frame.cullingVolume) {
            const region = tile.data.tileBoundingRegion;
            OrientedBoundingBox.fromRectangle(scratchIntersection, region.minimumHeight, region.maximumHeight, tilingScheme.ellipsoid, scratchBox);
            if (frame.cullingVolume.computeVisibility(scratchBox) === Intersect.OUTSIDE)
              continue;
          }
          let entry = lookup.surfaces.get(tile);
          if (!entry) {
            const surface = tile.rectangle;
            // Choose the longitude copy nearest the terrain tile at the date line.
            const delta = rect.west - surface.west;
            const west = delta - Math.round((delta + (rect.width - surface.width) / 2) / (2 * Math.PI)) * 2 * Math.PI;
            entry = {
              uv: new Cartesian4(west / surface.width, (rect.south - surface.south) / surface.height, surface.width / rect.width, surface.height / rect.height),
            };
            lookup.surfaces.set(tile, entry);
          }
          if (!run.shaderSet) {
            run.shaderSet = new GlobeSurfaceShaderSet();
            run.shaderSet.baseVertexShaderSource = globe._surface._tileProvider._surfaceShaderSet.baseVertexShaderSource!.clone();
            run.shaderSet.baseFragmentShaderSource = new ShaderSource({
              sources: [FRAGMENT],
            });
          }
          // renderedMesh is a Native prototype getter over mesh/vertexArray/fill.
          entry.surface ??= Object.assign(Object.create(tile.data) as SurfaceTile, { surfaceShader: undefined });
          entry.surface.vectorData = lookup.data;
          const defines = source.shaderProgram.fragmentShaderSource.defines;
          const tileProvider = globe._surface._tileProvider;
          const shader = run.shaderSet.getShaderProgram({
            frameState: frame,
            surfaceTile: entry.surface,
            numberOfDayTextures: 0,
            applyVectors: true,
            vectorAntialias: antialias,
            hasGeodeticSurfaceNormals: tile.data.renderedMesh.encoding.hasGeodeticSurfaceNormals,
            hasExaggeration: source.shaderProgram.vertexShaderSource.defines.includes('EXAGGERATION'),
            clippedByBoundaries: defines.includes('TILE_LIMIT_RECTANGLE'),
            enableClippingPlanes: defines.includes('ENABLE_CLIPPING_PLANES'),
            clippingPlanes: tileProvider._clippingPlanes,
            enableClippingPolygons: defines.includes('ENABLE_CLIPPING_POLYGONS'),
            clippingPolygons: tileProvider._clippingPolygons,
          });
          entry.replay ??= new DrawCommandReplay(source);
          const command = entry.replay.update(source) as SurfaceCommand;
          command.owner = run.slot.owner;
          command.pass = Pass.OPAQUE;
          command.shaderProgram = shader;
          command.castShadows = false;
          command.receiveShadows = false;
          command.pickId = 'vectorPickColorOver(vec4(0.0))';
          command.renderState = drapedRenderState(source.renderState);
          if (entry.uniformSource !== source.uniformMap) {
            entry.uniformSource = source.uniformMap;
            entry.uniformMap = {
              ...source.uniformMap,
              u_fillUv: () => entry.uv,
            };
            for (let index = 0; index < textureFields.length; index++) {
              const field = textureFields[index];
              entry.uniformMap[textureUniforms[index]] = () => lookup.data[field];
            }
          }
          command.uniformMap = entry.uniformMap;
          const scene = hub.scene;
          if (frame.passes?.pick && scene.updateDerivedCommands) {
            scene.updateDerivedCommands(command);
            restorePickDepth(command);
          }
          output.push(command);
        }
      }
    }
    this._updateMemory();
  }

  readonly visitMemoryEntries = (visit: MemoryBudgetVisitor): void => {
    for (const run of this._runs) {
      const textures = new Set<Texture>();
      for (const entry of run.entries.values()) {
        for (const field of textureFields) {
          const texture = entry.data[field];
          if (texture)
            textures.add(texture);
        }
      }
      let bytes = 0;
      for (const texture of textures)
        bytes += texture.sizeInBytes;
      if (bytes)
        visit(`drape/${run.id}`, bytes, true);
    }
  };

  private _updateMemory(): void {
    if (!this._memoryDirty)
      return;
    this._memoryDirty = false;
    let bytes = 0;
    this.visitMemoryEntries((_key, size) => {
      bytes += size;
    });
    if (bytes !== this._memoryBytes) {
      this._memoryBytes = bytes;
      this._memoryChanged();
    }
  }

  private _releaseRun(run: Run): void {
    this._hub!.slots.delete(run.slot);
    this._memoryDirty ||= run.entries.size > 0;
    for (const entry of run.entries.values())
      releaseLookup(entry);
    run.entries.clear();
    run.shaderSet?.destroy();
    run.shaderSet = undefined;
  }

  releaseSurfaces(): void {
    for (const run of this._runs)
      this._releaseRun(run);
    this._runs.length = 0;
    this._updateMemory();
  }

  release(): void {
    for (const collection of this._collections.keys()) {
      this._hub?.provider.remove(collection);
      this._hub?.collections.delete(collection);
    }
    this._collections.clear();
    this.releaseSurfaces();
    this._hub?.detach(this);
    this._hub = undefined;
  }
}

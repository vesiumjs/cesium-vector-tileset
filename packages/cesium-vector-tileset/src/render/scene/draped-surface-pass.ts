import type { BufferPolygonCollection, HeightReference as HeightReferenceType, SceneMode as SceneModeType, TilingScheme } from 'cesium';
import type { NativeRenderState } from '../../cesium-internals';
import type { VectorDrapingProvider } from '../vector/vector-tile-renderer';
import type { DrawBatch } from './draw-batch';
import type { DrawCommands } from './draw-commands';
import type { DrawVisibility } from './draw-visibility';
import type { MemoryBudgetVisitor } from './gpu-memory-budget';
import type { RenderFrameState } from './render-frame';
import type { RetainedSourceStyle } from './tile-residency';
import { BlendingState, Cartesian2, Cartesian3, Cartesian4, DepthFunction, HeightReference, Intersect, Matrix4, OrientedBoundingBox, Rectangle, SceneMode } from 'cesium';
import { ClearCommand, DrawCommand, EncodedCartesian3, GlobeSurfaceShaderSet, Pass, RenderState, ShaderProgram, ShaderSource, VectorCommon, VectorProvider } from '../../cesium-internals';
import { drawBatchForOwner, registerDrawBatch } from './draw-batch';
import { DrawCommandReplay } from './draw-command-replay';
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
  readonly tileBoundingRegion: { minimumHeight: number; maximumHeight: number };
  readonly renderedMesh: { encoding: { hasGeodeticSurfaceNormals: boolean } };
  vectorData?: VectorData;
  surfaceShader?: object;
}
interface TerrainTile { rectangle: Rectangle; data: SurfaceTile }
interface SurfaceState {
  depthMask: boolean;
  depthTest: { enabled: boolean; func: number };
}
interface SurfaceCommand {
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

interface CollectionEntry { frameNumber: number; heightReference: HeightReferenceType }
interface FillLookup {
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

// Drape rings are clipped in source-tile coordinates. A sphere projected
// back onto the globe can cut off corners of large or high-latitude tiles.
function lookupRectangle(collection: BufferPolygonCollection, scheme: TilingScheme): Rectangle {
  const batch = drawBatchForOwner(collection);
  if (batch?.kind !== 'fill' || !batch.drape)
    throw new Error('A draped polygon collection requires its source tile rectangle');
  const { rectangle, radius } = batch.drape;
  const bounds = collection.boundingVolume;
  if (radius === bounds.radius)
    return rectangle;
  // FillBufferPaint expands the sphere when translating the source rings.
  return Rectangle.union(rectangle, Rectangle.fromBoundingSphere(bounds, scheme.ellipsoid));
}

const scratchBox = new OrientedBoundingBox();
const scratchPoint = new Cartesian4();
const scratchProjection = new Matrix4();

// VectorPipeline.packPolygonRings already clipped these UVs to the lookup
// rectangle. A sparse fill (e.g. a lake) should shade only its own extent,
// even when its source tile straddles the camera.
function fillCoverage(lookup: FillLookup) {
  const { rectangle, data } = lookup;
  if (!data.polygonRings?.length)
    throw new Error('Cesium polygon lookup is missing its clipped rings');
  let west = 1;
  let east = 0;
  let south = 1;
  let north = 0;
  for (const ring of data.polygonRings) {
    for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]);
      east = Math.max(east, ring[i]);
      south = Math.min(south, ring[i + 1]);
      north = Math.max(north, ring[i + 1]);
    }
  }
  // Native clips rings with a small margin outside the tile. Only UVs in
  // [0, 1] reach vectorPolygonRender, including across the date line.
  return {
    rectangle: Rectangle.subsection(rectangle, Math.max(0, west), Math.max(0, south), Math.min(1, east), Math.min(1, north)),
    minimum: Infinity,
    maximum: -Infinity,
    corners: Array.from({ length: 8 }, () => new Cartesian3()),
  };
}

// Cesium already applies vertical exaggeration to tileBoundingRegion. Camera
// motion changes the projection, but the world corners only change when the
// visible terrain height range or the baked polygons change.
function projectFill(lookup: FillLookup, terrain: readonly TerrainCommand[], projection: Matrix4): boolean {
  const coverage = lookup.coverage ??= fillCoverage(lookup);
  if (coverage.rectangle.width === 0 || coverage.rectangle.height === 0)
    return false;
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const { owner } of terrain) {
    if (!Rectangle.intersection(owner.rectangle, coverage.rectangle, scratchIntersection))
      continue;
    const region = owner.data.tileBoundingRegion;
    minimum = Math.min(minimum, region.minimumHeight);
    maximum = Math.max(maximum, region.maximumHeight);
  }
  if (minimum > maximum)
    return false;
  if (minimum !== coverage.minimum || maximum !== coverage.maximum) {
    OrientedBoundingBox.fromRectangle(coverage.rectangle, minimum, maximum, lookup.provider.tilingScheme.ellipsoid, scratchBox);
    OrientedBoundingBox.computeCorners(scratchBox, coverage.corners);
    coverage.minimum = minimum;
    coverage.maximum = maximum;
  }
  let left = 1;
  let right = -1;
  let bottom = 1;
  let top = -1;
  for (const corner of coverage.corners) {
    Cartesian4.fromElements(corner.x, corner.y, corner.z, 1, scratchPoint);
    const { x, y, w } = Matrix4.multiplyByVector(projection, scratchPoint, scratchPoint);
    if (w <= 0) {
      Cartesian4.fromElements(-1, -1, 1, 1, lookup.clip);
      return true;
    }
    left = Math.min(left, x / w);
    right = Math.max(right, x / w);
    bottom = Math.min(bottom, y / w);
    top = Math.max(top, y / w);
  }
  Cartesian4.fromElements(Math.max(-1, left), Math.max(-1, bottom), Math.min(1, right), Math.min(1, top), lookup.clip);
  return lookup.clip.x < lookup.clip.z && lookup.clip.y < lookup.clip.w;
}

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
  frame?: RenderFrameState;
  sourceOrder: BufferPolygonCollection[];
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
  readonly scene: DrapedSurfaceScene;
  provider: DrapingProviderRuntime;
  readonly owners = new Set<DrapedSurfacePass>();
  readonly collections = new Map<BufferPolygonCollection, DrapedSurfacePass>();
  private _mark: DrapingProviderRuntime['markForFrame'];
  private _globe?: SurfaceGlobe;
  private _render?: SurfaceGlobe['render'];
  private readonly _output: SurfaceCommand[] = [];
  private _routingDirty = false;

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
        if (data && [
          ...data.collectionVersions.keys(),
        ].some(collection => this.collections.has(collection))) {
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
    const tiles = new Set<object>();
    for (let index = first; index < commands.length; index++) {
      const command = commands[index];
      if (command.pass !== Pass.GLOBE)
        continue;
      const source = command as TerrainCommand;
      // A terrain tile can emit several imagery commands with the same VA.
      if (!tiles.has(source.owner)) {
        tiles.add(source.owner);
        terrain.push(source);
      }
    }
    const slots = new Map<SurfaceCommand, SurfaceCommand[]>();
    const submitted = new Set<SurfaceCommand>();
    for (const owner of this.owners)
      owner.collectSlots(submitted);
    const present = new Set<SurfaceCommand>();
    for (let index = 0; index < first; index++) {
      if (submitted.has(commands[index]))
        present.add(commands[index]);
    }
    for (const owner of this.owners)
      owner.resolve(frame, terrain, this._globe!, slots, present);
    if (!slots.size)
      return;
    // Expand only owned reserved slots. Existing compositor commands and
    // other primitives keep their exact relative positions and identities.
    let write = 0;
    const output = this._output;
    for (const command of commands) {
      const expanded = slots.get(command);
      if (expanded)
        output.push(...expanded);
      else
        output.push(command);
    }
    for (const command of output)
      commands[write++] = command;
    commands.length = write;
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
  private readonly _commands: DrawCommands;
  private readonly _memoryChanged: () => void;
  private _hub?: SceneHub;
  private readonly _collections = new Map<BufferPolygonCollection, CollectionEntry>();
  private readonly _runs: Run[] = [];
  private _nextRun = 0;
  private _memoryBytes = 0;

  readonly provider: VectorDrapingProvider = {
    markForFrame: (collection, frameNumber, heightReference) => {
      const hub = this._hub!;
      if (!this._collections.has(collection)) {
        // Replace a possibly pre-existing automatic Native registration,
        // including its target, before the next terrain lookup is baked.
        hub.claim(collection, this);
      }
      this._collections.set(collection, { frameNumber, heightReference });
      hub.markModel(collection, frameNumber, heightReference);
    },
    remove: (collection) => {
      this._collections.delete(collection);
      this._hub?.collections.delete(collection);
      this._hub?.provider.remove(collection);
    },
  };

  constructor(commands: DrawCommands, memoryChanged: () => void) {
    this._commands = commands;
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
    for (const [collection, entry] of this._collections) {
      const batch = drawBatchForOwner(collection);
      if (entry.frameNumber !== frame.frameNumber || !collection.show || !batch || visibility.hides(batch)) {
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
        };
        this._runs.push(run);
      }
      const group = groups.get(run) ?? [];
      group.push(collection);
      groups.set(run, group);
    }
    for (const run of [...this._runs]) {
      const group = groups.get(run);
      if (!group) {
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
      run.frame = frame;
      frame.commandList.push(run.slot);
    }
    this._updateMemory();
  }

  collectSlots(slots: Set<SurfaceCommand>): void {
    for (const run of this._runs)
      slots.add(run.slot);
  }

  resolve(frame: RenderFrameState, terrain: readonly TerrainCommand[], globe: SurfaceGlobe, slots: Map<SurfaceCommand, SurfaceCommand[]>, present: ReadonlySet<SurfaceCommand>): void {
    const visible = new Set(terrain.map(command => command.owner));
    // Cesium updates globe depth with 3D Tiles before OPAQUE. In that case
    // only replaying the terrain itself can keep model and terrain fills separate.
    const context = frame.context as DepthContext | undefined;
    const logDepth = !!(frame as RenderFrameState & { useLogDepth?: boolean }).useLogDepth;
    const view = frame.camera.viewMatrix;
    const useDepth = view instanceof Matrix4 && context?.depthTexture && frame.passes?.render && !frame.passes.pick
      && !frame.commandList?.some(command => command.pass === Pass.CESIUM_3D_TILE);
    if (useDepth)
      Matrix4.multiply(frame.camera.frustum.projectionMatrix, view, scratchProjection);
    for (const run of this._runs) {
      const output: SurfaceCommand[] = [];
      const submitted = run.frame === frame && present.has(run.slot);
      if (submitted)
        slots.set(run.slot, output);
      const active = new Set(run.sourceOrder);
      for (const [collection, lookup] of run.entries) {
        if (!submitted || !active.has(collection)) {
          releaseLookup(lookup);
          run.entries.delete(collection);
        }
      }
      if (!submitted || !frame.context || frame.frameNumber === undefined)
        continue;
      const { tilingScheme, antialias } = this._hub!.provider;
      for (const collection of run.sourceOrder) {
        // A coarse terrain tile can cover thousands of source tiles. Baking
        // in terrain UV puts all their edges in a few cells, which Cesium
        // then traverses for every fragment. Keep one grid per source batch
        // across terrain refinements and composite in the same paint order.
        let lookup = run.entries.get(collection);
        const provider = lookup?.provider ?? new VectorProvider({ tilingScheme, antialias });
        provider.markForFrame(collection, frame.frameNumber, HeightReference.CLAMP_TO_TERRAIN);
        const bounds = collection.boundingVolume;
        if (!lookup) {
          const rectangle = lookupRectangle(collection, tilingScheme);
          lookup = {
            provider,
            rectangle,
            radius: bounds.radius,
            data: provider.requestDataForRectangle(rectangle, frame.context, HeightReference.CLAMP_TO_TERRAIN),
            surfaces: new Map(),
            clip: new Cartesian4(),
          };
          run.entries.set(collection, lookup);
        }
        else {
          // updateDataForRectangle checks the baked collection version itself.
          if (lookup.radius !== bounds.radius) {
            lookup.radius = bounds.radius;
            lookup.rectangle = lookupRectangle(collection, tilingScheme);
            lookup.surfaces.clear();
            lookup.quad?.shaderProgram.destroy();
            lookup.quad = undefined;
          }
          const data = provider.updateDataForRectangle(lookup.rectangle, frame.context, lookup.data, HeightReference.CLAMP_TO_TERRAIN);
          if (data !== lookup.data) {
            lookup.data = data;
            lookup.coverage = undefined;
          }
        }
        provider.makeClean();
        for (const tile of lookup.surfaces.keys()) {
          if (!visible.has(tile))
            lookup.surfaces.delete(tile);
        }
        if (!lookup.data.show || !lookup.data.hasPolygons)
          continue;
        if (useDepth) {
          if (projectFill(lookup, terrain, scratchProjection))
            output.push(depthCommand(lookup, context, logDepth, run.slot));
          continue;
        }
        const rect = lookup.rectangle;
        const coverage = lookup.coverage ??= fillCoverage(lookup);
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
          this._commands.finishSurfaceCommand(command, frame, this._hub!.scene);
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
    this._runs.length = 0;
    this._hub?.detach(this);
    this._hub = undefined;
  }
}

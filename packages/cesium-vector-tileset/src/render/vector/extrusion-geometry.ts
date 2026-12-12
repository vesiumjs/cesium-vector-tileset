import type { Cartesian2, SceneMode } from 'cesium';
import type { FillExtrusionBucket } from '../../data/bucket-runtime';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { ExtrusionFeatureStyle } from './feature-attributes';
import { EvaluationParameters } from '../../style/evaluation-parameters';
import { FillExtrusionStyleLayer } from '../../style/style-layer/fill-extrusion-style-layer';
import { subdivideTriangles, surfaceGranularity } from '../geometry/surface-subdivision';
import { tileLocalToCartographic, WGS84_A, WGS84_F } from '../geometry/tile-to-ecef';
import { extrusionStyleForFeature } from './feature-attributes';

type TileID = CanonicalTileID | OverscaledTileID;

/** Retain the committed camera tree and transition time before Style mutation. */
export function freezeExtrusionTranslation(layer: FillExtrusionStyleLayer) {
  const held = new FillExtrusionStyleLayer({ id: layer.id, type: 'fill-extrusion', source: layer.source! }, {});
  held._transitioningPaint = layer._transitioningPaint.snapshot(['fill-extrusion-translate', 'fill-extrusion-translate-anchor']);
  const now = layer.paint.get('fill-extrusion-height').parameters.now;
  let evaluatedZoom: number | undefined;
  return (zoom: number) => {
    if (evaluatedZoom !== zoom) {
      held.recalculate(new EvaluationParameters(zoom, { now }), []);
      evaluatedZoom = zoom;
    }
    return {
      pixels: held.paint.get('fill-extrusion-translate'),
      viewport: held.paint.get('fill-extrusion-translate-anchor') === 'viewport',
    };
  };
}

/**
 * Fill-extrusion geometry extraction.
 *
 * Each vertex carries a_pos (x/y), a_normal_ed (packed normal + top bit) and
 * the per-feature evaluated height/base from the paint slots. The
 * extrusion z is `t ? height : base` where t is the low bit of a_normal_ed[0].
 * Vertices are raised along the ellipsoid surface normal so buildings stand
 * upright on the globe.
 */

/**
 * Style light inputs for extrusion lighting, mirroring MapLibre's
 * fill-extrusion uniforms (fill_extrusion_program.ts). The position is the
 * already-converted cartesian direction (sphericalToCartesian, length
 * included, exactly like MapLibre's u_lightpos).
 */
export interface ExtrusionLighting {
  position: [number, number, number];
  color: { red: number; green: number; blue: number };
  intensity: number;
  /** Present for viewport anchor; shared camera rotation stays live across generations. */
  viewportRotation?: Cartesian2;
}

/** Shared MapLibre Rz(+bearing) rule; each owner retains its own anchor. */
export const EXTRUSION_LIGHT_ROTATION_SHADER = `
uniform vec2 u_extrusionLightRotation;
uniform bool u_extrusionLightViewport;
vec3 cvt_extrusionLightPosition()
{
    vec3 position = u_extrusionLightPosition;
    if (u_extrusionLightViewport) {
        vec2 rotation = u_extrusionLightRotation;
        position.xy = mat2(rotation.x, rotation.y, -rotation.y, rotation.x) * position.xy;
    }
    return position;
}
`;

interface ExtrusionGeometry {
  /** ECEF positions, 3 doubles per vertex */
  positions: Float64Array;
  /** triangle indices relative to positions */
  triangles: Uint32Array;
  vertexCount: number;
  featureIndex: number;
  /** Source face normal with its top bit removed from x. */
  normals: Float32Array;
  /** Continuous source top/bottom weight after subdivision. */
  topWeights: Float32Array;
  style: ExtrusionFeatureStyle;
}

export interface ExtrusionPrimitiveGeometry extends ExtrusionGeometry {
  /** Tile-local positions consumed by pattern UV construction. */
  tilePositions: Float64Array;
  /** Source layout edge distance, continuously interpolated within each face. */
  edgeDistances: Float32Array;
}

type SolidExtrusionPrimitiveGeometry = ExtrusionGeometry;

/**
 * Per-call memoized tile-local → ECEF converter. Subdivided grids revisit
 * the same localX/localY values many times, and in a separable world the
 * longitude depends on x alone and the latitude on y alone, so caching them
 * leaves only the closed-form WGS84 evaluation per vertex (the same
 * equations the worker's ECEF precompute uses) and no per-vertex Cesium
 * object allocations. A CRS world converts each vertex.
 */
function createTileEcefWriter(tileID: TileID): (positions: Float64Array, offset: number, localX: number, localY: number, height: number) => void {
  const lngByX = new Map<number, { sin: number; cos: number }>();
  const latByY = new Map<number, { sin: number; cos: number; normalRadius: number }>();
  const e2 = WGS84_F * (2 - WGS84_F);
  const world = ('canonical' in tileID
    ? tileID.canonical
    : tileID).world;
  const longitude = (radians: number) => ({
    sin: Math.sin(radians),
    cos: Math.cos(radians),
  });
  const latitude = (radians: number) => {
    const sin = Math.sin(radians);
    return {
      sin,
      cos: Math.cos(radians),
      normalRadius: WGS84_A / Math.sqrt(1 - e2 * sin * sin),
    };
  };
  return (positions, offset, localX, localY, height) => {
    // MapLibre reserves these localY values for the exact globe poles; the
    // geodetic position there is independent of localX.
    const pole = world.polarCaps && (localY === -32768 || localY === 32767);
    const separable = world.separable;
    let lng = separable && !pole
      ? lngByX.get(localX)
      : undefined;
    let lat = separable
      ? latByY.get(localY)
      : undefined;
    if (lng === undefined || lat === undefined) {
      const cartographic = tileLocalToCartographic(tileID, localX, localY);
      if (lng === undefined) {
        lng = longitude(cartographic.lng);
        if (separable && !pole)
          lngByX.set(localX, lng);
      }
      if (lat === undefined) {
        lat = latitude(cartographic.lat);
        if (separable)
          latByY.set(localY, lat);
      }
    }
    // Keep the worker WGS84 conversion's operation order while caching only
    // axis-dependent terms and writing directly into the final owner.
    const radius = lat.normalRadius + height;
    positions[offset] = radius * lat.cos * lng.cos;
    positions[offset + 1] = radius * lat.cos * lng.sin;
    positions[offset + 2] = (lat.normalRadius * (1 - e2) + height) * lat.sin;
  };
}

export function extrusionBucketPrimitives(
  bucket: FillExtrusionBucket,
  tileID: TileID,
  layerId?: string,
  mode?: SceneMode,
  zoom?: number,
): ExtrusionPrimitiveGeometry[] {
  const primitives: ExtrusionPrimitiveGeometry[] = [];
  for (const primitive of iterateExtrusionBucketPrimitives(bucket, tileID, layerId, mode, zoom)) {
    if (primitive) {
      primitives.push(primitive);
    }
  }
  return primitives;
}

/** Yield during large features so a district-sized multipolygon cannot freeze the scene. */
export function iterateExtrusionBucketPrimitives(
  bucket: FillExtrusionBucket,
  tileID: TileID,
  layerId?: string,
  mode?: SceneMode,
  zoom?: number,
): Generator<ExtrusionPrimitiveGeometry | undefined>;
export function iterateExtrusionBucketPrimitives(
  bucket: FillExtrusionBucket,
  tileID: TileID,
  layerId: string | undefined,
  mode: SceneMode | undefined,
  zoom: number | undefined,
  output: 'solid',
): Generator<SolidExtrusionPrimitiveGeometry | undefined>;
export function* iterateExtrusionBucketPrimitives(
  bucket: FillExtrusionBucket,
  tileID: TileID,
  layerId?: string,
  mode?: SceneMode,
  zoom?: number,
  output: 'surface' | 'solid' = 'surface',
): Generator<ExtrusionPrimitiveGeometry | SolidExtrusionPrimitiveGeometry | undefined> {
  const int16 = bucket.layoutVertexArray.int16;
  const ranges = bucket.geometryRanges;

  // Segment indices are local to each segment, while geometry ranges are absolute
  // layout-vertex ranges. Build the ownership table once and classify every
  // triangle once. The previous implementation repeated the full index scan
  // for every feature, making a bucket with F features and T triangles cost
  // O(F*T) before any ECEF conversion was performed.
  const maxVertex = ranges.reduce((max, range) => Math.max(max, range.end), 0);
  const rangeByVertex = new Int32Array(maxVertex);
  rangeByVertex.fill(-1);
  const canonical = 'canonical' in tileID
    ? tileID.canonical
    : tileID;
  const subdivision = mode === undefined
    ? 1
    : surfaceGranularity('extrusion', canonical.z, mode);
  const writeEcef = createTileEcefWriter(tileID);
  for (let rangeIndex = 0; rangeIndex < ranges.length; rangeIndex++) {
    const range = ranges[rangeIndex];
    rangeByVertex.fill(rangeIndex, range.start, range.end);
  }
  const triangleValuesByRange: number[][] = ranges.map((): number[] => []);
  const indexArray = bucket.indexArray.uint16;
  let triangleCount = 0;
  for (const segment of bucket.segments.get()) {
    const indexStart = segment.primitiveOffset * 3;
    const indexEnd = indexStart + segment.primitiveLength * 3;
    for (let i = indexStart; i < indexEnd; i += 3) {
      const a = segment.vertexOffset + indexArray[i];
      const b = segment.vertexOffset + indexArray[i + 1];
      const c = segment.vertexOffset + indexArray[i + 2];
      if (a >= maxVertex || b >= maxVertex || c >= maxVertex) {
        continue;
      }
      const rangeIndex = rangeByVertex[a];
      if (rangeIndex >= 0 && rangeIndex === rangeByVertex[b] && rangeIndex === rangeByVertex[c]) {
        const range = ranges[rangeIndex];
        triangleValuesByRange[rangeIndex].push(a - range.start, b - range.start, c - range.start);
      }
      if ((++triangleCount & 4095) === 0) {
        yield;
      }
    }
  }

  for (let rangeIndex = 0; rangeIndex < ranges.length; rangeIndex++) {
    const range = ranges[rangeIndex];
    const vertexCount = range.end - range.start;
    const triangleValues = triangleValuesByRange[rangeIndex];
    if (vertexCount === 0 || triangleValues.length === 0) {
      continue;
    }
    const style = extrusionStyleForFeature(bucket, range.featureIndex, layerId, zoom);
    const heightValue = style.height;
    const baseValue = style.base;
    let primitivePositions: Float64Array;
    let primitiveTilePositions: Float64Array | undefined;
    let primitiveTriangles: Uint32Array;
    let primitiveNormals: Float32Array | undefined;
    let primitiveTopWeights: Float32Array | undefined;
    let primitiveEdgeDistances: Float32Array | undefined;
    if (subdivision > 1) {
      const localPoints: Array<[number, number]> = [];
      for (let i = 0; i < vertexCount; i++) {
        const sourceOffset = (range.start + i) * 6;
        localPoints.push([int16[sourceOffset], int16[sourceOffset + 1]]);
        if ((i & 4095) === 4095) {
          yield;
        }
      }
      const subdivided = subdivideTriangles(localPoints, triangleValues, subdivision, {
        // A wall and a roof may share x/y but have different heights; retain
        // those vertices independently while keeping all grid cuts exact.
        shareVertices: false,
        dropOutsideTileX: canonical.z === 0,
        northPole: canonical.world.polarCaps && canonical.y === 0,
        southPole: canonical.world.polarCaps && canonical.y === (2 ** canonical.z) - 1,
      });
      const subdividedVertexCount = subdivided.vertices.length;
      primitivePositions = new Float64Array(subdividedVertexCount * 3);
      primitiveTilePositions = output === 'surface'
        ? new Float64Array(subdividedVertexCount * 2)
        : undefined;
      primitiveNormals = new Float32Array(subdividedVertexCount * 3);
      primitiveTopWeights = new Float32Array(subdividedVertexCount);
      primitiveEdgeDistances = output === 'surface'
        ? new Float32Array(subdividedVertexCount)
        : undefined;
      primitiveTriangles = new Uint32Array(subdivided.indices);
      for (let i = 0; i < subdividedVertexCount; i++) {
        const vertex = subdivided.vertices[i];
        const firstHeight = (int16[(range.start + vertex.sourceIndices[0]) * 6 + 2] & 1) === 1
          ? heightValue
          : baseValue;
        const secondHeight = (int16[(range.start + vertex.sourceIndices[1]) * 6 + 2] & 1) === 1
          ? heightValue
          : baseValue;
        const thirdHeight = (int16[(range.start + vertex.sourceIndices[2]) * 6 + 2] & 1) === 1
          ? heightValue
          : baseValue;
        const z = firstHeight * vertex.weights[0]
          + secondHeight * vertex.weights[1]
          + thirdHeight * vertex.weights[2];
        writeEcef(primitivePositions, i * 3, vertex.x, vertex.y, z);
        if (primitiveNormals && primitiveTopWeights) {
          // Roof triangles and each wall quad have one normal. Grid/pole
          // cuts retain that face and interpolate only its top/bottom weight.
          const sourceOffset = (range.start + vertex.sourceIndices[0]) * 6;
          primitiveNormals[i * 3] = Math.floor(int16[sourceOffset + 2] / 2);
          primitiveNormals[i * 3 + 1] = int16[sourceOffset + 3];
          primitiveNormals[i * 3 + 2] = int16[sourceOffset + 4];
          let top = 0;
          for (let source = 0; source < 3; source++) {
            top += (int16[(range.start + vertex.sourceIndices[source]) * 6 + 2] & 1) * vertex.weights[source];
          }
          primitiveTopWeights[i] = top;
          if (primitiveEdgeDistances) {
            let distance = 0;
            for (let source = 0; source < 3; source++)
              distance += int16[(range.start + vertex.sourceIndices[source]) * 6 + 5] * vertex.weights[source];
            primitiveEdgeDistances[i] = distance;
          }
        }
        if (primitiveTilePositions) {
          primitiveTilePositions[i * 2] = vertex.x;
          primitiveTilePositions[i * 2 + 1] = vertex.y;
        }
        if ((i & 4095) === 4095) {
          yield;
        }
      }
    }
    else {
      primitivePositions = new Float64Array(vertexCount * 3);
      primitiveTilePositions = output === 'surface'
        ? new Float64Array(vertexCount * 2)
        : undefined;
      primitiveNormals = new Float32Array(vertexCount * 3);
      primitiveTopWeights = new Float32Array(vertexCount);
      primitiveEdgeDistances = output === 'surface'
        ? new Float32Array(vertexCount)
        : undefined;
      primitiveTriangles = new Uint32Array(triangleValues);
      for (let i = 0; i < vertexCount; i++) {
        const sourceOffset = (range.start + i) * 6;
        const x = int16[sourceOffset];
        const y = int16[sourceOffset + 1];
        const a0 = int16[sourceOffset + 2];
        writeEcef(primitivePositions, i * 3, x, y, (a0 & 1) === 1
          ? heightValue
          : baseValue);
        if (primitiveNormals && primitiveTopWeights) {
          primitiveNormals[i * 3] = Math.floor(a0 / 2);
          primitiveNormals[i * 3 + 1] = int16[sourceOffset + 3];
          primitiveNormals[i * 3 + 2] = int16[sourceOffset + 4];
          primitiveTopWeights[i] = a0 & 1;
          if (primitiveEdgeDistances)
            primitiveEdgeDistances[i] = int16[sourceOffset + 5];
        }
        if (primitiveTilePositions) {
          primitiveTilePositions[i * 2] = x;
          primitiveTilePositions[i * 2 + 1] = y;
        }
        if ((i & 4095) === 4095) {
          yield;
        }
      }
    }

    if (output === 'solid') {
      yield {
        positions: primitivePositions,
        triangles: primitiveTriangles,
        normals: primitiveNormals!,
        topWeights: primitiveTopWeights!,
        style,
        vertexCount: primitivePositions.length / 3,
        featureIndex: range.featureIndex,
      };
    }
    else {
      yield {
        positions: primitivePositions,
        tilePositions: primitiveTilePositions!,
        normals: primitiveNormals!,
        topWeights: primitiveTopWeights!,
        edgeDistances: primitiveEdgeDistances!,
        style,
        triangles: primitiveTriangles,
        vertexCount: primitivePositions.length / 3,
        featureIndex: range.featureIndex,
      };
    }
  }
}

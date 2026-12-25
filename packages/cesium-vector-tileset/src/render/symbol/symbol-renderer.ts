import type {
  GeometryAttribute,
  PrimitiveCollection,
} from 'cesium';
import type { ImageAtlas, ImagePosition } from '../../assets/image-atlas';
import type { StyleImages } from '../../assets/style-images';
import type { CollisionBoxArray } from '../../data/array-types.g';
import type { Bucket } from '../../data/bucket';
import type { FeatureIndex } from '../../data/feature-index';
import type { SymbolStyleLayer } from '../../style/style-layer/symbol-style-layer';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { Budget } from '../scene/frame-budget';
import type { MemoryBudgetVisitor } from '../scene/gpu-memory-budget';
import type { SceneTileId } from '../scene/scene-tile-id';
import type { TerrainHeights } from '../scene/terrain-height';
import type { FrozenSymbolCameraPaint } from './frozen-symbol-paint';
import type { SymbolPrimitiveGeometry, SymbolTileGeometry } from './symbol-geometry';
import type { SymbolGpuResources, SymbolHalf } from './symbol-gpu-resources';
import type { PlacementView, SymbolTileSelection } from './symbol-placement';
import type { SymbolPlacementBatch, SymbolPlacementGeneration, SymbolPlacementPass } from './symbol-placement-pass';
import {
  Cartesian2,
  Cartesian4,
  Color,
  Material,
  PixelFormat,
} from 'cesium';
import { SymbolBucket } from '../../data/bucket-runtime';
import { GEOJSON_TILE_LAYER_NAME } from '../../data/feature-index';
import { samePaintZoom } from '../../style/render-transition';
import { geometryBytes } from '../geometry/geometry-bytes';
import { FeaturePicking } from '../scene/feature-picking';
import { RetiredPool } from '../scene/retired-pool';
import { MinimumProgressBudget } from '../scene/scene-frame-budget';
import { TerrainSampleSources } from '../scene/terrain-height';
import {
  atlasLayoutKey,
  SharedAtlasTextures,
} from '../shared-atlas-textures';
import { constantValue, straightAlphaColor } from '../vector/feature-attributes';
import { freezeSymbolCameraPaint } from './frozen-symbol-paint';
import { SymbolCameraFilter } from './symbol-camera-filter';
import { symbolBucketGeometry, symbolSourceFeatureIndex } from './symbol-geometry';
import { mergeSymbolHalves, symbolGeometry } from './symbol-gpu-resources';
import { SymbolCollisionIndex, SymbolProjectionContext, updateLineSymbolGeometry, updateVariableSymbolGeometry } from './symbol-placement';
import { copyPlacementView, samePlacementView, SymbolPlacementScope } from './symbol-placement-pass';
import { NO_SYMBOL_TRANSLATION, readSymbolTranslation, resolveSymbolTranslation } from './symbol-translation';

export type { MergedSymbolCollections, SymbolGpuResources, SymbolHalf } from './symbol-gpu-resources';
export { mergeSymbolHalves, SYMBOL_FADE_ATTRIBUTE, SYMBOL_VERTEX_SHADER, SymbolAppearance } from './symbol-gpu-resources';

type TileID = CanonicalTileID | OverscaledTileID;

/** Run deferred collision work after the renderer's mandatory camera and Native work. */
type SymbolPlacementWork = (operation: (budget: Budget) => void) => void;

/** The evaluated value of a constant symbol paint colour. */
function symbolColor(layer: Pick<SymbolStyleLayer, 'paint'>, property: string): Color {
  const value = constantValue(layer, property) as { r: number; g: number; b: number; a: number } | undefined;
  if (!value) {
    return Color.WHITE.clone();
  }
  return straightAlphaColor(value.r, value.g, value.b, value.a);
}

/**
 * The evaluated text halo paint of a layer. MapLibre draws the halo as an
 * annulus behind the glyph fill; a zero or absent width disables it.
 */
function symbolHalo(layer: Pick<SymbolStyleLayer, 'paint'>, part: 'text' | 'icon' = 'text'): TextHalo {
  const prefix = part === 'text'
    ? 'text-halo'
    : 'icon-halo';
  const widthValue = constantValue(layer, `${prefix}-width`);
  const width = typeof widthValue === 'number' && Number.isFinite(widthValue)
    ? widthValue
    : 0;
  const blurValue = constantValue(layer, `${prefix}-blur`);
  const blur = typeof blurValue === 'number' && Number.isFinite(blurValue)
    ? blurValue
    : 0;
  const color = symbolColor(layer, `${prefix}-color`);
  return {
    color,
    width,
    blur,
  };
}

/**
 * The symbol fragment shader as a Cesium material: it samples the glyph/icon
 * atlas and turns the signed distance field into fill and halo coverage the
 * same way MapLibre's symbol_sdf fragment shader does.
 */
const SYMBOL_MATERIAL_SOURCE = `
in vec2 v_tex;
in vec3 v_data;
in float v_is_sdf;
in vec4 v_color;
in vec4 v_halo_color;
in vec2 v_halo_size;

uniform sampler2D u_texture;
uniform sampler2D u_texture_icon;
uniform vec2 u_texsize;
uniform vec2 u_texsize_icon;
uniform float u_device_pixel_ratio;
uniform bool u_is_text;
uniform vec4 u_color;
uniform vec4 u_halo_color;
uniform float u_halo_width;
uniform float u_halo_blur;

czm_material czm_getMaterial(czm_materialInput materialInput)
{
    czm_material material = czm_getDefaultMaterial(materialInput);

    float gammaScale = v_data.x;
    float size = v_data.y;
    float opacity = v_data.z;
    // Cesium uploads canvas uniforms with flipY, so the top-down atlas rows
    // land upside down on the GPU: mirror the row back on sample. The SDF
    // channel depends on the batch (u_is_text): glyph quads sample the glyph
    // atlas, uploaded as single-channel R8 (the canvas fallback replicates
    // the byte into R too); SDF icon quads sample the RGBA sprite atlas and
    // need .a.
    vec2 tex = vec2(v_tex.x, u_texsize.y - v_tex.y) / u_texsize;

    // Per-vertex paint: white for constant colors, the feature's value for
    // data-driven ones (MapLibre's a_fill_color / a_halo_color). Multiplying
    // keeps one fragment path for both kinds.
    vec4 fillColor = u_color * v_color;
    vec4 haloColor = u_halo_color * v_halo_color;

    vec4 sdfTexel = texture(u_texture, tex);
    float sampled = u_is_text ? sdfTexel.r : sdfTexel.a;
    float alpha;
    if (v_is_sdf > 0.5)
    {
        float EDGE_GAMMA = 0.105 / u_device_pixel_ratio;
        float fontScale = u_is_text ? size / 24.0 : size;
        float gamma = EDGE_GAMMA / fontScale;
        float innerEdge = (256.0 - 64.0) / 256.0;
        float gammaScaled = gamma * gammaScale;
        alpha = gammaScale < 0.0 ? 0.5 : smoothstep(innerEdge - gammaScaled, innerEdge + gammaScaled, sampled);

        // MapLibre's symbol_sdf halo: an annulus reaching halo_width pixels
        // beyond the glyph edge, composited under the fill in one pass
        // (text + (1 - text.a) * halo).
        float haloWidth = v_halo_size.x >= 0.0 ? v_halo_size.x : u_halo_width;
        float haloBlur = v_halo_size.y >= 0.0 ? v_halo_size.y : u_halo_blur;
        if (haloWidth > 0.0)
        {
            float SDF_PX = 8.0;
            float gammaHalo = (haloBlur * 1.19 / SDF_PX + EDGE_GAMMA) / fontScale;
            float innerEdgeHalo = innerEdge + gammaHalo * gammaScale;
            float gammaScaledHalo = gammaHalo * gammaScale;
            float alphaHalo = smoothstep(innerEdgeHalo - gammaScaledHalo, innerEdgeHalo + gammaScaledHalo, sampled);
            float haloEdge = (6.0 - haloWidth / fontScale) / SDF_PX;
            alphaHalo = gammaScale < 0.0 ? 0.5 : min(smoothstep(haloEdge - gammaScaledHalo, haloEdge + gammaScaledHalo, sampled), 1.0 - alphaHalo);

            vec3 fillRgb = fillColor.rgb * (alpha * opacity * fillColor.a);
            float fillA = alpha * opacity * fillColor.a;
            vec3 haloRgb = haloColor.rgb * (alphaHalo * opacity * haloColor.a);
            float haloA = alphaHalo * opacity * haloColor.a;
            vec3 rgb = fillRgb + (1.0 - fillA) * haloRgb;
            float outA = fillA + (1.0 - fillA) * haloA;
            material.diffuse = rgb / max(outA, 0.001);
            material.alpha = outA;
            return material;
        }
    }
    else
    {
        // Non-SDF quads are sprite images. Icon batches sample their own
        // atlas; text batches with icons-in-text sample the sprite atlas
        // (glyph quads are always SDF, image quads never are, so v_is_sdf
        // routes without extra per-vertex state; SDF sprite images inside
        // text remain a known limitation and sample the glyph atlas).
        vec2 texIcon = v_tex;
        vec4 icon;
        if (u_is_text)
        {
            texIcon = vec2(v_tex.x, u_texsize_icon.y - v_tex.y) / u_texsize_icon;
            icon = texture(u_texture_icon, texIcon);
        }
        else
        {
            icon = texture(u_texture, tex);
        }
        // Atlas filtering operates on premultiplied pixels, as in MapLibre.
        // Native material blending expects straight RGB and applies alpha.
        material.diffuse = icon.a > 0.0 ? icon.rgb / icon.a : vec3(0.0);
        material.alpha = icon.a * opacity;
        return material;
    }

    material.diffuse = fillColor.rgb;
    material.alpha = alpha * opacity * fillColor.a;
    return material;
}
`;

interface AtlasSource {
  image: HTMLCanvasElement | OffscreenCanvas | typeof Material.DefaultImageId;
  width: number;
  height: number;
  /**
   * Content key in the renderer's SharedAtlasTextures. Icon atlases share
   * the key across tiles with byte-identical sprite sets (one GPU texture);
   * glyph atlases are per-tile by nature and keyed by payload identity.
   */
  shareKey: string;
}

// Atlas canvases are expensive (a full putImageData of a 1024x1024 atlas) and
// their pixel data is immutable once a tile's worker result has arrived, so
// tiles whose atlas payload object is reused — republished tiles and tiles
// sharing one style-level atlas — reuse the same canvas.
type IconAtlasSource = AtlasSource & { image: HTMLCanvasElement };
const iconAtlasCache = new WeakMap<Uint8Array | Uint8ClampedArray, IconAtlasSource>();

/** Upload an RGBA sprite atlas into a canvas. */
function iconAtlasSource(data: Uint8Array | Uint8ClampedArray, width: number, height: number, shareKey: string): IconAtlasSource {
  const cached = iconAtlasCache.get(data);
  if (cached && cached.shareKey === shareKey) {
    return cached;
  }
  const source = writeAtlasCanvas(data, width, height, shareKey);
  iconAtlasCache.set(data, source);
  return source;
}

/**
 * Share icons with the same packed layout and sprite revisions. Vertices use
 * pixel coordinates, so canvas padding outside those icon rectangles does
 * not affect sampling. Image updates must advance the sprite revision.
 */
function iconAtlasShareKey(positions: Record<string, ImagePosition>): string {
  return `icon/${atlasLayoutKey(positions)}`;
}

function writeAtlasCanvas(data: Uint8Array | Uint8ClampedArray, width: number, height: number, shareKey: string): IconAtlasSource {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('A 2D canvas context is required to upload the icon atlas');
  }
  const image = context.createImageData(width, height);
  image.data.set(data);
  context.putImageData(image, 0, 0);
  return {
    image: canvas,
    width,
    height,
    shareKey,
  };
}

interface TextHalo {
  color: Color;
  width: number;
  blur: number;
}

function symbolMaterial(
  atlas: AtlasSource,
  color: Color,
  isText: boolean,
  pixelRatio: number,
  halo?: TextHalo,
  iconAtlas?: AtlasSource,
  opacity = 1,
): Material {
  const material = new Material({
    translucent: true,
    fabric: {
      uniforms: {
        u_texture: atlas.image,
        // Text batches may carry sprite-image quads (icons-in-text); they
        // sample the sprite atlas selected by v_is_sdf. Icon batches reuse
        // their own atlas for both samplers.
        u_texture_icon: iconAtlas?.image ?? atlas.image,
        u_texsize: new Cartesian2(atlas.width, atlas.height),
        u_texsize_icon: new Cartesian2(iconAtlas?.width ?? atlas.width, iconAtlas?.height ?? atlas.height),
        u_device_pixel_ratio: pixelRatio,
        u_is_text: isText,
        // Size uniforms belong to each physical geometry owner, allowing
        // this material and its atlas samplers to stay shared across buckets.
        u_halo_color: new Cartesian4(
          halo?.color.red ?? 0,
          halo?.color.green ?? 0,
          halo?.color.blue ?? 0,
          halo?.color.alpha ?? 0,
        ),
        u_halo_width: halo && halo.width > 0
          ? halo.width
          : 0,
        u_halo_blur: halo?.blur ?? 0,
        // A Cartesian4, not a Color: Cesium only binds .red/.green/.blue for a
        // vec4 uniform when the value is a Color-compatible vec4, and a plain
        // Color leaves the uniform undefined.
        u_color: new Cartesian4(color.red, color.green, color.blue, color.alpha),
      },
      source: SYMBOL_MATERIAL_SOURCE,
    },
  });
  // Cesium's fabric uniforms are renamed for its fragment material source.
  // The camera zoom is used only by our vertex shader, so give Primitive's
  // command uniform map the exact vertex uniform name instead.
  material.uniforms.u_camera_zoom = 0;
  material.uniforms.u_symbol_camera_distance = 0;
  material.uniforms.u_symbol_orthographic = 0;
  material.uniforms.u_symbol_mercator_projection = 0;
  material.uniforms.u_symbol_opacity = opacity;
  material.uniforms.u_symbol_terrain_occlusion = 0;
  const liveUniforms = (material as Material & { _uniforms: Record<string, () => unknown> })._uniforms;
  liveUniforms.u_symbol_camera_distance = () => material.uniforms.u_symbol_camera_distance;
  liveUniforms.u_symbol_orthographic = () => material.uniforms.u_symbol_orthographic;
  liveUniforms.u_symbol_mercator_projection = () => material.uniforms.u_symbol_mercator_projection;
  liveUniforms.u_symbol_opacity = () => material.uniforms.u_symbol_opacity;
  liveUniforms.u_symbol_terrain_occlusion = () => material.uniforms.u_symbol_terrain_occlusion;
  for (const uniform of ['u_symbol_size', 'u_symbol_size_t', 'u_symbol_size_kind'])
    liveUniforms[uniform] = () => 0;
  for (const property of [
    'color',
    'halo_color',
    'opacity',
    'halo_width',
    'halo_blur',
  ])
    liveUniforms[`u_symbol_${property}_t`] = () => 0;
  (material as Material & { _uniforms: Record<string, () => unknown> })._uniforms.u_camera_zoom
    = () => material.uniforms.u_camera_zoom;
  return material;
}

interface SymbolCollectionOptions {
  tileId: SceneTileId;
  layerId: string;
  geometry: SymbolTileGeometry;
  textAtlas?: AtlasSource;
  iconAtlas?: AtlasSource;
  textColor: Color;
  iconColor: Color;
  pixelRatio: number;
  textHalo?: TextHalo;
  /**
   * Prebuilt materials (e.g. reused across collision flips). Visibility lives
   * in the per-vertex a_opacity channel, so a flip never needs a new
   * material: reusing avoids re-uploading the whole atlas texture and stops
   * the replaced Material (whose GPU texture Primitive.destroy never frees)
   * from leaking.
   */
  textMaterial?: Material;
  iconMaterial?: Material;
}

/**
 * Bake one layer's halves (text and icon geometries with their shared
 * materials). The two halves sample different atlases, so they never share
 * a material with each other - but they merge with other layers' halves at
 * commit.
 */
export function buildSymbolHalves(options: SymbolCollectionOptions): SymbolHalf[] {
  const halves: SymbolHalf[] = [];

  const textMaterial = options.geometry.text && options.textAtlas
    // Text batches may also carry sprite-image quads (icons-in-text), so the
    // material receives both atlases and routes by v_is_sdf in the fragment.
    ? options.textMaterial
    ?? symbolMaterial(options.textAtlas, options.textColor, true, options.pixelRatio, options.textHalo, options.iconAtlas)
    : undefined;
  const iconMaterial = options.geometry.icon && options.iconAtlas
    ? options.iconMaterial
    ?? symbolMaterial(options.iconAtlas, options.iconColor, false, options.pixelRatio)
    : undefined;

  const buildPart = (
    batch: SymbolPrimitiveGeometry | undefined,
    part: 'text' | 'icon',
    material: Material | undefined,
  ): void => {
    if (!batch || !material) {
      return;
    }
    const geometry = symbolGeometry(batch, batch.indices);
    if (!geometry) {
      return;
    }
    halves.push({
      layerId: options.layerId,
      part,
      sizeData: batch.sizeData,
      translation: NO_SYMBOL_TRANSLATION,
      translationOffset: new Cartesian2(),
      geometry,
      material,
      opacity: { geometry: batch },
      paint: batch.paint
        ? {
            geometry: batch,
            minfontscales: (geometry.attributes as unknown as Record<string, GeometryAttribute>).a_minfontscale.values as Float32Array,
            sizes: (geometry.attributes as unknown as Record<string, GeometryAttribute>).a_size.values as Float32Array,
            symbolModes: (geometry.attributes as unknown as Record<string, GeometryAttribute>).a_symbol_modes.values as Float32Array,
            factors: new Float32Array(5),
            dirty: 0,
          }
        : undefined,
      dynamic: batch.variableBounds || batch.instances.some(instance => !!instance.line)
        ? { geometry: batch, dirty: true }
        : undefined,
    });
  };
  buildPart(options.geometry.icon, 'icon', iconMaterial);
  buildPart(options.geometry.text, 'text', textMaterial);
  if (options.geometry.icon?.variableTextFit) {
    const text = halves.find(half => half.part === 'text');
    const icon = halves.find(half => half.part === 'icon');
    if (text && icon)
      icon.boundsTranslation = text.translationOffset;
  }

  return halves;
}

/**
 * The evaluated value of a constant symbol opacity paint.
 */
function symbolOpacity(layer: Pick<SymbolStyleLayer, 'paint'>, property: string): number {
  const value = constantValue(layer, property);
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : 1;
}
/**
 * Uniform colors stay separate from opacity so image quads ignore fill alpha.
 * Data-driven colors leave uniforms at identity and contribute glyph paint.
 */
function symbolLayerColors(layer: SymbolStyleLayer): { textColor: Color; iconColor: Color } {
  const textColor = symbolColor(layer, 'text-color');
  const iconColor = symbolColor(layer, 'icon-color');
  return { textColor, iconColor };
}

const symbolPaintProperties = [
  'color',
  'halo-color',
  'opacity',
  'halo-width',
  'halo-blur',
] as const;
const symbolPaintViews = new WeakMap<object, { buffer: ArrayBuffer; values: Float32Array }>();

interface CommittedSymbolPaint {
  revision: number;
  camera?: FrozenSymbolCameraPaint;
}

/** Uniform paint is independent of the per-glyph endpoint interpolation factors. */
function applySymbolUniformPaint(half: SymbolHalf, layer: Pick<SymbolStyleLayer, 'paint'>): void {
  const color = symbolColor(layer, `${half.part}-color`);
  const halo = symbolHalo(layer, half.part);
  const uniforms = half.material.uniforms;
  Cartesian4.fromElements(color.red, color.green, color.blue, color.alpha, uniforms.u_color as Cartesian4);
  Cartesian4.fromElements(halo.color.red, halo.color.green, halo.color.blue, halo.color.alpha, uniforms.u_halo_color as Cartesian4);
  uniforms.u_halo_width = halo.width;
  uniforms.u_halo_blur = halo.blur;
  uniforms.u_symbol_opacity = symbolOpacity(layer, `${half.part}-opacity`);
}

/** Each drawable owner retains its binder interval while following camera zoom. */
function updateSymbolPaintFactors(paint: NonNullable<SymbolHalf['paint']>, zoom: number): void {
  const { config, prefix } = paint.geometry.paint!;
  for (const [index, property] of symbolPaintProperties.entries())
    paint.factors[index] = config.getInterpolationFactor(`${prefix}-${property}`, zoom);
}

/** Copy original worker endpoints only when their paint revision changes. */
function updateSymbolAttributePaint(paint: NonNullable<SymbolHalf['paint']>): void {
  const geometry = paint.geometry;
  const { config, prefix } = geometry.paint!;
  const views = symbolPaintProperties.map((property) => {
    const array = config.getAttributeArray(`${prefix}-${property}`);
    if (!array)
      return undefined;
    let cached = symbolPaintViews.get(array);
    if (!cached || cached.buffer !== array.arrayBuffer) {
      cached = {
        buffer: array.arrayBuffer,
        values: new Float32Array(array.arrayBuffer),
      };
      symbolPaintViews.set(array, cached);
    }
    return { values: cached.values, components: array.bytesPerElement / Float32Array.BYTES_PER_ELEMENT };
  });
  const [color, halo, opacity, width, blur] = views;
  const scalarChanged = !!(opacity || width || blur);
  for (const instance of geometry.instances) {
    for (let glyph = instance.vertexStart; glyph < instance.vertexStart + instance.vertexCount; glyph += 4) {
      const source = instance.paintVertexStart! + glyph - instance.vertexStart;
      const colorFrom = source * (color?.components ?? 0);
      const colorTo = colorFrom + (color?.components === 4
        ? 2
        : 0);
      const haloFrom = source * (halo?.components ?? 0);
      const haloTo = haloFrom + (halo?.components === 4
        ? 2
        : 0);
      const opacityFrom = source * (opacity?.components ?? 0);
      const widthFrom = source * (width?.components ?? 0);
      const blurFrom = source * (blur?.components ?? 0);
      const opacityMin = opacity ? opacity.values[opacityFrom] : 1;
      const opacityMax = opacity
        ? opacity.values[opacityFrom + (opacity.components === 2
          ? 1
          : 0)]
        : 1;
      const widthMin = width
        ? width.values[widthFrom]
        : -1;
      const widthMax = width
        ? width.values[widthFrom + (width.components === 2
          ? 1
          : 0)]
        : -1;
      const blurMin = blur
        ? blur.values[blurFrom]
        : -1;
      const blurMax = blur
        ? blur.values[blurFrom + (blur.components === 2
          ? 1
          : 0)]
        : -1;
      for (let vertex = glyph; vertex < glyph + 4; vertex++) {
        const offset = vertex * 4;
        if (color) {
          geometry.colors[offset] = color.values[colorFrom];
          geometry.colors[offset + 1] = color.values[colorFrom + 1];
          geometry.colors[offset + 2] = color.values[colorTo];
          geometry.colors[offset + 3] = color.values[colorTo + 1];
        }
        if (halo) {
          geometry.halos[offset] = halo.values[haloFrom];
          geometry.halos[offset + 1] = halo.values[haloFrom + 1];
          geometry.halos[offset + 2] = halo.values[haloTo];
          geometry.halos[offset + 3] = halo.values[haloTo + 1];
        }
        if (scalarChanged) {
          paint.sizes[offset + 1] = opacityMin;
          paint.sizes[offset + 2] = opacityMax;
          paint.sizes[offset + 3] = blurMin;
          paint.symbolModes[vertex * 2 + 1] = blurMax;
          paint.minfontscales[offset + 2] = widthMin;
          paint.minfontscales[offset + 3] = widthMax;
        }
      }
    }
  }
  paint.dirty |= (color ? 1 : 0) | (halo ? 2 : 0) | (scalarChanged ? 4 : 0);
}
/** Main-thread inputs for one tile's symbol batches. */
export interface SymbolTileInput {
  tileId: SceneTileId;
  featureIndex?: FeatureIndex;
  /** Cache key for the geometry extraction (stable per tile bucket instance). */
  tileKey: string;
  tileID: TileID;
  buckets: Record<string, Bucket>;
  collisionBoxArray: CollisionBoxArray;
  layers: readonly SymbolStyleLayer[];
  glyphAtlasImage?: { data: Uint8Array | Uint8ClampedArray; width: number; height: number };
  /**
   * Sprite atlas for icon batches. Carries the packed layout and revision
   * alongside the pixels so tiles with byte-identical atlases share one GPU
   * texture (see SymbolTileRenderer.iconSourceFor).
   */
  iconAtlas?: ImageAtlas;
  pixelRatio: number;
  /**
   * Style draw order, so placement prioritizes layers like MapLibre instead
   * of whichever tile arrived first. Optional for tests.
   */
  layerOrder?: ReadonlyMap<string, number>;
  /** Layer ids the tileset has excluded (hidden, or drawn by another track). */
  skipLayerIds?: ReadonlySet<string>;
}

interface SymbolTileEntry {
  input: SymbolTileInput;
  /**
   * One batch per symbol layer: the collision pass must place every layer,
   * not just the last one built (an earlier `geometry.text = batch.text`
   * overwrite left all but the final layer unculled).
   */
  batches: SymbolTileGeometry[];
  /**
   * Halves baked per layer (geometries + shared materials). Render
   * collections merge halves by layer and material (see mergeSymbolHalves),
   * so collections are not parallel to batches.
   */
  halves: SymbolHalf[];
  /** Merged render collections (one Primitive per layer and material). */
  collections: PrimitiveCollection[];
  /**
   * Fade-addressable merged primitives, parallel to collections: the exact
   * instance ids handed to Cesium plus their Primitives, so the tile fade
   * ticks instance attributes without rebuilding (see tickFades).
   */
  primitives: SymbolGpuResources[];
  /** Parallel to batches: the style layer each batch was built from. */
  layerIds: string[];
  key: string;
  /**
   * Materials referenced by the live collections (shared across tiles and
   * layers by paint/atlas key) and the shared atlas texture keys sampled.
   * Both are entry-counted: _retainEntry before the entry goes live,
   * _releaseEntry when it leaves.
   */
  materials: Set<Material>;
  atlasKeys: string[];
  /**
   * Whether this tile content has participated in a completed collision
   * layout. New generations wait for that commit before replacement handoff.
   */
  placed: boolean;
  /**
   * CPU-retained byte estimate, computed once when the entry is built.
   * Collision updates change values without changing array sizes, so the
   * per-frame memory walk reads this instead of re-summing every half.
   */
  bytes: number;
}

/** One retiring tile's fade state: per-instance write targets plus the clock. */
interface FadingSymbolEntry {
  entry: SymbolTileEntry;
  startedMs: number;
  durationMs: number;
  targets: Array<{ set: (value: number) => void }>;
}

/** The live (non-destroyed) collections of an entry, for tileset handoff. */
function liveCollectionsOf(entry: SymbolTileEntry): PrimitiveCollection[] {
  return entry.collections.filter((collection): collection is PrimitiveCollection => !!collection);
}

/** What retiring a tile produced: pooled, still-fading, or evicted collections. */
interface SymbolTileRetire {
  retired: PrimitiveCollection[];
  fading: PrimitiveCollection[];
  evicted: PrimitiveCollection[];
}

/** A cancelled fade: live entries stay attached, stale ones go out for destruction. */
interface SymbolFadeCancel {
  collections: PrimitiveCollection[];
  live: boolean;
}

/**
 * CPU-retained geometry bytes of an entry: the halves survive merging so
 * their opacity channels can be updated in place. Shared materials and
 * atlas textures are owned once and excluded.
 */
function symbolEntryBytes(entry: Pick<SymbolTileEntry, 'halves'>): number {
  let bytes = 0;
  for (const half of entry.halves) {
    bytes += geometryBytes(half.geometry);
  }
  return bytes;
}

/** Style draw order of one pending batch; unordered tests sort after. */
function layerOrderOf(entry: SymbolTileEntry, index: number): number {
  return entry.input.layerOrder?.get(entry.layerIds[index]) ?? Number.POSITIVE_INFINITY;
}

interface OrderedSymbolBatch extends SymbolPlacementBatch {
  tileId: SceneTileId;
  entry: SymbolTileEntry;
  index: number;
  order: number;
  halves: SymbolHalf[];
}

type SymbolPlacementPlanKind = 'target' | 'visible' | 'prospective';
interface SymbolPlacementPlan {
  revision: number;
  members: ReadonlySet<SceneTileId>;
  batches: readonly OrderedSymbolBatch[];
}

interface SymbolPlacementEntryIndex {
  layers: ReadonlyMap<string, SymbolStyleLayer>;
  halves: ReadonlyMap<string, SymbolHalf[]>;
}

function sameTileSet(a: ReadonlySet<SceneTileId>, b: ReadonlySet<SceneTileId>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const tileId of a) {
    if (!b.has(tileId)) {
      return false;
    }
  }
  return true;
}

function sameSymbolBatch(a: OrderedSymbolBatch, b: OrderedSymbolBatch): boolean {
  return a.entry === b.entry && a.index === b.index
    && a.options.textOptional === b.options.textOptional && a.options.iconOptional === b.options.iconOptional
    && a.options.textTranslation === b.options.textTranslation && a.options.iconTranslation === b.options.iconTranslation
    && a.options.cameraFilter === b.options.cameraFilter;
}

/** Resumable per-layer symbol extraction state (see stepBuild). */
export interface SymbolBuildState {
  input: SymbolTileInput;
  glyphSource: AtlasSource | undefined;
  iconSource: AtlasSource | undefined;
  batches: SymbolTileGeometry[];
  layerIds: string[];
  halves: SymbolHalf[];
  key: string;
  layerIndex: number;
  entry?: SymbolTileEntry;
  retainedMaterials: Set<Material>;
  resourceOwner: 'build' | 'entry' | 'released';
  /** Terrain sampling resumed across build steps before the entry exists. */
  heights?: SymbolHeightSampling;
}

export function beginSymbolBuild(
  input: SymbolTileInput,
  glyphSource: AtlasSource | undefined,
  iconSource: AtlasSource | undefined,
): SymbolBuildState {
  return {
    input,
    glyphSource,
    iconSource,
    batches: [],
    layerIds: [],
    halves: [],
    key: '',
    layerIndex: 0,
    retainedMaterials: new Set(),
    resourceOwner: 'build',
  };
}

/**
 * Resumable height writes over one generation's symbols: terrain under each
 * anchor (exaggerated as Cesium draws it) plus the height offset, or the
 * offsets alone without terrain. The budget is checked every 64 anchors, so
 * a dense tile spreads its first sampling over build steps or frames. A
 * terrain mesh's first lookup builds its index and cannot be split.
 */
class SymbolHeightSampling {
  readonly sources = new TerrainSampleSources();
  readonly exaggeration: string | undefined;
  changed = false;
  private _batch = 0;
  private _part = 0;
  private _instance = 0;
  private _reach = 0;
  private _partChanged = false;

  private readonly _sampleGround?: (longitude: number, latitude: number) => number;
  private readonly _batches: readonly SymbolTileGeometry[];
  private readonly _terrain: TerrainHeights | undefined;

  constructor(batches: readonly SymbolTileGeometry[], terrain: TerrainHeights | undefined) {
    this._batches = batches;
    this._terrain = terrain;
    this.exaggeration = terrain?.exaggerationKey;
    if (terrain) {
      const sources = this.sources;
      this._sampleGround = (longitude, latitude) => terrain.exaggerate(terrain.sample(longitude, latitude, sources));
    }
  }

  /** Returns true once every symbol is written. */
  step(exhausted: () => boolean): boolean {
    const terrain = this._terrain;
    let count = 0;
    while (this._batch < this._batches.length) {
      const batch = this._batches[this._batch];
      const part = this._part === 0
        ? batch.text
        : batch.icon;
      if (part) {
        while (this._instance < part.instances.length) {
          if (++count % 64 === 0 && exhausted())
            return false;
          const instance = part.instances[this._instance++];
          const ground = terrain && part.heightAnchorGround
            ? terrain.exaggerate(terrain.sample(instance.anchor.longitude, instance.anchor.latitude, this.sources))
            : 0;
          const height = Math.fround(ground + instance.heightOffset);
          this._reach = Math.max(this._reach, Math.abs(height));
          if (instance.line) {
            const line = instance.line;
            const previous = line.sampleGround;
            line.sampleGround = part.heightAnchorGround ? this._sampleGround : undefined;
            line.anchorHeight = height;
            // A refined path can change while the anchor stays at the same
            // height. Leave live glyph values in place until reprojection.
            if (line.sampleGround !== previous)
              this.changed = true;
            if (line.sampleGround && previous) {
              this._reach = Math.max(this._reach, part.heightReach);
              if (part.mapPitch)
                continue;
            }
            if (previous && !line.sampleGround) {
              part.heights.fill(height, instance.vertexStart, instance.vertexStart + instance.vertexCount);
              this._partChanged = true;
              continue;
            }
          }
          if (part.heights[instance.vertexStart] !== height) {
            part.heights.fill(height, instance.vertexStart, instance.vertexStart + instance.vertexCount);
            this._partChanged = true;
          }
        }
        part.heightReach = this._reach;
        if (this._partChanged)
          part.heightDirty = true;
        this.changed ||= this._partChanged;
      }
      this._instance = 0;
      this._reach = 0;
      this._partChanged = false;
      if (++this._part === 2) {
        this._part = 0;
        this._batch++;
      }
    }
    return true;
  }
}

const EMPTY_SYMBOL_COLLECTIONS: readonly PrimitiveCollection[] = [];

/**
 * Per-tile symbol collections.
 *
 * Symbols need an atlas texture per unique atlas content (one shared glyph
 * texture per tile, one shared sprite texture per sprite set) and a dedicated
 * SDF shader, so they live outside the Buffer*Collection track: one Primitive
 * per tile and shared material. Collision changes update its opacity VBO.
 */
export class SymbolTileRenderer {
  private readonly _picking: FeaturePicking;

  /** The scene's drawn terrain; absent in tests that place without a scene. */
  private readonly _terrain: TerrainHeights | undefined;

  constructor(picking = new FeaturePicking(), terrain?: TerrainHeights) {
    this._picking = picking;
    this._terrain = terrain;
  }

  private _tiles: Map<SceneTileId, SymbolTileEntry> = new Map();
  /**
   * The currently drawn generation may precede the tile's latest prepared entry.
   */
  private _visibleEntries: Map<SceneTileId, SymbolTileEntry> = new Map();

  private _imageUpdateRevision = -1;

  private _pendingImageEntries = new Set<SymbolTileEntry>();

  private _held = new Map<number, SymbolTileEntry>();

  private _nextHeldId = 0;

  private _excludedPlacementTiles = new Set<SceneTileId>();

  private _lineView: PlacementView | undefined;

  private _liveSelectionView: PlacementView | undefined;

  private readonly _liveCollision = new SymbolCollisionIndex();

  private _liveSelections = new WeakMap<SymbolTileGeometry, { selection: SymbolTileSelection; origin: object; order: number; fresh: boolean }>();

  private _liveSelectionRevision = 0;

  private _appliedLiveSelectionRevision = -1;

  private _liveSelectionPlanRevision = -1;
  /**
   * Scene visibility and replacement readiness are different collision scopes.
   */
  private _hiddenPlacementTiles = new Set<SceneTileId>();

  private _visibleInputsDirty = false;

  private _placementLayerInputs = new WeakMap<SymbolStyleLayer, {
    visible: boolean;
    textOptional: boolean;
    iconOptional: boolean;
    filter?: SymbolStyleLayer['_featureFilter'];
  }>();

  /** Per batch geometry; replaced when setFilter installs another camera filter. */
  private _cameraFilters = new WeakMap<SymbolTileGeometry, SymbolCameraFilter>();

  private _placementPlanRevision = 0;

  private _placementPlans = new Map<SymbolPlacementPlanKind, SymbolPlacementPlan>();

  private _placementEntryIndexes = new WeakMap<SymbolTileEntry, SymbolPlacementEntryIndex>();
  /** MapLibre keeps a completed placement recent for its 300ms fade interval. */
  static readonly PLACEMENT_RECENCY_MS = 300;
  static readonly PLACEMENT_BUDGET_MS = 2;

  private _placementScopeTurn = 0;

  private readonly _targetPlacement = new SymbolPlacementScope<OrderedSymbolBatch>(sameSymbolBatch, SymbolTileRenderer.PLACEMENT_RECENCY_MS);

  private readonly _visiblePlacement = new SymbolPlacementScope<OrderedSymbolBatch>(sameSymbolBatch, SymbolTileRenderer.PLACEMENT_RECENCY_MS);

  private readonly _handoffPlacement = new SymbolPlacementScope<OrderedSymbolBatch>(sameSymbolBatch, SymbolTileRenderer.PLACEMENT_RECENCY_MS);

  private _prospectiveVisibleTiles: ReadonlySet<SceneTileId> | undefined;
  /**
   * A removal leaves ghost boxes in an active generation, so the next
   * generation must rebuild its occupancy from the latest tile content.
   */
  private _fullReplaceNeeded = false;
  /**
   * Material factory by paint/atlas key (see _materialKey): tiles and layers
   * with identical paint over identical atlas content share one Material and
   * therefore one GPU texture, instead of uploading the atlas per
   * tile/layer. Collision flips mutate only the per-vertex opacity channel,
   * so the material and Primitive stay alive. Without sharing each layer
   * minted a Material whose GPU texture outlived its Primitive
   * (Primitive.destroy never frees appearances) - a full-atlas re-upload
   * plus a texture leak per tile per layer. Ownership is entry-counted in
   * _materialRefs; a zero-ref material is destroyed eagerly, factory entry
   * included. Atlas canvases/textures live in _shared under the source's
   * shareKey with the same entry-counted lifetime.
   */
  private _materials = new Map<string, Material>();

  private _materialRefs = new Map<Material, number>();
  /**
   * Live style zoom, set by the tileset every frame. Composite symbol sizes
   * carry their two zoom stops in the vertex, so this uniform interpolates
   * them: a zoom animation resizes labels continuously instead of stepping
   * at tile boundaries.
   */
  cameraZoom = 0;

  private _shared = new SharedAtlasTextures({ premultiplyAlpha: true });

  /** Terrain tiles and exaggeration each entry's heights were sampled with. */
  private _heightSamples = new WeakMap<SymbolTileEntry, { sources: TerrainSampleSources; exaggeration: string }>();

  /** Entries of the current refinement round, sampled within a frame budget. */
  private _heightQueue: SymbolTileEntry[] = [];

  /** The queue head being sampled, resumed in the next frame when its budget ends. */
  private _heightCursor: { entry: SymbolTileEntry; sampling: SymbolHeightSampling } | undefined;

  private _heightRoundStart = Number.NEGATIVE_INFINITY;

  /** A refinement waits for this time; MapLibre also re-places at most every 300 ms. */
  private _heightRoundDue: number | undefined;

  /** A placed generation's heights changed; collision must use them once the round ends. */
  private _placedHeightsChanged = false;

  private _pendingHeightHalves = new Set<SymbolHalf>();

  static readonly HEIGHT_ROUND_MS = 500;
  static readonly HEIGHT_BUDGET_MS = 1;

  private _payloadIds = new WeakMap<object, number>();

  private _payloadNextId = 1;

  get tileIds(): SceneTileId[] {
    return [
      ...this._tiles.keys(),
    ];
  }

  /** Live, replacement-held or fading resources still need current line projection. */
  get hasDrawableSymbols(): boolean {
    return this._tiles.size > 0 || this._held.size > 0 || this._fading.size > 0;
  }

  /** Live collections for one tile; the tileset may toggle their `show` flags. */
  getTileCollections(tileId: SceneTileId): readonly PrimitiveCollection[] {
    return this._tiles.get(tileId)?.collections ?? EMPTY_SYMBOL_COLLECTIONS;
  }

  /** Current committed tile content has participated in a complete layout. */
  isTilePlaced(tileId: SceneTileId): boolean {
    return this._tiles.get(tileId)?.placed === true;
  }

  /** Scene handoff may switch collections only after their layout became active. */
  isTilePlacementActive(tileId: SceneTileId): boolean {
    const entry = this._tiles.get(tileId);
    return !!entry && entry.placed && this._visibleEntries.get(tileId) === entry;
  }

  /** Geometry already extracted for a layer, including currently hidden layers. */
  hasTileLayer(tileId: SceneTileId, layerId: string): boolean {
    return this._tiles.get(tileId)?.layerIds.includes(layerId) === true;
  }

  /** Whether this tile can supply symbol coverage at the current style zoom. */
  hasTileVisibleSymbols(tileId: SceneTileId): boolean {
    const entry = this._visibleEntries.get(tileId) ?? this._tiles.get(tileId);
    if (!entry || !entry.collections.some(collection => !collection.isDestroyed())) {
      return false;
    }
    const metadata = this._placementEntryIndexFor(entry);
    return entry.batches.some((batch, index) => {
      const layerId = entry.layerIds[index];
      const layer = metadata.layers.get(layerId);
      if (layer?.isHidden(this.cameraZoom)) {
        return false;
      }
      const drawableParts = (['text', 'icon'] as const).filter(part => (batch[part]?.instances.length ?? 0) > 0);
      return !!layer && metadata.halves.get(layerId)?.some(half =>
        drawableParts.includes(half.part) && !half.material.isDestroyed()) === true;
    });
  }

  /** The scene's current symbol owner, independent of future replacement input. */
  setTilePlacementVisible(tileId: SceneTileId, visible: boolean): void {
    if (this._hiddenPlacementTiles.has(tileId) === !visible) {
      return;
    }
    if (visible) {
      this._hiddenPlacementTiles.delete(tileId);
    }
    else {
      this._hiddenPlacementTiles.add(tileId);
    }
    this._visibleInputsDirty = true;
    this._liveSelectionView = undefined;
  }

  /** Prepare a whole prospective owner set before the scene changes its draw cover. */
  prepareVisiblePlacement(tileIds: ReadonlySet<SceneTileId>): boolean {
    this._prospectiveVisibleTiles = new Set(tileIds);
    const prospective = this._placementPlanFor('prospective', this._lineView?.cameraZoom ?? this.cameraZoom, tileIds);
    const prepared = this._preparedForOwners(prospective);
    if (prepared) {
      this._prospectiveVisibleTiles = undefined;
      if (prepared !== this._handoffPlacement.complete) {
        this._handoffPlacement.clear();
      }
      return true;
    }
    if (prospective.length === 0) {
      this._handoffPlacement.completeEmpty(this._lineView ?? {
        viewProjection: new Float64Array(16),
        width: 0,
        height: 0,
        pixelRatio: 1,
        cameraZoom: this.cameraZoom,
        cameraToCenterDistance: undefined,
        orthographic: false,
        mercatorProjection: false,
      });
      this._prospectiveVisibleTiles = undefined;
      return true;
    }
    this._handoffPlacement.prepare(prospective);
    return false;
  }

  /** Atomically apply a complete layout to exactly the scene's new owners. */
  activatePreparedPlacement(): boolean {
    const owners = new Set([
      ...this._tiles.keys(),
    ].filter(tileId => !this._hiddenPlacementTiles.has(tileId)));
    const visible = this._placementPlanFor('prospective', this._lineView?.cameraZoom ?? this.cameraZoom, owners);
    const prepared = this._preparedForOwners(visible);
    if (!prepared || (this._visiblePlacement.complete?.pass === prepared.pass && !this._visibleInputsDirty)) {
      return false;
    }
    const projections = new SymbolProjectionContext();
    this._commitPlacement(prepared.pass, prepared.batches, () => true, projections, this._lineView);
    let generationsChanged = false;
    for (const [tileId, entry] of this._tiles) {
      generationsChanged ||= this._visibleEntries.get(tileId) !== entry;
      this._visibleEntries.set(tileId, entry);
    }
    if (generationsChanged) {
      this._placementPlanRevision++;
    }
    this._visiblePlacement.prepare(visible);
    this._visiblePlacement.activate(prepared, this._lineView ?? prepared.view);
    this._visibleInputsDirty = false;
    this._prospectiveVisibleTiles = undefined;
    this._handoffPlacement.clear();
    if (this._lineView) {
      this._filterVisibleSelection(this._lineView, projections);
    }
    return true;
  }

  private _preparedForOwners(batches: readonly OrderedSymbolBatch[]): SymbolPlacementGeneration<OrderedSymbolBatch> | undefined {
    for (const scope of [this._targetPlacement, this._handoffPlacement, this._visiblePlacement]) {
      const prepared = scope.complete;
      if (prepared && prepared.batches.length === batches.length
        && prepared.batches.every((batch, index) => sameSymbolBatch(batch, batches[index]) && this._tiles.get(batch.tileId) === batch.entry)
        && this._canActivatePlacement(prepared)) {
        return prepared;
      }
    }
    return undefined;
  }

  private _canActivatePlacement(prepared: SymbolPlacementGeneration<OrderedSymbolBatch>): boolean {
    if (!this._lineView || samePlacementView(prepared.view, this._lineView)) {
      return true;
    }
    // An unaffected nonempty entry cannot make an empty successor safe. Its
    // selected-only live filter has no candidates to recover in the new view.
    const selected = new Map<SymbolTileEntry, boolean>();
    for (const [index, batch] of prepared.batches.entries()) {
      selected.set(batch.entry, selected.get(batch.entry) === true || prepared.pass.hasSelectedCandidates(index));
    }
    const emptySuccessor = prepared.batches.some(batch => (this._hiddenPlacementTiles.has(batch.tileId) || this._visibleEntries.get(batch.tileId) !== batch.entry) && !selected.get(batch.entry));
    if (!emptySuccessor) {
      return true;
    }
    // Keep the old complete cover until a current-view pass can confirm the
    // successor's empty result. A first load has no prior cover to preserve.
    return ![...this._visibleEntries].some(([tileId, entry]) => !this._hiddenPlacementTiles.has(tileId)
      && !selected.has(entry) && entry.batches.some(batch => this._liveSelections.get(batch)?.selection.hasCandidates));
  }

  /** Future replacement input, independently of the scene's current owners. */
  setTilePlacementEligible(tileId: SceneTileId, eligible: boolean): void {
    if (this._excludedPlacementTiles.has(tileId) === !eligible) {
      return;
    }
    if (eligible) {
      this._excludedPlacementTiles.delete(tileId);
    }
    else {
      this._excludedPlacementTiles.add(tileId);
    }
    this._invalidatePlacementInputs();
  }

  /**
   * Live/fading/retired tile and Primitive counts for diagnostics. Cesium may
   * emit multiple DrawCommands from one Primitive; the tileset counts commands.
   */
  get stats(): { tiles: number; fadingTiles: number; retiredTiles: number; primitives: number } {
    let primitives = 0;
    for (const entry of this._tiles.values()) {
      primitives += entry.primitives.length;
    }
    return {
      tiles: this._tiles.size,
      fadingTiles: this._fading.size,
      retiredTiles: this._retired.size,
      primitives,
    };
  }

  /**
   * Per-tile byte estimates for the memory budget, live then retired
   * oldest-first (the budget's LRU order). Fading entries are pinned:
   * attached but out of view, never evict mid-fade.
   */
  visitMemoryEntries(visit: MemoryBudgetVisitor): void {
    for (const [tileId, entry] of this._tiles) {
      // Live entries are attached to the scene: pinned, never evictable.
      visit(tileId, entry.bytes, true);
    }
    for (const [id, entry] of this._held) {
      visit(`held:${id}`, entry.bytes, true);
    }
    for (const [tileId, fading] of this._fading) {
      visit(tileId, fading.entry.bytes, true);
    }
    for (const [tileId, entry] of this._retired.entries()) {
      visit(tileId, entry.bytes);
    }
  }

  /**
   * Register a finished {@link SymbolBuildState}. The publish path extracts
   * across frames, then swaps the tile's collections at commit.
   * Returns the new collections alongside the retired ones for the tileset to
   * swap in the scene.
   */
  commitBuild(state: SymbolBuildState): {
    added: PrimitiveCollection[];
    removed: PrimitiveCollection[];
    retained?: { collections: PrimitiveCollection[]; release: () => void };
  } {
    if (state.resourceOwner !== 'build') {
      throw new Error('commitBuild called after symbol build ownership ended');
    }
    if (!state.entry) {
      throw new Error('commitBuild called on an unfinished symbol build');
    }
    if (state.entry.collections.length === 0) {
      // A tile can carry atlas payloads but no drawable symbols. Do not keep
      // their textures resident or put an empty entry into placement.
      this.releaseBuild(state);
      return {
        added: [],
        removed: this.removeTile(state.input.tileId),
      };
    }
    this._retainBuildMaterials(state, state.entry.materials);
    state.resourceOwner = 'entry';
    const previous = this._tiles.get(state.input.tileId);
    const current = this._visibleEntries.get(state.input.tileId);
    const heldId = previous
      ? ++this._nextHeldId
      : undefined;
    if (previous) {
      // SceneCollections keeps these primitives visible until the replacement
      // uploads. Keep the resources they sample alive for the same interval.
      this._retainEntryMaterials(previous);
      for (const key of previous.atlasKeys) {
        this._shared.retain(key);
      }
      this._held.set(heldId!, previous);
    }
    // Eligibility belongs to the logical tile's current cover, so a content
    // replacement preserves it while explicit removal clears it.
    const excluded = this._excludedPlacementTiles.has(state.input.tileId);
    const hidden = this._hiddenPlacementTiles.has(state.input.tileId);
    const removed = this.removeTile(state.input.tileId);
    if (excluded) {
      this._excludedPlacementTiles.add(state.input.tileId);
    }
    if (hidden) {
      this._hiddenPlacementTiles.add(state.input.tileId);
    }
    this._tiles.set(state.input.tileId, state.entry);
    this._visibleEntries.set(state.input.tileId, current ?? state.entry);
    if (state.entry.input.iconAtlas) {
      this._pendingImageEntries.add(state.entry);
    }
    // A newly published generation stays hidden until its joint collision
    // layout commits. The previous generation can remain visible during the
    // tileset's GPU-ready AND placement-ready replacement handoff.
    for (const batch of state.entry.batches) {
      for (const part of [batch.text, batch.icon]) {
        if (part) {
          part.opacities.fill(0);
          part.opacityDirty = true;
        }
      }
    }
    for (const half of state.entry.halves) {
      this._syncOpacity(half);
    }
    this._invalidatePlacementInputs();
    return {
      added: state.entry.collections.filter((collection): collection is PrimitiveCollection => !!collection),
      removed,
      retained: previous && {
        collections: liveCollectionsOf(previous),
        release: () => {
          if (this._held.delete(heldId!)) {
            this._releaseEntry(previous);
          }
        },
      },
    };
  }

  /**
   * Bake one layer's halves during tile publication. Halves merge by shared
   * material at commit; collision changes only update their opacity VBOs.
   */
  private _buildLayer(
    input: SymbolTileInput,
    layer: SymbolStyleLayer,
    bucket: SymbolBucket,
    batch: SymbolTileGeometry,
    glyphSource: AtlasSource | undefined,
    iconSource: AtlasSource | undefined,
  ): SymbolHalf[] {
    // Keep uniform opacity in the material and feature opacity in glyph paint,
    // leaving the collision stream exclusively owned by placement.
    const { textColor, iconColor } = symbolLayerColors(layer);
    const halo = symbolHalo(layer);
    // The transition tree identifies a paint schema across all of its ticks.
    // A later style mutation gets another tree, preserving the held material.
    const paintOwner = `${this._payloadId(layer)}/${this._payloadId(layer._transitioningPaint)}`;
    const textMaterial = batch.text && glyphSource
      ? this._cachedMaterial(this._materialKey(true, input.pixelRatio, glyphSource, iconSource), () => symbolMaterial(glyphSource, textColor, true, input.pixelRatio, halo, iconSource, symbolOpacity(layer, 'text-opacity')), paintOwner)
      : undefined;
    const iconHalo = symbolHalo(layer, 'icon');
    const iconMaterial = batch.icon && iconSource
      ? this._cachedMaterial(this._materialKey(false, input.pixelRatio, iconSource, undefined), () => symbolMaterial(iconSource, iconColor, false, input.pixelRatio, iconHalo, undefined, symbolOpacity(layer, 'icon-opacity')), paintOwner)
      : undefined;
    // Point shared materials at the shared atlas textures: one GPU texture
    // per atlas content instead of one per material. Adoption happens in
    // update() with the frame context, before first render.
    if (textMaterial && glyphSource) {
      this._shared.track(glyphSource.shareKey, textMaterial, 'u_texture');
      this._shared.track(iconSource?.shareKey ?? glyphSource.shareKey, textMaterial, 'u_texture_icon');
    }
    if (iconMaterial && iconSource) {
      this._shared.track(iconSource.shareKey, iconMaterial, 'u_texture');
      this._shared.track(iconSource.shareKey, iconMaterial, 'u_texture_icon');
    }
    const halves = buildSymbolHalves({
      tileId: input.tileId,
      layerId: layer.id,
      geometry: batch,
      textAtlas: glyphSource,
      iconAtlas: iconSource,
      textColor,
      iconColor,
      textHalo: halo,
      pixelRatio: input.pixelRatio,
      textMaterial,
      iconMaterial,
    });
    for (const half of halves) {
      if (this._picking.enabled('symbol')) {
        const featureRanges = bucket[half.part].programConfigurations.getFeatureRanges();
        half.pickInstances = batch[half.part]!.instances.map((instance, symbolIndex) => {
          const featureIndex = symbolSourceFeatureIndex(featureRanges, instance);
          if (featureIndex === undefined)
            throw new Error(`Picking symbol ${symbolIndex} in ${layer.id} requires its source feature paint range`);
          return {
            vertexStart: instance.vertexStart,
            vertexCount: instance.vertexCount,
            id: this._picking.feature(layer, input.featureIndex, featureIndex),
          };
        });
      }
      half.translation = readSymbolTranslation(layer.paint, half.part);
      if (this._lineView && half.translation !== NO_SYMBOL_TRANSLATION)
        resolveSymbolTranslation(half.translation, this._lineView.cameraZoom, this._lineView.bearing, half.translationOffset);
      let committed = this._materialPaint.get(half.material);
      if (!committed) {
        committed = this._committedPaintFor(layer, half.part);
        this._materialPaint.set(half.material, committed);
      }
      this._halfPaint.set(half, committed);
    }
    return halves;
  }

  private _payloadId(data: object): number {
    let id = this._payloadIds.get(data);
    if (id === undefined) {
      id = this._payloadNextId++;
      this._payloadIds.set(data, id);
    }
    return id;
  }

  /**
   * Register the tile's single-channel glyph pixels once. Materials declare
   * their sampler with Cesium's default image until the retained R8 texture
   * is adopted; glyphs never expand through an RGBA canvas.
   */
  glyphSourceFor(image: NonNullable<SymbolTileInput['glyphAtlasImage']>): AtlasSource {
    const shareKey = `glyph/payload${this._payloadId(image.data)}/${image.width}x${image.height}`;
    this._shared.bytes(shareKey, image.data, PixelFormat.RED, image.width, image.height);
    return {
      image: Material.DefaultImageId,
      width: image.width,
      height: image.height,
      shareKey,
    };
  }

  /**
   * Reuse one canvas for tiles with the same sprite layout and revisions.
   * The shared registry releases it when the last tile leaves.
   */
  iconSourceFor(iconAtlas: NonNullable<SymbolTileInput['iconAtlas']>): AtlasSource {
    const { image } = iconAtlas;
    const shareKey = iconAtlasShareKey(iconAtlas.iconPositions);
    const canvas = this._shared.canvas(shareKey, image.width, image.height, () => iconAtlasSource(image.data, image.width, image.height, shareKey).image);
    return {
      image: canvas,
      width: canvas.width,
      height: canvas.height,
      shareKey,
    };
  }

  private _materialKey(
    isText: boolean,
    pixelRatio: number,
    atlas: AtlasSource,
    iconAtlas: AtlasSource | undefined,
  ): string {
    const atlasKey = (source: AtlasSource): string => `${source.shareKey}:${source.width}x${source.height}`;
    return [
      isText ? 't' : 'i',
      pixelRatio,
      atlasKey(atlas),
      iconAtlas
        ? atlasKey(iconAtlas)
        : '-',
    ].join('|');
  }

  /**
   * Return the shared material for a paint/atlas key, creating it on miss.
   * Tiles of one layer revision share materials and atlas textures. Separate
   * layer revisions preserve held paint during replacement. Entry references
   * release the material when the last generation leaves.
   */
  private readonly _materialPaintOwners = new WeakMap<Material, string>();
  private readonly _materialPaint = new WeakMap<Material, CommittedSymbolPaint>();
  private readonly _halfPaint = new WeakMap<SymbolHalf, CommittedSymbolPaint>();
  private readonly _layerPaint = new WeakMap<SymbolStyleLayer, Partial<Record<'text' | 'icon', CommittedSymbolPaint>>>();

  private _committedPaintFor(layer: SymbolStyleLayer, part: 'text' | 'icon'): CommittedSymbolPaint {
    let parts = this._layerPaint.get(layer);
    if (!parts) {
      parts = {};
      this._layerPaint.set(layer, parts);
    }
    let committed = parts[part];
    if (!committed || committed.revision !== layer.paintRevision) {
      committed = {
        revision: layer.paintRevision,
        camera: freezeSymbolCameraPaint(layer, part),
      };
      parts[part] = committed;
    }
    return committed;
  }

  private _cachedMaterial(key: string, create: () => Material, owner: string): Material {
    key += `/paint${owner}`;
    let material = this._materials.get(key);
    if (!material || material.isDestroyed()) {
      material = create();
      this._materials.set(key, material);
      this._materialPaintOwners.set(material, owner);
    }
    return material;
  }

  private _retainMaterial(material: Material): void {
    // Tile extraction can finish after this frame's camera update. A new
    // atlas material must already use the current units on its first paint.
    material.uniforms.u_camera_zoom = this.cameraZoom;
    if (this._lineView) {
      material.uniforms.u_symbol_camera_distance = this._lineView.cameraToCenterDistance ?? 0;
      material.uniforms.u_symbol_orthographic = this._lineView.orthographic ? 1 : 0;
      material.uniforms.u_symbol_mercator_projection = this._lineView.mercatorProjection ? 1 : 0;
    }
    this._materialRefs.set(material, (this._materialRefs.get(material) ?? 0) + 1);
  }

  private _retainBuildMaterials(state: SymbolBuildState, materials: Iterable<Material>): void {
    for (const material of materials) {
      if (!state.retainedMaterials.has(material)) {
        state.retainedMaterials.add(material);
        this._retainMaterial(material);
      }
    }
  }

  private _releaseMaterial(material: Material): void {
    const held = this._materialRefs.get(material);
    if (held === undefined)
      throw new Error('Symbol material released without a matching retain.');
    const refs = held - 1;
    if (refs > 0) {
      this._materialRefs.set(material, refs);
      return;
    }
    this._materialRefs.delete(material);
    for (const [key, cached] of this._materials) {
      if (cached === material) {
        this._materials.delete(key);
      }
    }
    if (!material.isDestroyed()) {
      material.destroy();
    }
  }

  /**
   * Retain an entry's materials (call before releasing the entry it replaces).
   */
  private _retainEntryMaterials(entry: SymbolTileEntry): void {
    for (const material of entry.materials) {
      this._retainMaterial(material);
    }
  }

  /**
   * Release an entry's materials and its transferred atlas holds, destroying
   * zeros. Atlas holds arrive with the build (beginBuild retains) and
   * transfer to the committed entry, so addTile/commitBuild must retain
   * materials only - never re-retain the holds.
   */
  private _releaseEntry(entry: SymbolTileEntry): void {
    const tileId = entry.input.tileId;
    if (this._visibleEntries.get(tileId) === entry && this._tiles.get(tileId) !== entry) {
      this._visibleEntries.delete(tileId);
      this._placementPlanRevision++;
      this._visibleInputsDirty = true;
    }
    this._pendingImageEntries.delete(entry);
    for (const half of entry.halves) {
      this._pendingDynamicHalves.delete(half);
      this._pendingOpacityHalves.delete(half);
      this._pendingHeightHalves.delete(half);
      this._pendingPaintHalves.delete(half);
    }
    for (const material of entry.materials) {
      this._releaseMaterial(material);
    }
    for (const key of entry.atlasKeys) {
      this._shared.release(key);
    }
  }

  /**
   * Destroy every material and atlas texture (style swap / destroy).
   */
  private _destroyAllMaterials(): void {
    for (const material of new Set([
      ...this._materials.values(),
      ...this._materialRefs.keys(),
    ])) {
      if (!material.isDestroyed()) {
        material.destroy();
      }
    }
    this._materials.clear();
    this._materialRefs.clear();
    this._shared.clear();
  }

  /**
   * Every Material referenced by an entry's live collections.
   */
  private static _entryMaterials(entry: SymbolTileEntry): Set<Material> {
    const materials = new Set<Material>();
    for (const collection of entry.collections) {
      if (!collection) {
        continue;
      }
      for (let i = 0; i < collection.length; i++) {
        const material = (collection.get(i) as unknown as { appearance?: { material?: Material } }).appearance?.material;
        if (material) {
          materials.add(material);
        }
      }
    }
    return materials;
  }

  /**
   * Resumable per-layer symbol build. Extraction dominates (per-instance quad
   * projection for every label of the layer), so slicing by layer bounds the
   * publish path; the detached entry commits to the tile map whole.
   * Resolving the sources retains their shared atlas holds, which transfer
   * to the committed entry (released by removeTile) or are released by
   * releaseBuild when the build is abandoned.
   */
  beginBuild(input: SymbolTileInput): SymbolBuildState {
    const glyphSource = input.glyphAtlasImage
      ? this.glyphSourceFor(input.glyphAtlasImage)
      : undefined;
    const iconSource = input.iconAtlas
      ? this.iconSourceFor(input.iconAtlas)
      : undefined;
    if (glyphSource) {
      this._shared.retain(glyphSource.shareKey);
    }
    if (iconSource && iconSource.shareKey !== glyphSource?.shareKey) {
      this._shared.retain(iconSource.shareKey);
    }
    return beginSymbolBuild(input, glyphSource, iconSource);
  }

  /**
   * Release a cancelled build's detached collections, materials and atlas
   * holds. Committed entries own these resources instead.
   */
  releaseBuild(state: SymbolBuildState): void {
    if (state.resourceOwner !== 'build')
      return;
    state.resourceOwner = 'released';
    for (const collection of state.entry?.collections ?? []) {
      if (!collection.isDestroyed())
        collection.destroy();
    }
    for (const material of state.retainedMaterials)
      this._releaseMaterial(material);
    state.retainedMaterials.clear();
    if (state.glyphSource) {
      this._shared.release(state.glyphSource.shareKey);
    }
    if (state.iconSource && state.iconSource.shareKey !== state.glyphSource?.shareKey) {
      this._shared.release(state.iconSource.shareKey);
    }
  }

  stepBuild(state: SymbolBuildState, budget: Budget): boolean {
    const { input } = state;
    if (state.layerIndex === 0)
      this._retainBuildMaterials(state, state.halves.map(half => half.material));
    // Always finish at least one layer per call to prevent livelock.
    let first = true;
    while (state.layerIndex < input.layers.length) {
      if (!first && budget.exhausted) {
        return false;
      }
      first = false;
      const layer = input.layers[state.layerIndex++];
      if (input.skipLayerIds?.has(layer.id)) {
        continue;
      }
      const bucket = input.buckets[layer.id];
      if (!(bucket instanceof SymbolBucket)) {
        continue;
      }
      const batch = symbolBucketGeometry(bucket, input.tileID, input.tileKey, input.collisionBoxArray, layer.id);
      if (!batch.text && !batch.icon) {
        continue;
      }
      state.batches.push(batch);
      state.layerIds.push(layer.id);
      const halves = this._buildLayer(input, layer, bucket, batch, state.glyphSource, state.iconSource);
      this._retainBuildMaterials(state, halves.map(half => half.material));
      if (halves.length > 0) {
        state.key += `${layer.id}/${input.tileKey}/${input.pixelRatio};`;
        state.halves.push(...halves);
      }
    }
    // Sample terrain before the entry exists, under the publish budget, so
    // its first placement and draw already stand on the ground.
    if (this._terrain?.enabled) {
      state.heights ??= new SymbolHeightSampling(state.batches, this._terrain);
      if (!state.heights.step(() => budget.exhausted))
        return false;
    }
    const merged = mergeSymbolHalves(input.tileId, state.halves);
    state.entry = {
      input,
      batches: state.batches,
      halves: state.halves,
      collections: merged
        ? [merged.collection]
        : [],
      primitives: merged
        ? merged.primitives
        : [],
      layerIds: state.layerIds,
      key: state.key,
      placed: false,
      materials: new Set(),
      atlasKeys: [
        ...(state.glyphSource
          ? [state.glyphSource.shareKey]
          : []),
        ...(state.iconSource && state.iconSource.shareKey !== state.glyphSource?.shareKey
          ? [state.iconSource.shareKey]
          : []),
      ],
      bytes: 0,
    };
    if (state.heights)
      this._finishHeights(state.entry, state.heights);
    state.entry.materials = SymbolTileRenderer._entryMaterials(state.entry);
    state.entry.bytes = symbolEntryBytes(state.entry);
    return true;
  }

  private _pendingOpacityHalves = new Set<SymbolHalf>();

  private _pendingDynamicHalves = new Set<SymbolHalf>();

  private _pendingPaintHalves = new Set<SymbolHalf>();

  private _syncPaint(half: SymbolHalf): void {
    half.paint?.target?.primitive.syncPaint(half);
    if (half.paint?.dirty)
      this._pendingPaintHalves.add(half);
    else this._pendingPaintHalves.delete(half);
  }

  private _syncOpacity(half: SymbolHalf): void {
    half.opacity?.target?.primitive.syncOpacity(half);
    if (half.opacity?.geometry.opacityDirty) {
      this._pendingOpacityHalves.add(half);
    }
    else {
      this._pendingOpacityHalves.delete(half);
    }
  }

  private _syncHeight(half: SymbolHalf): void {
    half.opacity?.target?.primitive.syncHeight(half);
    if (half.opacity?.geometry.heightDirty)
      this._pendingHeightHalves.add(half);
    else this._pendingHeightHalves.delete(half);
  }

  /** Publish a finished sampling: record its sources and upload changed heights. */
  private _finishHeights(entry: SymbolTileEntry, sampling: SymbolHeightSampling): void {
    if (sampling.exaggeration === undefined)
      this._heightSamples.delete(entry);
    else this._heightSamples.set(entry, { sources: sampling.sources, exaggeration: sampling.exaggeration });
    if (sampling.changed) {
      for (const half of entry.halves)
        this._syncHeight(half);
      this._placedHeightsChanged ||= entry.placed;
    }
  }

  /**
   * Generations normally arrive sampled by their build (see stepBuild).
   * Placed generations re-sample when finer terrain draws under them or the
   * exaggeration changes, in rounds at most every HEIGHT_ROUND_MS whose
   * sampling is spread over frames; the round's height changes reach
   * collision together, so streaming terrain cannot restart placement
   * every frame.
   */
  private _updateHeights(terrain: TerrainHeights): void {
    const entries = new Set([
      ...this._tiles.values(),
      ...this._visibleEntries.values(),
    ]);
    this._heightRoundDue = undefined;
    if (!terrain.enabled) {
      // Terrain removed: return to the offsets the generation started with.
      for (const entry of entries) {
        if (this._heightSamples.has(entry)) {
          const sampling = new SymbolHeightSampling(entry.batches, undefined);
          sampling.step(() => false);
          this._finishHeights(entry, sampling);
        }
      }
      this._heightQueue.length = 0;
      this._heightCursor = undefined;
    }
    else {
      const now = performance.now();
      const exaggeration = terrain.exaggerationKey;
      // Built while terrain was off: sample first, ahead of any round.
      for (const entry of entries) {
        if (!this._heightSamples.has(entry) && this._heightCursor?.entry !== entry && !this._heightQueue.includes(entry))
          this._heightQueue.unshift(entry);
      }
      if (this._heightQueue.length === 0 && !this._heightCursor) {
        const stale = [...entries].filter((entry) => {
          const sample = this._heightSamples.get(entry)!;
          return sample.exaggeration !== exaggeration || sample.sources.refined;
        });
        if (stale.length > 0) {
          if (now - this._heightRoundStart >= SymbolTileRenderer.HEIGHT_ROUND_MS) {
            this._heightQueue = stale;
            this._heightRoundStart = now;
          }
          else {
            this._heightRoundDue = this._heightRoundStart + SymbolTileRenderer.HEIGHT_ROUND_MS;
          }
        }
      }
      const deadline = now + SymbolTileRenderer.HEIGHT_BUDGET_MS;
      const exhausted = () => performance.now() >= deadline;
      while (this._heightCursor || this._heightQueue.length > 0) {
        if (!this._heightCursor) {
          const entry = this._heightQueue.shift()!;
          if (!entries.has(entry))
            continue;
          this._heightCursor = {
            entry,
            sampling: new SymbolHeightSampling(entry.batches, terrain),
          };
        }
        const { entry, sampling } = this._heightCursor;
        if (!sampling.step(exhausted))
          break;
        this._heightCursor = undefined;
        this._finishHeights(entry, sampling);
        if (exhausted())
          break;
      }
    }
    if (this._heightQueue.length === 0 && !this._heightCursor && this._placedHeightsChanged) {
      this._placedHeightsChanged = false;
      this._invalidatePlacementInputs();
    }
  }

  private _syncDynamic(half: SymbolHalf): void {
    half.dynamic?.target?.primitive.syncDynamic(half);
    if (half.dynamic?.dirty) {
      this._pendingDynamicHalves.add(half);
    }
    else {
      this._pendingDynamicHalves.delete(half);
    }
  }

  private _drainPendingAttributes(): void {
    for (const half of [...this._pendingOpacityHalves]) {
      this._syncOpacity(half);
    }
    for (const half of [...this._pendingHeightHalves]) {
      this._syncHeight(half);
    }
    for (const half of [...this._pendingDynamicHalves]) {
      this._syncDynamic(half);
    }
    for (const half of [...this._pendingPaintHalves]) {
      this._syncPaint(half);
    }
  }

  /**
   * Reproject recoverable candidates, preserving each held/fading generation.
   */
  private _updateLineLabels(view: PlacementView, entries: Iterable<SymbolTileEntry>, projections: SymbolProjectionContext): void {
    for (const entry of entries) {
      const metadata = this._placementEntryIndexFor(entry);
      for (let index = 0; index < entry.batches.length; index++) {
        const geometry = entry.batches[index];
        const baseline = this._liveSelections.get(geometry);
        this._updateSelectedLineBatch(view, geometry, metadata.halves.get(entry.layerIds[index]) ?? [], baseline?.selection, projections);
      }
    }
  }

  /**
   * Camera movement and new selections publish through the same current view.
   */
  private _updateSelectedLineBatch(view: PlacementView, geometry: SymbolTileGeometry, halves: readonly SymbolHalf[], selection: SymbolTileSelection | undefined, projections: SymbolProjectionContext): void {
    const variableChanged = selection && geometry.text?.variablePlacements && updateVariableSymbolGeometry(geometry, view, projections, halves.find(half => half.part === 'text')?.translation, halves.find(half => half.part === 'icon')?.translation);
    for (const half of halves) {
      const dynamic = half.dynamic;
      if (!dynamic || dynamic.geometry !== geometry[half.part]) {
        continue;
      }
      if (variableChanged?.has(half.part) || (selection && updateLineSymbolGeometry(dynamic.geometry, view, selection.instanceIndices(half.part), projections, half.translation))) {
        dynamic.dirty = true;
      }
      if (dynamic.geometry.heightDirty)
        this._syncHeight(half);
      this._syncDynamic(half);
    }
  }

  private* _drawableLineEntries(): IterableIterator<SymbolTileEntry> {
    yield* this._tiles.values();
    yield* this._held.values();
    for (const { entry } of this._fading.values()) {
      yield entry;
    }
  }

  /** Patch bitmap samplers without rebuilding quads or collision placement. */
  refreshImages(images: StyleImages): boolean {
    if (this._imageUpdateRevision !== images.imageUpdateRevision) {
      for (const entry of this._drawableLineEntries()) {
        if (entry.input.iconAtlas) {
          this._pendingImageEntries.add(entry);
        }
      }
    }
    let changed = false;
    for (const entry of this._pendingImageEntries) {
      changed = this._refreshEntryImages(entry, images) || changed;
    }
    this._pendingImageEntries.clear();
    this._imageUpdateRevision = images.imageUpdateRevision;
    return changed;
  }

  private _refreshEntryImages(entry: SymbolTileEntry, images: StyleImages): boolean {
    const atlas = entry.input.iconAtlas;
    if (!atlas) {
      return false;
    }
    atlas.patchUpdatedImages(images);
    const iconKey = iconAtlasShareKey(atlas.iconPositions);
    if (entry.atlasKeys.includes(iconKey)) {
      return false;
    }
    const iconSource = this.iconSourceFor(atlas);
    this._shared.retain(iconKey);
    const replacements = new Map<Material, Material>();
    for (const previous of entry.materials) {
      const material = this._copyMaterial(entry, previous, iconSource, this._materialPaintOwners.get(previous)!);
      const committed = this._materialPaint.get(previous);
      if (committed)
        this._materialPaint.set(material, committed);
      replacements.set(previous, material);
    }
    this._replaceEntryMaterials(entry, replacements);
    entry.atlasKeys = entry.atlasKeys.map((key) => {
      if (!key.startsWith('icon/')) {
        return key;
      }
      this._shared.release(key);
      return iconKey;
    });
    return true;
  }

  /** Copy a paint owner while reusing its atlas textures and camera uniforms. */
  private _copyMaterial(entry: SymbolTileEntry, previous: Material, iconSource: AtlasSource | undefined, owner: string): Material {
    const uniforms = previous.uniforms;
    const color = uniforms.u_color as Cartesian4;
    const haloColor = uniforms.u_halo_color as Cartesian4;
    const isText = uniforms.u_is_text as boolean;
    const source = isText
      ? this.glyphSourceFor(entry.input.glyphAtlasImage!)
      : iconSource!;
    const paint = new Color(color.x, color.y, color.z, color.w);
    const halo = {
      color: new Color(haloColor.x, haloColor.y, haloColor.z, haloColor.w),
      width: uniforms.u_halo_width as number,
      blur: uniforms.u_halo_blur as number,
    };
    const icon = isText ? iconSource : undefined;
    const material = this._cachedMaterial(
      this._materialKey(isText, uniforms.u_device_pixel_ratio as number, source, icon),
      () => symbolMaterial(source, paint, isText, uniforms.u_device_pixel_ratio as number, halo, icon, uniforms.u_symbol_opacity as number),
      owner,
    );
    material.uniforms.u_camera_zoom = uniforms.u_camera_zoom;
    material.uniforms.u_symbol_camera_distance = uniforms.u_symbol_camera_distance;
    material.uniforms.u_symbol_orthographic = uniforms.u_symbol_orthographic;
    material.uniforms.u_symbol_mercator_projection = uniforms.u_symbol_mercator_projection;
    this._shared.track(source.shareKey, material, 'u_texture');
    this._shared.track(iconSource?.shareKey ?? source.shareKey, material, 'u_texture_icon');
    return material;
  }

  /** Transfer entry references together with the GPU commands' material bindings. */
  private _replaceEntryMaterials(entry: SymbolTileEntry, replacements: Map<Material, Material>): void {
    for (const material of new Set(replacements.values()))
      this._retainMaterial(material);
    for (const primitive of entry.primitives)
      primitive.replaceMaterials(replacements);
    const previousMaterials = entry.materials;
    entry.materials = new Set(replacements.values());
    for (const material of previousMaterials) {
      this._releaseMaterial(material);
    }
  }

  /** A live transition/global-state tick must not overwrite an older drawable owner. */
  private _isolateHeldPaint(entry: SymbolTileEntry): boolean {
    let replacements: Map<Material, Material> | undefined;
    for (const half of entry.halves) {
      const committed = this._halfPaint.get(half);
      if (!committed?.camera || committed === this._materialPaint.get(half.material) || replacements?.has(half.material))
        continue;
      replacements ??= new Map();
      const iconSource = entry.input.iconAtlas
        ? this.iconSourceFor(entry.input.iconAtlas)
        : undefined;
      const owner = `${this._materialPaintOwners.get(half.material)!}/held${this._payloadId(committed)}`;
      const material = this._copyMaterial(entry, half.material, iconSource, owner);
      this._materialPaint.set(material, committed);
      replacements.set(half.material, material);
    }
    if (replacements) {
      for (const material of entry.materials) {
        if (!replacements.has(material))
          replacements.set(material, material);
      }
      this._replaceEntryMaterials(entry, replacements);
    }
    return !!replacements;
  }

  private _invalidatePlacementInputs(): void {
    this._placementPlanRevision++;
    this._fullReplaceNeeded = true;
  }

  private _placementEntryIndexFor(entry: SymbolTileEntry): SymbolPlacementEntryIndex {
    let metadata = this._placementEntryIndexes.get(entry);
    if (!metadata) {
      const halves = new Map<string, SymbolHalf[]>();
      for (const half of entry.halves) {
        let group = halves.get(half.layerId);
        if (!group) {
          group = [];
          halves.set(half.layerId, group);
        }
        group.push(half);
      }
      metadata = {
        layers: new Map(entry.input.layers.map(layer => [layer.id, layer])),
        halves,
      };
      this._placementEntryIndexes.set(entry, metadata);
    }
    return metadata;
  }

  private _cameraFilterFor(entry: SymbolTileEntry, index: number, layer: SymbolStyleLayer): SymbolCameraFilter | undefined {
    const filter = layer._featureFilter;
    if (!filter.needCamera)
      return undefined;
    const geometry = entry.batches[index];
    const cached = this._cameraFilters.get(geometry);
    if (cached?.filter === filter)
      return cached;
    const { input } = entry;
    const bucket = input.buckets[layer.id];
    if (!(bucket instanceof SymbolBucket) || !input.featureIndex)
      throw new Error(`Symbol layer ${layer.id} with a pitch or bearing filter requires its bucket and tile feature index`);
    const cameraFilter = new SymbolCameraFilter(filter, {
      geometry,
      bucket,
      featureIndex: input.featureIndex,
      sourceLayer: layer.sourceLayer ?? GEOJSON_TILE_LAYER_NAME,
      tileID: input.tileID,
    });
    this._cameraFilters.set(geometry, cameraFilter);
    return cameraFilter;
  }

  /**
   * Cache ordering and metadata independently from the moving collision view.
   */
  private _placementPlanFor(kind: SymbolPlacementPlanKind, cameraZoom: number, members: ReadonlySet<SceneTileId>): readonly OrderedSymbolBatch[] {
    // Prospective owners are explicit. For the two resident scopes cache
    // only their exceptions, not a copy of every drawable tile each frame.
    const cached = this._placementPlans.get(kind);
    if (cached && cached.revision === this._placementPlanRevision && sameTileSet(cached.members, members))
      return cached.batches;
    const entries = kind === 'visible'
      ? this._visibleEntries
      : this._tiles;
    const ordered: OrderedSymbolBatch[] = [];
    for (const [tileId, entry] of entries) {
      if (members.has(tileId) !== (kind === 'prospective'))
        continue;
      const metadata = this._placementEntryIndexFor(entry);
      for (let index = 0; index < entry.batches.length; index++) {
        const layerId = entry.layerIds[index];
        const layer = metadata.layers.get(layerId);
        if (layer?.isHidden(cameraZoom)) {
          continue;
        }
        const layout = layer?.layout as unknown as { get?: (name: string) => unknown } | undefined;
        ordered.push({
          tileId,
          entry,
          index,
          order: layerOrderOf(entry, index),
          geometry: entry.batches[index],
          options: {
            pairs: entry.batches[index].pairs,
            textOptional: layout?.get?.('text-optional') === true,
            iconOptional: layout?.get?.('icon-optional') === true,
            textTranslation: metadata.halves.get(layerId)?.find(half => half.part === 'text')?.translation ?? NO_SYMBOL_TRANSLATION,
            iconTranslation: metadata.halves.get(layerId)?.find(half => half.part === 'icon')?.translation ?? NO_SYMBOL_TRANSLATION,
            cameraFilter: layer && this._cameraFilterFor(entry, index, layer),
          },
          halves: metadata.halves.get(layerId) ?? [],
        });
      }
    }
    ordered.sort((a, b) => b.order - a.order
      || (a.tileId < b.tileId
        ? -1
        : a.tileId > b.tileId
          ? 1
          : 0)
        || a.index - b.index);
    this._placementPlans.set(kind, {
      revision: this._placementPlanRevision,
      members: new Set(members),
      batches: ordered,
    });
    return ordered;
  }

  private _commitPlacement(pass: SymbolPlacementPass, batches: readonly OrderedSymbolBatch[], include: (batchIndex: number) => boolean, projections: SymbolProjectionContext, view: PlacementView | undefined): void {
    const origin = {};
    pass.commit((batchIndex, selection) => {
      if (!include(batchIndex)) {
        return false;
      }
      const batch = batches[batchIndex];
      // Finished old-view work must not erase a current owner's recoverable
      // selection. New and hidden prepared owners still finish their handoff.
      return !this._lineView || samePlacementView(selection.view, this._lineView)
        || !this._liveSelections.has(batch.geometry)
        || this._visibleEntries.get(batch.tileId) !== batch.entry
        || this._hiddenPlacementTiles.has(batch.tileId);
    }, (batchIndex) => {
      for (const half of batches[batchIndex].halves) {
        this._syncOpacity(half);
      }
    }, (batchIndex, selection) => {
      const batch = batches[batchIndex];
      this._liveSelections.set(batch.geometry, {
        selection,
        origin,
        order: batch.order,
        fresh: true,
      });
      if (view) {
        this._updateSelectedLineBatch(view, batch.geometry, batch.halves, selection, projections);
      }
      if (this._visibleEntries.get(batch.tileId) === batch.entry && !this._hiddenPlacementTiles.has(batch.tileId)) {
        this._liveSelectionRevision++;
      }
    });
  }

  /**
   * Keep the completed candidates collision-safe in the current visible view.
   */
  private _filterVisibleSelection(view: PlacementView, projections: SymbolProjectionContext): void {
    if (this._appliedLiveSelectionRevision === this._liveSelectionRevision
      && this._liveSelectionPlanRevision === this._placementPlanRevision
      && samePlacementView(this._liveSelectionView, view)) {
      return;
    }
    const batches = this._placementPlanFor('visible', view.cameraZoom, this._hiddenPlacementTiles);
    // A just-published complete pass already made these exact-view decisions.
    let origin: object | undefined;
    const fresh = batches.every((batch) => {
      const baseline = this._liveSelections.get(batch.geometry);
      if (!baseline)
        return true;
      origin ??= baseline.origin;
      return baseline.fresh && baseline.origin === origin && baseline.order === batch.order
        && baseline.selection.matchesOptions(batch.options) && samePlacementView(baseline.selection.view, view);
    });
    if (!fresh) {
      this._liveCollision.clear();
      for (const batch of batches) {
        const baseline = this._liveSelections.get(batch.geometry);
        if (!baseline)
          continue;
        if (baseline.selection.filter(view, this._liveCollision, batch.options, projections)) {
          for (const half of batch.halves) {
            this._syncOpacity(half);
          }
        }
        // A variable anchor can switch while fixed justification leaves the
        // opacity mask unchanged. Publish its new displacement in this view.
        if (batch.geometry.text?.variablePlacements)
          this._updateSelectedLineBatch(view, batch.geometry, batch.halves, baseline.selection, projections);
        baseline.fresh = false;
      }
    }
    this._liveSelectionView = copyPlacementView(view);
    this._appliedLiveSelectionRevision = this._liveSelectionRevision;
    this._liveSelectionPlanRevision = this._placementPlanRevision;
  }

  private readonly _paintInputs = new WeakMap<SymbolTileEntry, { zoom: number; zoomDependent: boolean; revisions: number[] }>();

  /** Held generations keep committed endpoints; every drawable binder follows zoom. */
  private _updatePaint(zoom: number): void {
    let translationChanged = false;
    for (const entry of this._drawableLineEntries()) {
      const previous = this._paintInputs.get(entry);
      if (this._tiles.get(entry.input.tileId) !== entry) {
        const isolated = this._isolateHeldPaint(entry);
        if (isolated || !previous || (previous.zoomDependent && !samePaintZoom(previous.zoom, zoom))) {
          for (const half of entry.halves) {
            const camera = this._halfPaint.get(half)?.camera;
            if (camera) {
              const paint = camera(zoom);
              applySymbolUniformPaint(half, { paint });
              const translation = readSymbolTranslation(paint, half.part, half.translation);
              translationChanged ||= translation !== half.translation;
              half.translation = translation;
            }
            if (half.paint)
              updateSymbolPaintFactors(half.paint, zoom);
          }
          if (previous) {
            previous.zoom = zoom;
          }
          else {
            this._paintInputs.set(entry, {
              zoom,
              zoomDependent: entry.halves.some(half => !!this._halfPaint.get(half)?.camera || !!half.paint?.geometry.paint?.config.hasCompositeProperties()),
              revisions: [],
            });
          }
        }
        continue;
      }
      const layers = entry.input.layers;
      // A settled frame checks O(layers) scalars without allocating arrays or
      // walking symbol instances. Source-only attributes ignore camera zoom.
      const paintChanged = !previous
        || layers.some((layer, index) => previous.revisions[index] !== layer.paintRevision)
        || entry.batches.some((batch, index) => previous.revisions[layers.length + index * 2] !== (batch.text?.paint?.revision() ?? 0)
          || previous.revisions[layers.length + index * 2 + 1] !== (batch.icon?.paint?.revision() ?? 0));
      if (previous && !paintChanged && (!previous.zoomDependent || samePaintZoom(previous.zoom, zoom)))
        continue;
      const zoomDependent = paintChanged
        ? layers.some(layer => ([
          'text-color',
          'text-opacity',
          'text-halo-color',
          'text-halo-width',
          'text-halo-blur',
          'icon-color',
          'icon-opacity',
          'icon-halo-color',
          'icon-halo-width',
          'icon-halo-blur',
          'text-translate',
          'text-translate-anchor',
          'icon-translate',
          'icon-translate-anchor',
        ] as const).some(property => layer.paintChainHasExpressionKind(property, ['camera', 'composite'])))
        || entry.batches.some(batch => batch.text?.paint?.config.hasCompositeProperties() || batch.icon?.paint?.config.hasCompositeProperties())
        : previous!.zoomDependent;
      const byId = this._placementEntryIndexFor(entry).layers;
      for (const half of entry.halves) {
        const layer = byId.get(half.layerId)!;
        applySymbolUniformPaint(half, layer);
        const translation = readSymbolTranslation(layer.paint, half.part, half.translation);
        translationChanged ||= translation !== half.translation;
        half.translation = translation;
        const committed = this._committedPaintFor(layer, half.part);
        this._halfPaint.set(half, committed);
        this._materialPaint.set(half.material, committed);
        const attributePaint = half.paint;
        if (attributePaint) {
          const inputs = attributePaint.geometry.paint!;
          const revision = inputs.revision();
          if (attributePaint.revision !== revision) {
            updateSymbolAttributePaint(attributePaint);
            attributePaint.revision = revision;
            this._syncPaint(half);
          }
          updateSymbolPaintFactors(attributePaint, zoom);
        }
      }
      const revisions = paintChanged
        ? [
            ...layers.map(layer => layer.paintRevision),
            ...entry.batches.flatMap(batch => [batch.text?.paint?.revision() ?? 0, batch.icon?.paint?.revision() ?? 0]),
          ]
        : previous!.revisions;
      this._paintInputs.set(entry, { zoom, zoomDependent, revisions });
    }
    if (translationChanged)
      this._invalidatePlacementInputs();
  }

  private readonly _translationInputs = new WeakMap<SymbolHalf, { translation: SymbolHalf['translation']; zoom: number; bearing: number | undefined }>();

  /** Resolve once per paint owner, leaving vertices and shared samplers resident. */
  private _updateTranslations(view: PlacementView): void {
    for (const entry of this._drawableLineEntries()) {
      for (const half of entry.halves) {
        if (half.translation === NO_SYMBOL_TRANSLATION) {
          if (half.translationOffset.x || half.translationOffset.y) {
            half.translationOffset.x = half.translationOffset.y = 0;
            this._translationInputs.delete(half);
          }
          continue;
        }
        const bearing = half.translation.anchor === 'viewport'
          ? view.bearing
          : undefined;
        const previous = this._translationInputs.get(half);
        if (previous?.translation === half.translation && previous.zoom === view.cameraZoom && previous.bearing === bearing)
          continue;
        resolveSymbolTranslation(half.translation, view.cameraZoom, bearing, half.translationOffset);
        this._translationInputs.set(half, { translation: half.translation, zoom: view.cameraZoom, bearing });
      }
    }
  }

  /**
   * Update live line projection independently from collision placement. A
   * completed visibility generation remains drawable while a frozen-view
   * collision job advances under a cooperative clock budget. Camera movement
   * marks that job stale without throwing away its progress; a subsequent
   * layout catches up after MapLibre's placement-recency interval. Tile/style
   * content changes prepare the next ordered input without discarding
   * progress. Held coverage participates in the separate visible-owner scope.
   */
  update(
    view: PlacementView,
    viewChanged: boolean,
    context?: unknown,
    placementWork: SymbolPlacementWork = operation => operation(new MinimumProgressBudget(SymbolTileRenderer.PLACEMENT_BUDGET_MS)),
  ): void {
    const terrain = this._terrain;
    const projections = new SymbolProjectionContext();
    this._shared.adopt(context as { [key: string]: unknown } | undefined);
    this._updatePaint(view.cameraZoom);
    this._updateTranslations(view);
    if (terrain)
      this._updateHeights(terrain);
    const terrainOcclusion = terrain?.enabled ? 1 : 0;
    for (const material of this._materialRefs.keys()) {
      material.uniforms.u_symbol_terrain_occlusion = terrainOcclusion;
      material.uniforms.u_camera_zoom = this.cameraZoom;
      material.uniforms.u_symbol_camera_distance = view.cameraToCenterDistance ?? 0;
      material.uniforms.u_symbol_orthographic = view.orthographic ? 1 : 0;
      material.uniforms.u_symbol_mercator_projection = view.mercatorProjection ? 1 : 0;
    }
    this._drainPendingAttributes();
    // RenderLayerIndex shares an immutable ordered list across all tiles
    // for one source. Retained generations can still hold an older list.
    const layerLists = new Set<readonly SymbolStyleLayer[]>();
    let placementInputsChanged = false;
    const checkLayers = ({ input: { layers } }: SymbolTileEntry) => {
      if (layerLists.has(layers))
        return;
      layerLists.add(layers);
      for (const layer of layers) {
        const previous = this._placementLayerInputs.get(layer);
        const visible = !layer.isHidden(view.cameraZoom);
        const textOptional = layer.layout?.get('text-optional') === true;
        const iconOptional = layer.layout?.get('icon-optional') === true;
        const filter = layer._featureFilter.needCamera ? layer._featureFilter : undefined;
        if (!previous || previous.visible !== visible || previous.textOptional !== textOptional
          || previous.iconOptional !== iconOptional || previous.filter !== filter) {
          this._placementLayerInputs.set(layer, {
            visible,
            textOptional,
            iconOptional,
            filter,
          });
          placementInputsChanged = true;
        }
      }
    };
    this._tiles.forEach(checkLayers);
    this._visibleEntries.forEach(checkLayers);
    if (placementInputsChanged) {
      this._invalidatePlacementInputs();
    }
    if (this._fullReplaceNeeded || !samePlacementView(this._lineView, view)) {
      this._updateLineLabels(view, this._drawableLineEntries(), projections);
      this._lineView = copyPlacementView(view);
    }
    if (this._fullReplaceNeeded) {
      this._targetPlacement.prepare(this._placementPlanFor('target', view.cameraZoom, this._excludedPlacementTiles));
      this._fullReplaceNeeded = false;
      this._visibleInputsDirty = true;
    }
    if (this._visibleInputsDirty) {
      this._visiblePlacement.prepare(this._placementPlanFor('visible', view.cameraZoom, this._hiddenPlacementTiles));
      this._visibleInputsDirty = false;
    }
    if (this._prospectiveVisibleTiles) {
      this._handoffPlacement.prepare(this._placementPlanFor('prospective', view.cameraZoom, this._prospectiveVisibleTiles));
    }
    const separateVisibleScope = !this._visiblePlacement.matches(this._targetPlacement.batches);
    const separateHandoffScope = this._hasSeparateHandoffScope;
    const advancePlacement = (frameBudget: Budget): void => {
      const minimumProgress = frameBudget.takeMinimumProgress?.() ?? false;
      let target: ReturnType<SymbolPlacementScope<OrderedSymbolBatch>['advance']>;
      const scopes: Array<(minimum: boolean) => void> = [];
      if (separateVisibleScope) {
        scopes.push((minimum) => {
          const visible = this._visiblePlacement.advance(view, frameBudget, projections, viewChanged, minimum);
          if (visible && this._visiblePlacement.isCurrent(visible)
            && visible.batches.every(batch => this._visibleEntries.get(batch.tileId) === batch.entry && !this._hiddenPlacementTiles.has(batch.tileId))) {
            this._commitPlacement(visible.pass, visible.batches, () => true, projections, view);
          }
        });
      }
      if (separateHandoffScope) {
        scopes.push((minimum) => {
          // Prospective results stay unpublished until the scene owner switch.
          this._handoffPlacement.advance(view, frameBudget, projections, viewChanged, minimum);
        });
      }
      scopes.push((minimum) => {
        target = this._targetPlacement.advance(view, frameBudget, projections, viewChanged, minimum);
      });
      // One exhausted-budget pair per participant turn, rotating visible,
      // prospective and target scopes so an expensive scope cannot starve others.
      const first = this._placementScopeTurn % scopes.length;
      if (minimumProgress || !frameBudget.exhausted)
        this._placementScopeTurn++;
      for (let index = 0; index < scopes.length; index++) {
        scopes[(first + index) % scopes.length](minimumProgress && index === 0);
      }
      if (!target)
        return;
      const currentBatches = new Map<SymbolTileEntry, Map<number, OrderedSymbolBatch>>();
      for (const batch of this._targetPlacement.batches) {
        let indexes = currentBatches.get(batch.entry);
        if (!indexes) {
          indexes = new Map();
          currentBatches.set(batch.entry, indexes);
        }
        indexes.set(batch.index, batch);
      }
      if (target.batches.every((batch) => {
        const current = currentBatches.get(batch.entry)?.get(batch.index);
        return this._tiles.get(batch.tileId) === batch.entry && !!current && sameSymbolBatch(batch, current);
      })) {
        const complete = target;
        this._commitPlacement(complete.pass, complete.batches, index =>
          !separateVisibleScope || this._hiddenPlacementTiles.has(complete.batches[index].tileId)
          || this._visibleEntries.get(complete.batches[index].tileId) !== complete.batches[index].entry, projections, view);
        for (const batch of target.batches) {
          batch.entry.placed = true;
        }
        if (!separateVisibleScope && this._targetPlacement.isCurrent(target)) {
          this._visiblePlacement.activate(target, view);
        }
        if (this._targetPlacement.isCurrent(target)) {
          for (const [tileId, entry] of this._tiles) {
            if (!this._excludedPlacementTiles.has(tileId) && !currentBatches.has(entry)) {
              entry.placed = true;
            }
          }
        }
      }
    };
    this._filterVisibleSelection(view, projections);
    placementWork(advancePlacement);
    this._filterVisibleSelection(view, projections);
  }

  /** Completion includes recency waits and writes awaiting their Native VBO. */
  get hasPendingWork(): boolean {
    return this._pendingDynamicHalves.size > 0 || this._pendingOpacityHalves.size > 0 || this._pendingPaintHalves.size > 0
      || this._pendingHeightHalves.size > 0 || this._heightQueue.length > 0 || !!this._heightCursor || this._heightRoundDue !== undefined
      || this._targetPlacement.pending || this._visiblePlacement.pending
      || (this._hasSeparateHandoffScope && this._handoffPlacement.pending)
      || this.hasRunnableWork;
  }

  private get _hasSeparateHandoffScope(): boolean {
    return this._prospectiveVisibleTiles !== undefined
      && !this._targetPlacement.matches(this._handoffPlacement.batches)
      && !this._visiblePlacement.matches(this._handoffPlacement.batches);
  }

  /** Observe stopped zoom between demand renders without projecting symbols. */
  observeIdlePlacement(): boolean {
    let changed = this._targetPlacement.observeIdle();
    changed = this._visiblePlacement.observeIdle() || changed;
    if (this._hasSeparateHandoffScope)
      changed = this._handoffPlacement.observeIdle() || changed;
    return changed;
  }

  /** Recency-only work needs one deadline wake instead of continuous draws. */
  get nextPlacementTime(): number | undefined {
    const time = Math.min(
      this._targetPlacement.nextPlacementTime ?? Number.POSITIVE_INFINITY,
      this._visiblePlacement.nextPlacementTime ?? Number.POSITIVE_INFINITY,
      (this._hasSeparateHandoffScope ? this._handoffPlacement.nextPlacementTime : undefined) ?? Number.POSITIVE_INFINITY,
      this._heightRoundDue ?? Number.POSITIVE_INFINITY,
    );
    return Number.isFinite(time)
      ? time
      : undefined;
  }

  /** Recency and Native-only waits do not continue request-render frames. */
  get hasRunnableWork(): boolean {
    if (this._targetPlacement.runnable || this._visiblePlacement.runnable
      || (this._hasSeparateHandoffScope && this._handoffPlacement.runnable) || this._visibleInputsDirty
      || (this._fullReplaceNeeded && this._tiles.size > 0)
      || this._pendingImageEntries.size > 0 || this._heightQueue.length > 0 || !!this._heightCursor
      || (this._heightRoundDue !== undefined && performance.now() >= this._heightRoundDue)) {
      return true;
    }
    for (const half of this._pendingHeightHalves) {
      if (half.opacity?.target?.primitive.canUpload)
        return true;
    }
    for (const half of this._pendingOpacityHalves) {
      const primitive = half.opacity?.target?.primitive;
      if (primitive?.canUpload)
        return true;
    }
    for (const half of this._pendingDynamicHalves) {
      const primitive = half.dynamic?.target?.primitive;
      if (primitive?.canUpload)
        return true;
    }
    for (const half of this._pendingPaintHalves) {
      if (half.paint?.target?.primitive.canUpload)
        return true;
    }
    return false;
  }

  removeTile(tileId: SceneTileId): PrimitiveCollection[] {
    this._excludedPlacementTiles.delete(tileId);
    this._hiddenPlacementTiles.delete(tileId);
    this._visibleEntries.delete(tileId);
    const entry = this._tiles.get(tileId);
    if (entry) {
      for (const half of entry.halves) {
        this._pendingDynamicHalves.delete(half);
        this._pendingOpacityHalves.delete(half);
        this._pendingHeightHalves.delete(half);
        this._pendingPaintHalves.delete(half);
      }
    }
    // A fading tile dropped by direct removal never reaches the pool: it
    // releases like a live entry and its collections go out for destruction.
    const fading = this._takeFading(tileId);
    const retired = this._retired.take(tileId);
    // A retired tile dropped by direct removal releases like an eviction.
    const evicted = retired
      ? this._evictRetired(retired)
      : [];
    const gone = [...evicted];
    if (fading) {
      this._releaseEntry(fading.entry);
      gone.push(...liveCollectionsOf(fading.entry));
    }
    if (!entry) {
      return gone;
    }
    this._releaseEntry(entry);
    this._tiles.delete(tileId);
    this._invalidatePlacementInputs();
    return [
      ...entry.collections.filter((collection): collection is PrimitiveCollection => !!collection),
      ...gone,
    ];
  }

  /**
   * Tile fade-out duration, mirroring MapLibre's symbol hold
   * (`map._fadeDuration`, surfaced as `Style.fadeDuration`): a tile leaving
   * the view keeps its symbols ramping out instead of vanishing.
   */
  static readonly SYMBOL_FADE_MS = 300;

  /**
   * Tiles fading out: retired from placement but still attached, ticking
   * their per-instance fade attribute to zero before landing in the pool.
   */
  private _fading = new Map<SceneTileId, FadingSymbolEntry>();

  private _takeFading(tileId: SceneTileId): FadingSymbolEntry | undefined {
    const fading = this._fading.get(tileId);
    if (fading) {
      this._fading.delete(tileId);
    }
    return fading;
  }

  /**
   * Resolve the fade write targets of an entry, or undefined when the entry
   * never rendered (no batch table yet, so nothing visible to fade and
   * `getGeometryInstanceAttributes` would throw).
   */
  private _fadeTargets(entry: SymbolTileEntry): Array<{ set: (value: number) => void }> | undefined {
    const targets: Array<{ set: (value: number) => void }> = [];
    for (const primitive of entry.primitives) {
      const primitiveTargets = primitive.fadeTargets();
      if (!primitiveTargets)
        return undefined;
      targets.push(...primitiveTargets);
    }
    return targets;
  }

  /**
   * Insert an entry into the retired pool, evicting the oldest past the cap.
   */
  private _poolEntry(tileId: SceneTileId, entry: SymbolTileEntry): PrimitiveCollection[] {
    this._pendingImageEntries.delete(entry);
    return this._retired.retire(tileId, entry).flatMap(gone => this._evictRetired(gone.value));
  }

  /**
   * Rescale the retired pool to the data caches' capacity (see
   * TileResidency.syncRetiredCapacity); shrinking past the new capacity evicts
   * oldest-first for destruction.
   */
  setRetiredCapacity(capacity: number): PrimitiveCollection[] {
    return this._retired.setCapacity(capacity).flatMap(gone => this._evictRetired(gone.value));
  }

  /**
   * Maximum retired (out-of-view, GPU-resident) tiles, mirroring
   * VectorTileRenderer.MAX_RETIRED_TILES. Retired entries keep their collections
   * (hidden, out of the scene: zero per-frame tax), batches (for placement),
   * materials and atlas holds, so a pan-back restores without rebuilding.
   * The default capacity; the tileset rescales it from the renderable
   * footprint (see setRetiredCapacity).
   */
  static readonly MAX_RETIRED_TILES = 64;

  private _retired = new RetiredPool<SymbolTileEntry>(SymbolTileRenderer.MAX_RETIRED_TILES);

  /**
   * Cache a live tile out of the scene for a cheap pan-back restore.
   * A rendered tile fades out in place instead (MapLibre's symbol hold):
   * its collections stay attached while the fade ticks, then land in the
   * pool; an entry that never rendered retires instantly. Returns the
   * retired collections (hidden, kept alive), the still-fading ones (left
   * attached, shown) and LRU-evicted ones (for destruction); the retired
   * and fading entries keep their refs.
   */
  retireTile(tileId: SceneTileId, fadeMs: number = SymbolTileRenderer.SYMBOL_FADE_MS): SymbolTileRetire {
    this._excludedPlacementTiles.delete(tileId);
    this._hiddenPlacementTiles.delete(tileId);
    this._visibleEntries.delete(tileId);
    const entry = this._tiles.get(tileId);
    if (!entry) {
      // No live entry: a leftover retired entry is gone for good - release
      // it like an eviction instead of leaking its refs.
      const retired = this._retired.take(tileId);
      return {
        retired: [],
        fading: [],
        evicted: retired
          ? this._evictRetired(retired)
          : [],
      };
    }
    for (const half of entry.halves) {
      this._pendingDynamicHalves.delete(half);
      this._pendingOpacityHalves.delete(half);
      this._pendingHeightHalves.delete(half);
      this._pendingPaintHalves.delete(half);
    }
    this._tiles.delete(tileId);
    this._invalidatePlacementInputs();
    const targets = fadeMs > 0
      ? this._fadeTargets(entry)
      : undefined;
    if (targets && targets.length > 0) {
      this._fading.set(tileId, {
        entry,
        startedMs: performance.now(),
        durationMs: fadeMs,
        targets,
      });
      return {
        retired: [],
        fading: liveCollectionsOf(entry),
        evicted: [],
      };
    }
    // A replaced same-key entry is gone for good: release it like an
    // eviction instead of leaking its refs (a tile rebuilt while retired
    // re-retires under the same key).
    const evicted = this._retired.retire(tileId, entry).flatMap(gone => this._evictRetired(gone.value));
    this._pendingImageEntries.delete(entry);
    return {
      retired: liveCollectionsOf(entry),
      fading: [],
      evicted,
    };
  }

  /**
   * Tick fading tiles: ramp their fade attributes toward zero, pool the
   * finished ones. Runs every frame from the tileset next to placement; usually
   * empty (one map lookup). Returns the completed collections for tileset
   * detach (hide + remove, pooled inside) alongside pool-overflow evictions
   * (for destruction), plus whether any fade is still in flight (the tileset
   * keeps frames coming while true, like the raster crossfade).
   */
  tickFades(nowMs: number): { detach: PrimitiveCollection[]; destroy: PrimitiveCollection[]; active: boolean } {
    const detach: PrimitiveCollection[] = [];
    const destroy: PrimitiveCollection[] = [];
    for (const [tileId, fading] of [...this._fading]) {
      const elapsed = nowMs - fading.startedMs;
      if (elapsed >= fading.durationMs) {
        for (const target of fading.targets) {
          target.set(0);
        }
        this._fading.delete(tileId);
        destroy.push(...this._poolEntry(tileId, fading.entry));
        detach.push(...liveCollectionsOf(fading.entry));
      }
      else {
        const value = 1 - elapsed / fading.durationMs;
        for (const target of fading.targets) {
          target.set(value);
        }
      }
    }
    return { detach, destroy, active: this._fading.size > 0 };
  }

  /**
   * Cancel a fade: the tile is visible again, so its entry goes live with
   * full opacity (placement re-walks it like a pool restore). The
   * collections never left the scene, so the tileset re-attaches nothing.
   * Buckets identity gates staleness exactly like the pool restore: a stale
   * fading entry must not go live, its collections go out for destruction
   * and undefined-equivalent (live: false) tells the tileset to rebuild.
   */
  cancelFade(tileId: SceneTileId, buckets?: Record<string, Bucket>): SymbolFadeCancel | undefined {
    const fading = this._takeFading(tileId);
    if (!fading) {
      return undefined;
    }
    const { entry } = fading;
    if (buckets && entry.input.buckets !== buckets) {
      this._releaseEntry(entry);
      return {
        collections: liveCollectionsOf(entry),
        live: false,
      };
    }
    for (const target of fading.targets) {
      target.set(1);
    }
    entry.placed = false;
    this._tiles.set(tileId, entry);
    this._visibleEntries.set(tileId, entry);
    if (entry.input.iconAtlas) {
      this._pendingImageEntries.add(entry);
    }
    this._invalidatePlacementInputs();
    return {
      collections: liveCollectionsOf(entry),
      live: true,
    };
  }

  /** Inspect retired data without moving it into the live renderer. */
  canRestoreTile(tileId: SceneTileId, buckets: Record<string, Bucket>): boolean {
    return this._retired.get(tileId)?.input.buckets === buckets;
  }

  /** Reattach a retired tile and make placement include it again. */
  restoreTile(tileId: SceneTileId, buckets?: Record<string, Bucket>): PrimitiveCollection[] | undefined {
    const entry = this._retired.take(tileId);
    if (!entry) {
      return undefined;
    }
    if (buckets && entry.input.buckets !== buckets) {
      this._releaseEntry(entry);
      for (const collection of entry.collections) {
        if (!collection.isDestroyed()) {
          collection.destroy();
        }
      }
      return undefined;
    }
    for (const target of this._fadeTargets(entry) ?? []) {
      target.set(1);
    }
    entry.placed = false;
    this._tiles.set(tileId, entry);
    this._visibleEntries.set(tileId, entry);
    if (entry.input.iconAtlas) {
      this._pendingImageEntries.add(entry);
    }
    this._invalidatePlacementInputs();
    return entry.collections;
  }

  /**
   * Release a retired entry and return its collections for destruction.
   */
  private _evictRetired(entry: SymbolTileEntry): PrimitiveCollection[] {
    this._releaseEntry(entry);
    return entry.collections;
  }

  /** Drop retired entries (style change invalidates pooled paints). */
  clearRetired(): PrimitiveCollection[] {
    const evicted: PrimitiveCollection[] = [];
    for (const entry of this._retired.values()) {
      this._releaseEntry(entry);
      evicted.push(...entry.collections);
    }
    this._retired.clear();
    // Fading entries hold refs like retired ones; a style change must not
    // let them complete into the (just cleared) pool as stale entries.
    for (const fading of this._fading.values()) {
      this._releaseEntry(fading.entry);
      evicted.push(...fading.entry.collections);
    }
    this._fading.clear();
    return evicted;
  }

  removeAll(): PrimitiveCollection[] {
    const all = [
      ...this._tiles.values(),
    ].flatMap(entry => entry.collections.filter((collection): collection is PrimitiveCollection => !!collection));
    this._tiles.clear();
    this._visibleEntries.clear();
    this._excludedPlacementTiles.clear();
    this._lineView = undefined;
    this._liveSelectionView = undefined;
    this._liveSelections = new WeakMap();
    this._liveCollision.clear();
    this._hiddenPlacementTiles.clear();
    this._targetPlacement.clear();
    this._visiblePlacement.clear();
    this._handoffPlacement.clear();
    this._visibleInputsDirty = false;
    this._prospectiveVisibleTiles = undefined;
    this._placementLayerInputs = new WeakMap();
    this._placementPlans.clear();
    this._placementEntryIndexes = new WeakMap();
    this._held.clear();
    for (const fading of this._fading.values()) {
      all.push(...fading.entry.collections);
    }
    this._fading.clear();
    for (const entry of this._retired.values()) {
      this._releaseEntry(entry);
      all.push(...entry.collections);
    }
    this._retired.clear();
    this._pendingDynamicHalves.clear();
    this._pendingPaintHalves.clear();
    this._pendingOpacityHalves.clear();
    this._pendingHeightHalves.clear();
    this._heightQueue.length = 0;
    this._heightCursor = undefined;
    this._pendingImageEntries.clear();
    this._invalidatePlacementInputs();
    this._destroyAllMaterials();
    return all;
  }
}

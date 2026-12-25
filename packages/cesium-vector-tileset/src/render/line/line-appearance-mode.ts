import type { Appearance } from 'cesium';
import type { TerrainScene } from '../scene/terrain-height';
import { SceneMode } from 'cesium';
import { hasTerrain } from '../scene/terrain-height';

type Variant = 'terrain' | 'ellipsoid' | 'planar';

const appearances = new WeakMap<Appearance, Map<Variant, Appearance>>();

/**
 * Specialized shader text by mode, terrain and source text. Every line owner
 * has its own appearance (fill outlines carry per-primitive translate
 * uniforms), but their shader text comes from a few shared sources; keying by
 * text runs `replaceAll` once per distinct shader and keeps one copy of each
 * result instead of one per primitive.
 */
const specializedShaders: Record<Variant, Map<string, string>> = {
  terrain: new Map(),
  ellipsoid: new Map(),
  planar: new Map(),
};

function specializeShader(source: string, variant: Variant): string {
  const shaders = specializedShaders[variant];
  let shader = shaders.get(source);
  if (shader === undefined) {
    shader = source.replaceAll('czm_morphTime', variant === 'planar'
      ? '0.0'
      : '1.0');
    if (variant !== 'terrain')
      shader = `#define CVT_NO_TERRAIN\n${shader}`;
    shaders.set(source, shader);
  }
  return shader;
}

/** Variants retain the owner's texture uniforms and Material without mutation. */
export function lineAppearanceForMode(source: Appearance, mode: SceneMode, scene?: TerrainScene): Appearance {
  if (mode === SceneMode.MORPHING)
    return source;
  const variant: Variant = mode !== SceneMode.SCENE3D
    ? 'planar'
    : hasTerrain(scene?.globe)
      ? 'terrain'
      : 'ellipsoid';
  let variants = appearances.get(source);
  if (!variants) {
    variants = new Map();
    appearances.set(source, variants);
  }
  let appearance = variants.get(variant);
  if (!appearance) {
    appearance = Object.create(Object.getPrototypeOf(source), {
      ...Object.getOwnPropertyDescriptors(source),
      vertexShaderSource: {
        value: specializeShader(source.vertexShaderSource, variant),
        configurable: true,
      },
      fragmentShaderSource: {
        value: specializeShader(source.fragmentShaderSource, variant),
        configurable: true,
      },
    }) as Appearance;
    variants.set(variant, appearance);
  }
  return appearance;
}

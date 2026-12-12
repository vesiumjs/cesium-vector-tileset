import type { Appearance } from 'cesium';
import { SceneMode } from 'cesium';

type MorphLiteral = '1.0' | '0.0';

const appearances = new WeakMap<Appearance, Map<MorphLiteral, Appearance>>();

/**
 * Specialized shader text by morph literal and source text. Every line owner
 * has its own appearance (fill outlines carry per-primitive translate
 * uniforms), but their shader text comes from a few shared sources; keying by
 * text runs `replaceAll` once per distinct shader and keeps one copy of each
 * result instead of one per primitive.
 */
const specializedShaders: Record<MorphLiteral, Map<string, string>> = {
  '1.0': new Map(),
  '0.0': new Map(),
};

function specializeShader(source: string, literal: MorphLiteral): string {
  const shaders = specializedShaders[literal];
  let shader = shaders.get(source);
  if (shader === undefined) {
    shader = source.replaceAll('czm_morphTime', literal);
    shaders.set(source, shader);
  }
  return shader;
}

/** Variants retain the owner's texture uniforms and Material without mutation. */
export function lineAppearanceForMode(source: Appearance, mode: SceneMode): Appearance {
  if (mode === SceneMode.MORPHING)
    return source;
  const literal: MorphLiteral = mode === SceneMode.SCENE3D
    ? '1.0'
    : '0.0';
  let variants = appearances.get(source);
  if (!variants) {
    variants = new Map();
    appearances.set(source, variants);
  }
  let appearance = variants.get(literal);
  if (!appearance) {
    appearance = Object.create(Object.getPrototypeOf(source), {
      ...Object.getOwnPropertyDescriptors(source),
      vertexShaderSource: {
        value: specializeShader(source.vertexShaderSource, literal),
        configurable: true,
      },
      fragmentShaderSource: {
        value: specializeShader(source.fragmentShaderSource, literal),
        configurable: true,
      },
    }) as Appearance;
    variants.set(literal, appearance);
  }
  return appearance;
}

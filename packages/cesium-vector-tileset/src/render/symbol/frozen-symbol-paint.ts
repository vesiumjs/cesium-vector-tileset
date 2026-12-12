import type { SymbolStyleLayer } from '../../style/style-layer/symbol-style-layer';

export type FrozenSymbolCameraPaint = (zoom: number) => SymbolStyleLayer['paint'];

/** Keep the committed transition weights and globals, but evaluate camera curves at the new zoom. */
export function freezeSymbolCameraPaint(layer: SymbolStyleLayer, part: 'text' | 'icon'): FrozenSymbolCameraPaint | undefined {
  const properties = [
    `${part}-color`,
    `${part}-opacity`,
    `${part}-halo-color`,
    `${part}-halo-width`,
    `${part}-halo-blur`,
    `${part}-translate`,
    `${part}-translate-anchor`,
  ] as const;
  // Source/composite endpoints remain owned by the worker binder. Constant
  // uniforms need no expression snapshot or evaluation during camera motion.
  if (!properties.some(property => layer.paintChainHasExpressionKind(property, ['camera'])))
    return;
  return layer.holdCameraPaint(properties).at;
}

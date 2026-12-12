import type { DemoMode, DemoPresetId, StyleId } from './preset-catalog';
import { demoPresets, modeOptions, stylePresets } from './preset-catalog';

/**
 * Everything a shared link can select. `preset` and `mode` only move the
 * camera; `source` and `style` only choose the map appearance.
 */
export interface DemoSelection {
  preset: DemoPresetId;
  source: StyleId;
  /** Custom style URL; when set it replaces the `source` style. */
  style: string;
  mode: DemoMode;
  resolutionRatio: number;
  highDpi: boolean;
}

/** Reads a shared link; missing or unknown values open the first option. */
export function readDemoSelection(parameters: URLSearchParams): DemoSelection {
  function option<Id extends string>(options: readonly { id: Id }[], name: string): Id {
    return options.find(option => option.id === parameters.get(name))?.id ?? options[0]!.id;
  }
  const style = URL.parse(parameters.get('style') ?? '');
  const resolutionRatio = Number(parameters.get('resolutionRatio') ?? 1);
  return {
    preset: option(demoPresets, 'preset'),
    source: option(stylePresets, 'source'),
    mode: option(modeOptions, 'mode'),
    style: style && /^https?:$/.test(style.protocol)
      ? style.href
      : '',
    resolutionRatio: Number.isFinite(resolutionRatio) && resolutionRatio > 0
      ? resolutionRatio
      : 1,
    highDpi: parameters.get('hd') !== '0',
  };
}

/** The link for a selection; default values are left out. */
export function demoSearchParameters(selection: DemoSelection): URLSearchParams {
  const parameters = new URLSearchParams({ preset: selection.preset, source: selection.source, mode: selection.mode });
  if (selection.style)
    parameters.set('style', selection.style);
  if (selection.resolutionRatio !== 1)
    parameters.set('resolutionRatio', String(selection.resolutionRatio));
  if (!selection.highDpi)
    parameters.set('hd', '0');
  return parameters;
}

export function demoMapConfig(selection: Pick<DemoSelection, 'source' | 'style'>) {
  const source = stylePresets.find(source => source.id === selection.source)!;
  return {
    url: selection.style || source.url,
    // The tileset does not turn source `attribution` into Cesium credits, so
    // the app adds them. A custom style's attribution is unknown here.
    credit: selection.style ? '' : source.credit,
  };
}

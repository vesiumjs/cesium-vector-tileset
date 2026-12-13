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
  /** Load world terrain and clamp the map to it. */
  terrain: boolean;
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
    terrain: parameters.get('terrain') === '1',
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
  if (selection.terrain)
    parameters.set('terrain', '1');
  return parameters;
}

/** The style URL to load: the custom style, or else the chosen preset. */
export function demoStyleUrl(selection: Pick<DemoSelection, 'source' | 'style'>): string {
  return selection.style || stylePresets.find(source => source.id === selection.source)!.url;
}

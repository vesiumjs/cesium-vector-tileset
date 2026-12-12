import type { DemoMode, DemoPresetId, StyleId } from './preset-catalog';
import { demoPresets, modeOptions, stylePresets } from './preset-catalog';

/**
 * Everything the URL can select. `preset` and `mode` only move the camera;
 * `source` and `style` only choose the map appearance.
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

const demoDefaults: DemoSelection = {
  preset: demoPresets[0].id,
  source: stylePresets[0].id,
  style: '',
  mode: modeOptions[0].id,
  resolutionRatio: 1,
  highDpi: true,
};

/**
 * Reads a shared link. Unknown values fall back to the defaults and are
 * reported, so a mistyped link visibly opens the default view instead of
 * silently looking like it worked.
 */
export function readDemoSelection(parameters: URLSearchParams): { selection: DemoSelection; issues: string[] } {
  const issues: string[] = [];
  function pick<T extends { id: string }>(name: string, options: readonly T[], fallback: T['id']): T['id'] {
    const value = parameters.get(name);
    if (value === null)
      return fallback;
    const option = options.find(option => option.id === value);
    if (!option)
      issues.push(`${name}=${value} 无效，已改用 ${fallback}`);
    return option?.id ?? fallback;
  }

  const preset = pick('preset', demoPresets, demoDefaults.preset);
  const source = pick('source', stylePresets, demoDefaults.source);
  const mode = pick('mode', modeOptions, demoDefaults.mode);

  let style = demoDefaults.style;
  const styleValue = parameters.get('style');
  if (styleValue !== null) {
    const url = URL.parse(styleValue);
    if (url && /^https?:$/.test(url.protocol))
      style = url.href;
    else
      issues.push(`style=${styleValue} 不是 http(s) 地址，已忽略`);
  }

  let resolutionRatio = demoDefaults.resolutionRatio;
  const ratioValue = parameters.get('resolutionRatio');
  if (ratioValue !== null) {
    const ratio = Number(ratioValue);
    if (Number.isFinite(ratio) && ratio > 0)
      resolutionRatio = ratio;
    else
      issues.push(`resolutionRatio=${ratioValue} 不是正数，已改用 ${resolutionRatio}`);
  }

  return {
    selection: {
      preset,
      source,
      mode,
      style,
      resolutionRatio,
      highDpi: parameters.get('hd') !== '0',
    },
    issues,
  };
}

export function demoSearchParameters(selection: DemoSelection): URLSearchParams {
  const parameters = new URLSearchParams({ preset: selection.preset, source: selection.source, mode: selection.mode });
  if (selection.style)
    parameters.set('style', selection.style);
  if (selection.resolutionRatio !== demoDefaults.resolutionRatio)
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
    credit: selection.style
      ? ''
      : source.credit,
  };
}

import type { CesiumWidget } from 'cesium';
import type { DemoSelection } from './demo-selection';
import type { DemoMode } from './preset-catalog';
import { Cartesian3, Math as CesiumMath, SceneMode, WebMercatorProjection } from 'cesium';
import { demoPresets } from './preset-catalog';

export const widgetOptions = {
  // The style draws the whole map, including its background, so the globe
  // needs no imagery layer.
  baseLayer: false,
  // 2D and Columbus View then use the same Web Mercator plane as the tiles.
  mapProjection: new WebMercatorProjection(),
  // Render only when the camera moves or the tileset requests a frame; the
  // tileset requests frames itself while tiles load and labels fade.
  requestRenderMode: true,
  maximumRenderTimeChange: Infinity,
} satisfies NonNullable<ConstructorParameters<typeof CesiumWidget>[1]>;

const sceneModes = {
  '3d': { value: SceneMode.SCENE3D, morph: 'morphTo3D' },
  '2d': { value: SceneMode.SCENE2D, morph: 'morphTo2D' },
  'cv': { value: SceneMode.COLUMBUS_VIEW, morph: 'morphToColumbusView' },
} as const satisfies Record<DemoMode, { value: SceneMode; morph: string }>;

export function demoCameraConfig(selection: Pick<DemoSelection, 'preset' | 'mode'>) {
  const preset = demoPresets.find(preset => preset.id === selection.preset)!;
  return {
    mode: sceneModes[selection.mode],
    destination: Cartesian3.fromDegrees(preset.longitude, preset.latitude, preset.height),
    orientation: {
      heading: CesiumMath.toRadians(preset.heading),
      pitch: CesiumMath.toRadians(preset.pitch),
      roll: CesiumMath.toRadians(preset.roll),
    },
  };
}

<script setup lang="ts">
import type { Cartesian2 } from 'cesium';
import type { TilesetPickObject } from 'cesium-vector-tileset';
import { ArcGISTiledElevationTerrainProvider, CesiumWidget, EllipsoidTerrainProvider, HeightReference, ScreenSpaceEventType } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import CameraReadout from './demo/camera-readout.vue';
import ConfigPanel from './demo/config-panel.vue';
import { demoSearchParameters, demoStyleUrl, readDemoSelection } from './demo/demo-selection';
import { language, t } from './demo/language';
import PerformanceReadout from './demo/performance-readout.vue';
import { demoCameraConfig, widgetOptions } from './demo/scene-config';

const container = useTemplateRef<HTMLDivElement>('container');
const selection = ref(readDemoSelection(new URLSearchParams(location.search)));
const widget = shallowRef<CesiumWidget>();
const tileset = shallowRef<CesiumVectorTileset>();
const picked = shallowRef<TilesetPickObject>();
const error = shallowRef<() => string>();
const terrainError = shallowRef<() => string>();
const loading = ref(false);
const styleUrl = computed(() => demoStyleUrl(selection.value));
const cameraConfig = computed(() => demoCameraConfig(selection.value));
const terrain = computed(() => selection.value.mode === '3d' && selection.value.terrain);
// ArcGIS World Elevation 3D needs no access token.
const terrainUrl = 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer';
let loadController: AbortController | undefined;
let removeError: (() => void) | undefined;
let removeFrame: (() => void) | undefined;

function message(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : String(cause);
}

/** Cancels a pending load and removes the shown tileset. */
function releaseTileset(): void {
  loadController?.abort();
  loadController = undefined;
  removeError?.();
  removeError = undefined;
  // scene.primitives destroys removed primitives (destroyPrimitives: true).
  if (tileset.value)
    widget.value!.scene.primitives.remove(tileset.value);
  tileset.value = undefined;
  picked.value = undefined;
  loading.value = false;
  error.value = undefined;
}

async function loadTileset(): Promise<void> {
  if (!widget.value)
    return;
  // Aborting fromUrl also releases the unfinished tileset.
  loadController?.abort();
  const controller = loadController = new AbortController();
  const url = styleUrl.value;
  loading.value = true;
  error.value = undefined;
  let candidate: CesiumVectorTileset | undefined;
  try {
    // Source `attribution` in the style shows as Cesium credits.
    candidate = await CesiumVectorTileset.fromUrl(url, {
      signal: controller.signal,
      // Enable picking for all supported layer types.
      allowPicking: true,
      // Symbols already follow the terrain at their anchors.
      heightReference: terrain.value
        ? HeightReference.CLAMP_TO_GROUND
        : HeightReference.NONE,
    });
    controller.signal.throwIfAborted();
    loadController = undefined;
    // Keep the previous map on screen until the replacement is ready.
    releaseTileset();
    tileset.value = widget.value.scene.primitives.add(candidate);
    // Tile, sprite and glyph failures after the style loaded arrive here.
    removeError = candidate.errorEvent.addEventListener((cause) => {
      error.value = () => t('资源加载失败。', 'Resource failed to load. ') + cause.message;
    });
    loading.value = !candidate.tilesLoaded;
  }
  catch (cause) {
    if (!controller.signal.aborted) {
      error.value = tileset.value
        ? () => t('样式加载失败，已保留原地图。', 'Style failed to load. Keeping the previous map. ') + message(cause)
        : () => t('样式加载失败。', 'Style failed to load. ') + message(cause);
      loading.value = false;
    }
  }
  finally {
    if (loadController === controller)
      loadController = undefined;
    if (candidate && candidate !== tileset.value && !candidate.isDestroyed())
      candidate.destroy();
  }
}

// Changing a preset moves the camera without reloading the style.
watch([widget, styleUrl, terrain], () => void loadTileset());
watch([widget, terrain], async ([current, enabled], _previous, onCleanup) => {
  if (!current)
    return;
  terrainError.value = undefined;
  let stale = false;
  onCleanup(() => stale = true);
  current.scene.globe.depthTestAgainstTerrain = false;
  current.scene.terrainProvider = new EllipsoidTerrainProvider();
  if (!enabled)
    return;
  try {
    const provider = await ArcGISTiledElevationTerrainProvider.fromUrl(terrainUrl);
    if (!stale) {
      current.scene.terrainProvider = provider;
      current.scene.globe.depthTestAgainstTerrain = true;
    }
  }
  catch (cause) {
    if (!stale)
      terrainError.value = () => t('地形加载失败。', 'Terrain failed to load. ') + message(cause);
  }
});
watch([widget, cameraConfig], ([current, config], previous) => {
  if (!current)
    return;
  const scene = current.scene;
  const duration = previous[0] && scene.mode === config.mode.value
    ? 0.8
    : 0;
  scene.camera.cancelFlight();
  if (scene.mode !== config.mode.value)
    scene[config.mode.morph](0);
  scene.camera.flyTo({ destination: config.destination, orientation: config.orientation, duration });
});
watch([
  widget,
  () => selection.value.resolutionRatio,
  () => selection.value.highDpi,
], ([current, ratio, highDpi]) => {
  if (!current)
    return;
  // false renders at the device pixel ratio; true lets Cesium cap it.
  current.useBrowserRecommendedResolution = !highDpi;
  current.resolutionScale = ratio;
  current.resize();
  current.scene.requestRender();
});
watch([
  () => demoSearchParameters(selection.value).toString(),
  language,
], ([search, lang]) => {
  document.documentElement.lang = t('zh-CN', 'en');
  document.title = `${t('矢量地图演示', 'Vector map demo')} · cesium-vector-tileset`;
  const url = new URL(location.href);
  url.search = search;
  if (lang === 'en')
    url.searchParams.set('lang', lang);
  history.replaceState(null, '', url);
}, { immediate: true });

onMounted(() => {
  try {
    const current = new CesiumWidget(container.value!, {
      ...widgetOptions,
      sceneMode: cameraConfig.value.mode.value,
      useBrowserRecommendedResolution: !selection.value.highDpi,
    });
    current.scene.debugShowFramesPerSecond = true;
    // Picked features carry their style layer, source and properties in `id`.
    // Other primitives in a scene can return other ids, so check the shape.
    current.screenSpaceEventHandler.setInputAction(({ position }: { position: Cartesian2 }) => {
      const id: unknown = current.scene.pick(position)?.id;
      picked.value = typeof id === 'object' && id !== null && 'layerId' in id
        ? id as TilesetPickObject
        : undefined;
    }, ScreenSpaceEventType.LEFT_CLICK);
    widget.value = current;
    removeFrame = current.scene.postRender.addEventListener(() => {
      if (!loadController && tileset.value)
        loading.value = !tileset.value.tilesLoaded;
    });
  }
  catch (cause) {
    error.value = () => t('无法创建 Cesium 场景。', 'Could not create the Cesium scene. ') + message(cause);
  }
});
onBeforeUnmount(() => {
  releaseTileset();
  removeFrame?.();
});
// Also destroys the widget's screenSpaceEventHandler and its input actions.
onUnmounted(() => widget.value?.destroy());
</script>

<template>
  <div ref="container" class="map" />
  <ConfigPanel v-model="selection" v-model:feature="picked" :loading="loading" :error="error?.() || terrainError?.() || ''">
    <template v-if="widget" #stats>
      <CameraReadout :scene="widget.scene" />
      <PerformanceReadout :scene="widget.scene" :tileset="tileset" />
    </template>
  </ConfigPanel>
</template>

<style>
:root {
  color-scheme: dark;
  --demo-border: #e0e7e8;
  --demo-muted: #546771;
  --demo-accent: #08665f;
  font:
    14px/1.5 system-ui,
    sans-serif;
}
html,
body,
#app {
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: hidden;
}
body {
  background: #101b23;
}
button,
select,
input {
  font: inherit;
}
@media (max-width: 720px) {
  /* Keep the frame counter clear of the settings and credits. */
  #app .cesium-performanceDisplay-defaultContainer {
    top: auto;
    bottom: 44px;
  }
}
* {
  box-sizing: border-box;
}

.readout {
  padding: 10px 0;
  border-top: 1px solid var(--demo-border);
}
.readout:first-child {
  padding-top: 0;
  border-top: 0;
}
.readout h2 {
  margin: 0 0 6px;
  color: var(--demo-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.readout dl,
.readout p {
  margin: 0;
  font-size: 12px;
}
.readout dt,
.readout .muted {
  color: var(--demo-muted);
}
.readout dd {
  margin: 0;
}
.readout .grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
</style>

<style scoped>
.map {
  position: fixed;
  inset: 0;
}
</style>

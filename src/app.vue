<script setup lang="ts">
import type { Cartesian2 } from 'cesium';
import type { TilesetPickObject } from 'cesium-vector-tileset';
import { ArcGISTiledElevationTerrainProvider, CesiumWidget, EllipsoidTerrainProvider, HeightReference, ScreenSpaceEventType } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import CameraReadout from './demo/camera-readout.vue';
import ConfigPanel from './demo/config-panel.vue';
import { demoSearchParameters, demoStyleUrl, readDemoSelection } from './demo/demo-selection';
import PerformanceReadout from './demo/performance-readout.vue';
import PickReadout from './demo/pick-readout.vue';
import { demoCameraConfig, widgetOptions } from './demo/scene-config';

const container = useTemplateRef<HTMLDivElement>('container');
const selection = ref(readDemoSelection(new URLSearchParams(location.search)));
const widget = shallowRef<CesiumWidget>();
const tileset = shallowRef<CesiumVectorTileset>();
const picked = shallowRef<TilesetPickObject>();
const error = ref('');
const loading = ref(false);
const styleUrl = computed(() => demoStyleUrl(selection.value));
const cameraConfig = computed(() => demoCameraConfig(selection.value));
const terrain = computed(() => selection.value.terrain);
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
  error.value = '';
}

async function loadTileset(): Promise<void> {
  if (!widget.value)
    return;
  // A newer selection supersedes this load; aborting makes fromUrl destroy
  // its unfinished tileset and reject.
  loadController?.abort();
  const controller = loadController = new AbortController();
  const url = styleUrl.value;
  loading.value = true;
  error.value = '';
  let candidate: CesiumVectorTileset | undefined;
  try {
    // Source `attribution` in the style shows as Cesium credits.
    candidate = await CesiumVectorTileset.fromUrl(url, {
      signal: controller.signal,
      // Picking is opt-in per style layer type; `true` enables every type.
      allowPicking: true,
      // Fills drape over the terrain. Symbols stand on any terrain the scene
      // draws without this option.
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
      error.value = `资源加载失败：${cause.message}`;
    });
    loading.value = !candidate.tilesLoaded;
  }
  catch (cause) {
    if (!controller.signal.aborted) {
      error.value = tileset.value
        ? `样式加载失败，仍显示上一个样式：${message(cause)}`
        : `样式加载失败：${message(cause)}`;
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

// Style and camera depend on separate selection fields: changing a scene
// moves only the camera; changing a style replaces only the tileset.
watch([widget, styleUrl, terrain], () => void loadTileset());
watch([widget, terrain], async ([current, enabled], _previous, onCleanup) => {
  if (!current)
    return;
  let stale = false;
  onCleanup(() => stale = true);
  current.scene.terrainProvider = new EllipsoidTerrainProvider();
  if (!enabled)
    return;
  try {
    const provider = await ArcGISTiledElevationTerrainProvider.fromUrl(terrainUrl);
    if (!stale)
      current.scene.terrainProvider = provider;
  }
  catch (cause) {
    if (!stale)
      error.value = `地形加载失败：${message(cause)}`;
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
watch(() => demoSearchParameters(selection.value).toString(), (search) => {
  const url = new URL(location.href);
  url.search = search;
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
    error.value = `无法创建 Cesium 场景：${message(cause)}`;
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
  <ConfigPanel v-model="selection">
    <p v-if="loading" class="loading" role="status">
      正在加载瓦片…
    </p>
    <p v-if="error" role="alert">
      {{ error }}
    </p>
    <template v-if="widget">
      <CameraReadout :scene="widget.scene" />
      <PickReadout :feature="picked" />
      <PerformanceReadout :scene="widget.scene" :tileset="tileset" />
    </template>
  </ConfigPanel>
</template>

<style>
:root {
  color-scheme: dark;
  --demo-surface: rgb(24 31 38 / 96%);
  --demo-field: #26303a;
  --demo-border: #4a5560;
  --demo-text: #eef0f2;
  --demo-muted: #b7bec5;
  --demo-accent: #abd4fb;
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
  /* Cesium's FPS readout sits under the settings panel's top-right corner on
     phones; keep it visible just above the credits instead. The #app prefix
     outranks Cesium's stylesheet, which main.ts imports after this one. */
  #app .cesium-performanceDisplay-defaultContainer {
    top: auto;
    bottom: 44px;
  }
}
* {
  box-sizing: border-box;
}
/* Shared by the panel sections: a small heading over a label/value grid. */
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
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.readout dl,
.readout p {
  margin: 0;
  font-size: 11px;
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
  white-space: nowrap;
}
</style>

<style scoped>
.map {
  position: fixed;
  inset: 0;
}
.loading,
[role='alert'] {
  margin: 0 0 8px;
  font-size: 12px;
}
.loading {
  color: var(--demo-muted);
}
[role='alert'] {
  color: #ffb0b0;
  overflow-wrap: anywhere;
}
</style>

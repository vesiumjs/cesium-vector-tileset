<script setup lang="ts">
import type { Scene } from 'cesium';
import type { CesiumVectorTileset, TilesetStats } from 'cesium-vector-tileset';
import { computed, shallowRef, watch } from 'vue';
import { sampleRenderedFrames } from './frame-sampler';
import { t } from './language';

const props = defineProps<{ scene: Scene; tileset?: CesiumVectorTileset }>();
const sample = shallowRef<{ stats?: TilesetStats; cpuMilliseconds?: number }>({});

watch(() => props.scene, (scene, _previous, onCleanup) => {
  // An idle scene may never emit another frame after opening the panel.
  sample.value = {
    stats: props.tileset?.stats(),
  };
  let frameStart = 0;
  let total = 0;
  let frames = 0;
  onCleanup(scene.preUpdate.addEventListener(() => frameStart = performance.now()));
  onCleanup(scene.postRender.addEventListener(() => {
    total += performance.now() - frameStart;
    frames++;
  }));
  onCleanup(sampleRenderedFrames(scene, 500, () => {
    sample.value = {
      stats: props.tileset?.stats(),
      cpuMilliseconds: total / frames,
    };
    total = 0;
    frames = 0;
  }));
}, { immediate: true });

const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(0);

const metrics = computed(() => {
  const { stats, cpuMilliseconds } = sample.value;
  return [
    [
      t('可渲染瓦片', 'Visible tiles'),
      stats?.renderableTiles,
      t('可绘制的瓦片，包括暂代未加载子瓦片的父瓦片', 'Renderable tiles including fallback parents'),
    ],
    [
      t('待上传瓦片', 'Pending tiles'),
      stats?.pendingPublishes,
      t('已解析、等待上传到 GPU 的瓦片', 'Parsed tiles awaiting GPU upload'),
    ],
    [
      t('矢量批次', 'Vector batches'),
      stats?.bucket.collections,
      t('缓存中的面、线、圆点和建筑绘制批次，每批可包含多个要素', 'Resident fill, line, circle and building batches'),
    ],
    [
      t('符号批次', 'Symbol batches'),
      stats?.symbol.primitives,
      t('缓存中的文字和图标绘制批次，每批可包含多个标注', 'Resident text and icon batches'),
    ],
    [
      t('瓦片显存', 'Tile memory'),
      stats && `${megabytes(stats.gpuMemory.totalBytes)} / ${megabytes(stats.gpuMemory.maxBytes)} MiB`,
      t('瓦片缓存占用的显存估算与预算，不含 Cesium 场景的其他部分', 'Estimated GPU tile memory and budget, excluding other scene resources'),
    ],
    [
      t('场景 CPU', 'Scene CPU'),
      cpuMilliseconds === undefined
        ? undefined
        : `${cpuMilliseconds.toFixed(1)} ms`,
      t('每帧从场景更新到提交绘制的平均耗时，每半秒采样一次', 'Mean frame time from scene update to draw submission, sampled every half second'),
    ],
  ] as const;
});
</script>

<template>
  <section class="readout" :aria-label="t('瓦片与性能', 'Tile statistics')">
    <h2>{{ t('瓦片与性能', 'Tile statistics') }}</h2>
    <dl class="grid">
      <div v-for="[label, value, description] in metrics" :key="label" :title="description">
        <dt>{{ label }}</dt>
        <dd>{{ value ?? '—' }}</dd>
      </div>
    </dl>
    <p class="muted">
      {{ t('地图按需渲染，静止时帧率可能降为零。', 'Frames render on demand. FPS may drop to zero when idle.') }}
    </p>
  </section>
</template>

<style scoped>
:lang(en) dt {
  font-size: 11px;
}
.readout p {
  margin-top: 8px;
}
</style>

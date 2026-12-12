<script setup lang="ts">
import type { Scene } from 'cesium';
import type { CesiumVectorTileset, TilesetStats } from 'cesium-vector-tileset';
import { computed, shallowRef, watch } from 'vue';
import { sampleRenderedFrames } from './frame-sampler';

const props = defineProps<{ scene: Scene; tileset?: CesiumVectorTileset }>();
const sample = shallowRef<{ stats?: TilesetStats; cpuMilliseconds?: number }>({});

watch(() => props.scene, (scene, _previous, onCleanup) => {
  // CPU wall time of the whole scene per rendered frame, from preUpdate to
  // postRender. GPU execution is not included.
  let frameStart = 0;
  let total = 0;
  let frames = 0;
  onCleanup(scene.preUpdate.addEventListener(() => frameStart = performance.now()));
  onCleanup(scene.postRender.addEventListener(() => {
    total += performance.now() - frameStart;
    frames++;
  }));
  // stats() reads counters the tileset already keeps; sampling is cheap.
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

// Batch counts are draw batches holding many features, not feature counts.
const metrics = computed(() => {
  const { stats, cpuMilliseconds } = sample.value;
  return [
    ['可渲染瓦片', stats?.renderableTiles, '可绘制的瓦片，包括暂代未加载子瓦片的父瓦片'],
    ['待上传瓦片', stats?.pendingPublishes, 'Worker 已解析、等待上传到 GPU 的瓦片，加载完成后为 0'],
    ['矢量批次', stats?.bucket.collections, '驻留的面、线、圆点和建筑绘制批次，一个批次包含许多要素'],
    ['符号批次', stats?.symbol.primitives, '驻留的文字和图标绘制批次，不等于标签数量'],
    ['瓦片显存', stats && `${megabytes(stats.gpuMemory.totalBytes)} / ${megabytes(stats.gpuMemory.maxBytes)} MB`, '瓦片缓存占用的显存估算与预算，不含 Cesium 场景的其他部分'],
    [
      '场景 CPU',
      cpuMilliseconds === undefined
        ? undefined
        : `${cpuMilliseconds.toFixed(1)} ms`,
      '最近 0.5 秒内渲染帧的平均 CPU 耗时，不含 GPU 执行',
    ],
  ] as const;
});
</script>

<template>
  <section class="readout" aria-label="瓦片与性能">
    <h2>瓦片与性能 <span title="Cesium 自带的 FPS/MS 显示帧率与帧间隔；场景按需渲染，画面静止时不出新帧">ⓘ</span></h2>
    <dl class="grid">
      <div v-for="[label, value, description] in metrics" :key="label" :title="description">
        <dt>{{ label }}</dt>
        <dd>{{ value ?? '—' }}</dd>
      </div>
    </dl>
  </section>
</template>

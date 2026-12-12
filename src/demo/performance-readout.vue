<script setup lang="ts">
import type { Scene } from 'cesium';
import type { CesiumVectorTileset, TilesetStats } from 'cesium-vector-tileset';
import { computed, shallowRef, watch } from 'vue';

const props = defineProps<{ scene: Scene; tileset?: CesiumVectorTileset }>();
const sample = shallowRef<{ stats?: TilesetStats; cpuMilliseconds?: number }>({});

watch([
  () => props.scene,
  () => props.tileset,
], ([scene, tileset], _previous, onCleanup) => {
  sample.value = {};
  let frameStart = 0;
  let frameTotal = 0;
  let frameCount = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Time only rendered frames, using Cesium's public events: CPU wall time of
  // the whole scene between preUpdate and postRender, not GPU time.
  onCleanup(scene.preUpdate.addEventListener(() => frameStart = performance.now()));
  onCleanup(scene.postRender.addEventListener(() => {
    frameTotal += performance.now() - frameStart;
    frameCount++;
    // stats() reads cached counters. Sample at most twice a second, after
    // rendered frames only, so an idle scene is never woken for the panel;
    // the trailing timer still shows the state after the last frame.
    timer ??= setTimeout(() => {
      timer = undefined;
      sample.value = {
        stats: tileset?.stats(),
        cpuMilliseconds: frameTotal / frameCount,
      };
      frameTotal = 0;
      frameCount = 0;
    }, 500);
  }));
  onCleanup(() => clearTimeout(timer));
}, { immediate: true });

function megabytes(bytes: number, digits: number): string {
  return (bytes / 1024 / 1024).toFixed(digits);
}

const metrics = computed(() => {
  const { stats, cpuMilliseconds } = sample.value;
  return [
    {
      label: '可渲染瓦片',
      value: stats?.renderableTiles,
      description: '上次更新中可绘制的瓦片数，包含暂时代替未加载子瓦片的父级瓦片。',
    },
    {
      label: '待上传瓦片',
      value: stats?.pendingPublishes,
      description: 'Worker 已解析、等待上传到 GPU 的瓦片数；加载结束后回到 0。',
    },
    {
      label: '矢量批次',
      value: stats?.bucket.collections,
      description: '驻留的面、线、圆点和建筑集合数。一个批次包含许多要素，不等于要素数量。',
    },
    {
      label: '符号批次',
      value: stats?.symbol.primitives,
      description: '驻留的文字和图标绘制批次数，不等于标签数量。',
    },
    {
      label: '瓦片显存',
      value: stats && `${megabytes(stats.gpuMemory.totalBytes, 1)} / ${megabytes(stats.gpuMemory.maxBytes, 0)} MB`,
      description: '瓦片缓存的显存估算与预算，包含视野外的缓存瓦片，不含 Cesium 场景其他部分。',
    },
    {
      label: '场景 CPU',
      value: cpuMilliseconds === undefined
        ? undefined
        : `${cpuMilliseconds.toFixed(1)} ms`,
      description: '最近 0.5 秒内实际渲染帧的平均 CPU 耗时（整个 Cesium 场景，不含 GPU 执行）。',
    },
  ];
});
</script>

<template>
  <section class="performance" aria-label="性能数据" data-testid="performance-readout">
    <dl>
      <div v-for="metric in metrics" :key="metric.label" :title="metric.description">
        <dt>{{ metric.label }}</dt>
        <dd>{{ metric.value ?? '—' }}</dd>
      </div>
    </dl>
    <details>
      <summary>指标说明</summary>
      <dl class="descriptions">
        <template v-for="metric in metrics" :key="metric.label">
          <dt>{{ metric.label }}</dt>
          <dd>{{ metric.description }}</dd>
        </template>
        <dt>FPS / MS</dt>
        <dd>Cesium 自带的帧率与帧间隔。场景按需渲染，画面静止时不出新帧。</dd>
      </dl>
    </details>
  </section>
</template>

<style scoped>
.performance {
  padding-top: 8px;
  border-top: 1px solid var(--demo-border);
}
dl {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
dt,
summary {
  color: var(--demo-muted);
  font-size: 11px;
}
dd {
  margin: 0;
  white-space: nowrap;
}
summary {
  margin-top: 6px;
  cursor: pointer;
}
.descriptions {
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 8px;
  margin-top: 4px;
}
.descriptions dd {
  color: var(--demo-muted);
  font-size: 11px;
  white-space: normal;
}
</style>

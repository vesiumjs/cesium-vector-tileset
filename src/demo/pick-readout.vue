<script setup lang="ts">
import type { TilesetPickObject } from 'cesium-vector-tileset';

defineProps<{ feature?: TilesetPickObject }>();

function text(value: unknown) {
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value);
}
</script>

<template>
  <section class="readout" aria-label="拾取要素">
    <h2>拾取要素</h2>
    <p v-if="!feature" class="muted">
      点击地图上的要素，查看它所属的图层和属性
    </p>
    <dl v-else class="properties">
      <dt>图层</dt>
      <dd>{{ feature.layerId }} <span class="muted">{{ feature.type }}</span></dd>
      <dt>数据源</dt>
      <dd>{{ [feature.source, feature.sourceLayer].filter(Boolean).join(' / ') }}</dd>
      <template v-if="feature.featureId !== undefined">
        <dt>要素 ID</dt>
        <dd>{{ feature.featureId }}</dd>
      </template>
      <template v-for="(value, key) in feature.properties" :key="key">
        <dt>{{ key }}</dt>
        <dd>{{ text(value) }}</dd>
      </template>
    </dl>
  </section>
</template>

<style scoped>
.properties {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 2px 8px;
  max-height: 160px;
  overflow-y: auto;
}
dd {
  overflow-wrap: anywhere;
}
</style>

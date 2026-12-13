<script setup lang="ts">
import type { TilesetPickObject } from 'cesium-vector-tileset';
import { t } from './language';

defineProps<{ feature: TilesetPickObject }>();

defineEmits<{ clear: [] }>();

function text(value: unknown) {
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value);
}
</script>

<template>
  <section class="readout" :aria-label="t('要素信息', 'Feature details')">
    <h2>
      {{ t('要素信息', 'Feature details') }} <button @click="$emit('clear')">
        {{ t('清除', 'Clear') }}
      </button>
    </h2>
    <dl :key="feature.featureId" class="properties">
      <dt>{{ t('图层', 'Layer') }}</dt>
      <dd>{{ feature.layerId }} <span class="muted">{{ feature.type }}</span></dd>
      <dt>{{ t('数据源', 'Source') }}</dt>
      <dd>{{ [feature.source, feature.sourceLayer].filter(Boolean).join(' / ') }}</dd>
      <template v-if="feature.featureId !== undefined">
        <dt>{{ t('要素 ID', 'Feature ID') }}</dt>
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
h2 {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
button {
  color: var(--demo-accent);
  background: transparent;
  border: 0;
  cursor: pointer;
  font: inherit;
  padding: 4px;
}
.properties {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 2px 8px;
  max-height: 160px;
  overflow-y: auto;
}
dt,
dd {
  overflow-wrap: anywhere;
}
</style>

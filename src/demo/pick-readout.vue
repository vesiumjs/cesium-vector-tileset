<script setup lang="ts">
import type { TilesetPickObject } from 'cesium-vector-tileset';

defineProps<{ feature?: TilesetPickObject }>();

function format(value: unknown): string {
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value);
}
</script>

<template>
  <section class="pick" aria-label="拾取结果" data-testid="pick-readout">
    <p v-if="!feature" class="hint">
      点击地图要素查看所属图层和属性
    </p>
    <dl v-else>
      <dt>图层</dt>
      <dd>{{ feature.layerId }}<span class="muted"> · {{ feature.type }}</span></dd>
      <dt>来源</dt>
      <dd>
        {{ feature.source }}<template v-if="feature.sourceLayer">
          / {{ feature.sourceLayer }}
        </template>
      </dd>
      <template v-if="feature.featureId !== undefined">
        <dt>要素 ID</dt>
        <dd>{{ feature.featureId }}</dd>
      </template>
      <template v-for="(value, key) in feature.properties" :key="key">
        <dt>{{ key }}</dt>
        <dd>{{ format(value) }}</dd>
      </template>
    </dl>
  </section>
</template>

<style scoped>
.pick {
  padding: 8px 0;
  border-top: 1px solid var(--demo-border);
  font-size: 11px;
}
.hint {
  margin: 0;
  color: var(--demo-muted);
}
dl {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 2px 8px;
  max-height: 160px;
  margin: 0;
  overflow-y: auto;
}
dt,
.muted {
  color: var(--demo-muted);
}
dt,
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>

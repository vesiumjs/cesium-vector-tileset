<script setup lang="ts">
import type { DemoSelection } from './demo-selection';
import type { StyleId } from './preset-catalog';
import { computed, ref, watch } from 'vue';
import { demoPresets, modeOptions, stylePresets } from './preset-catalog';

const selection = defineModel<DemoSelection>({ required: true });
const customStyleInput = ref(selection.value.style);
// Phones start with the map visible; wider screens start with the settings.
const controlsOpen = ref(!matchMedia('(max-width: 720px)').matches);
// A custom style URL takes the place of the preset in the style menu.
const styleChoice = computed({
  get: () => selection.value.style
    ? 'custom'
    : selection.value.source,
  set: (source: StyleId) => {
    selection.value.source = source;
    selection.value.style = '';
  },
});

watch(() => selection.value.style, style => customStyleInput.value = style);
</script>

<template>
  <aside class="panel" aria-label="地图设置">
    <header>
      <a href="https://github.com/vesiumjs/cesium-vector-tileset" target="_blank" rel="noreferrer">cesium-vector-tileset ↗</a>
      <button :aria-expanded="controlsOpen" aria-controls="panel-content" @click="controlsOpen = !controlsOpen">
        {{ controlsOpen ? '收起' : '设置' }}
      </button>
    </header>
    <div v-show="controlsOpen" id="panel-content">
      <section class="readout" aria-label="地图">
        <label class="field">
          场景
          <select v-model="selection.preset">
            <option v-for="item in demoPresets" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <label class="field">
          样式
          <select v-model="styleChoice" data-testid="source-select">
            <option v-if="selection.style" value="custom" disabled>自定义样式</option>
            <option v-for="item in stylePresets" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <label class="field">
          视图
          <select v-model="selection.mode" data-testid="scene-select">
            <option v-for="item in modeOptions" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <form class="field" @submit.prevent="selection.style = customStyleInput.trim()">
          <label for="style-url">自定义</label>
          <div class="row">
            <input
              id="style-url"
              v-model="customStyleInput"
              type="url"
              pattern="https?://.*"
              required
              placeholder="样式 JSON 地址"
            >
            <button type="submit">
              加载
            </button>
          </div>
        </form>
        <label class="check">
          <input v-model="selection.terrain" type="checkbox">
          地形（ArcGIS 全球高程，仅三维）
        </label>
        <label class="check">
          <input v-model="selection.highDpi" type="checkbox">
          高清渲染（按设备像素比）
        </label>
      </section>
      <slot />
    </div>
  </aside>
</template>

<style scoped>
.panel {
  position: fixed;
  top: calc(12px + env(safe-area-inset-top));
  left: calc(12px + env(safe-area-inset-left));
  width: 300px;
  max-height: calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  overflow-y: auto;
  border: 1px solid var(--demo-border);
  border-radius: 8px;
  background: var(--demo-surface);
  box-shadow: 0 4px 16px rgb(0 0 0 / 35%);
  color: var(--demo-text);
  font-size: 12px;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 6px 6px 12px;
}
header a {
  color: var(--demo-text);
  font-weight: 600;
  text-decoration: none;
}
#panel-content {
  padding: 0 12px 12px;
}
.field {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
.row {
  display: flex;
  gap: 6px;
}
select,
button,
input[type='url'] {
  min-width: 0;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--demo-border);
  border-radius: 4px;
  background: var(--demo-field);
  color: inherit;
}
input[type='url'] {
  flex: 1;
}
button {
  cursor: pointer;
}
.check {
  display: flex;
  margin-top: 4px;
  align-items: center;
  gap: 6px;
  color: var(--demo-muted);
}
input[type='checkbox'] {
  margin: 0;
  accent-color: var(--demo-accent);
}
:focus-visible {
  outline: 2px solid var(--demo-accent);
  outline-offset: 2px;
}
@media (max-width: 720px) {
  /* Keep the lower part of the screen for the map. */
  .panel {
    right: calc(12px + env(safe-area-inset-right));
    width: auto;
    max-height: 55dvh;
  }
  select,
  button,
  input[type='url'] {
    min-height: 44px;
  }
}
</style>

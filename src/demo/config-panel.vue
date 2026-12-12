<script setup lang="ts">
import type { DemoSelection } from './demo-selection';
import type { StyleId } from './preset-catalog';
import { computed, ref, watch } from 'vue';
import { demoPresets, modeOptions, stylePresets } from './preset-catalog';

defineProps<{ urlIssues: string[] }>();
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
  <aside class="controls" :data-expanded="controlsOpen" aria-label="地图设置">
    <button
      class="controls-toggle"
      data-testid="controls-toggle"
      :aria-expanded="controlsOpen"
      aria-controls="controls-content"
      @click="controlsOpen = !controlsOpen"
    >
      地图设置 <span>{{ controlsOpen ? '收起' : '展开' }}</span>
    </button>
    <div v-show="controlsOpen" id="controls-content" class="controls-content">
      <p v-for="issue in urlIssues" :key="issue" class="notice" data-testid="url-issue">
        链接参数 {{ issue }}
      </p>
      <label class="field">
        场景
        <select v-model="selection.preset" data-testid="preset-select">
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
      <label class="high-dpi">
        <input v-model="selection.highDpi" type="checkbox" data-testid="high-dpi-switch">
        高清渲染（按设备像素比）
      </label>
      <form class="custom-style" @submit.prevent="selection.style = customStyleInput.trim()">
        <label for="style-url">自定义样式 JSON 地址</label>
        <div>
          <input
            id="style-url"
            v-model="customStyleInput"
            type="url"
            pattern="https?://.*"
            required
            placeholder="https://…/style.json"
          >
          <button type="submit">
            加载
          </button>
        </div>
      </form>
      <slot name="camera" />
      <slot />
      <a class="github" href="https://github.com/vesiumjs/cesium-vector-tileset" target="_blank" rel="noreferrer">GitHub ↗</a>
    </div>
  </aside>
</template>

<style scoped>
.controls {
  position: fixed;
  top: calc(12px + env(safe-area-inset-top));
  left: calc(12px + env(safe-area-inset-left));
  width: 300px;
  max-height: calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  overflow-y: auto;
  border: 1px solid var(--demo-border);
  border-radius: 4px;
  background: var(--demo-surface);
  color: var(--demo-text);
  font-size: 12px;
}
.controls-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 8px 10px;
  border: 0;
  font-weight: 600;
}
.controls-toggle span {
  color: var(--demo-muted);
  font-weight: normal;
}
.controls-content {
  padding: 0 10px 10px;
}
.notice {
  margin: 0 0 6px;
  color: #ffd38a;
  overflow-wrap: anywhere;
}
.field {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
select,
button,
input[type='url'] {
  min-width: 0;
  min-height: 30px;
  padding: 4px 6px;
  border: 1px solid var(--demo-border);
  border-radius: 3px;
  background: var(--demo-surface);
  color: inherit;
}
.high-dpi {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 0;
}
input[type='checkbox'] {
  margin: 0;
  accent-color: var(--demo-accent);
}
.custom-style {
  margin-bottom: 8px;
}
.custom-style label {
  display: block;
  margin-bottom: 4px;
  color: var(--demo-muted);
}
.custom-style div {
  display: flex;
  gap: 6px;
}
input[type='url'] {
  flex: 1;
  width: 0;
}
button {
  cursor: pointer;
}
button:focus-visible,
select:focus-visible,
input:focus-visible,
a:focus-visible {
  outline: 2px solid var(--demo-accent);
  outline-offset: 2px;
}
.github {
  display: inline-block;
  margin-top: 8px;
  color: var(--demo-accent);
}
@media (max-width: 720px) {
  /* Leave the lower half of the screen and the FPS readout to the map. */
  .controls {
    right: calc(12px + env(safe-area-inset-right));
    width: auto;
    max-height: 55dvh;
  }
  .controls-toggle,
  select,
  button,
  input[type='url'],
  .high-dpi {
    min-height: 44px;
  }
}
</style>

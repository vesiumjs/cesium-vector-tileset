<script setup lang="ts">
import type { TilesetPickObject } from 'cesium-vector-tileset';
import type { DemoSelection } from './demo-selection';
import type { StyleId } from './preset-catalog';
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { language, t } from './language';
import PickReadout from './pick-readout.vue';
import { demoPresets, modeOptions, stylePresets } from './preset-catalog';

defineProps<{ loading: boolean; error: string }>();
const feature = defineModel<TilesetPickObject>('feature');
const selection = defineModel<DemoSelection>({ required: true });
const controlsOpen = ref(!matchMedia('(max-width: 720px)').matches);
const panel = useTemplateRef('panel');
const showStats = ref(false);
const copyState = ref<'idle' | 'copied' | 'manual'>('idle');
let resetCopy: ReturnType<typeof setTimeout> | undefined;

async function copyLink() {
  clearTimeout(resetCopy);
  try {
    await navigator.clipboard.writeText(location.href);
    copyState.value = 'copied';
  }
  catch {
    copyState.value = 'manual';
  }
  resetCopy = setTimeout(() => copyState.value = 'idle', 3000);
}

onUnmounted(() => clearTimeout(resetCopy));

const customStyleInput = ref(selection.value.style);
const custom = ref(Boolean(selection.value.style));

// Keep the current map until the user submits a custom URL.
const styleChoice = computed({
  get: () => custom.value ? 'custom' : selection.value.source,
  set: (source: StyleId | 'custom') => {
    custom.value = source === 'custom';
    if (source !== 'custom') {
      selection.value.source = source;
      selection.value.style = '';
    }
  },
});

watch(feature, async (picked) => {
  if (picked) {
    controlsOpen.value = true;
    await nextTick();
    if (panel.value)
      panel.value.scrollTop = panel.value.scrollHeight;
  }
});
</script>

<template>
  <aside ref="panel" class="panel" :class="{ compact: !controlsOpen }" :aria-label="t('地图设置', 'Map settings')">
    <header>
      <a v-if="controlsOpen" href="https://github.com/vesiumjs/cesium-vector-tileset" target="_blank" rel="noreferrer" :title="t('在 GitHub 查看项目', 'View project on GitHub')">
        <img src="/favicon.svg" alt="" width="24" height="24">
        cesium-vector-tileset <span aria-hidden="true">↗</span>
      </a>
      <button :aria-expanded="controlsOpen" aria-controls="panel-content" @click="controlsOpen = !controlsOpen">
        <img v-if="!controlsOpen" src="/favicon.svg" alt="" width="22" height="22">
        {{ controlsOpen ? t('收起', 'Hide') : t('地图设置', 'Map settings') }}
        <span v-if="!controlsOpen && error" class="warning">{{ t('加载异常', 'Load error') }}</span>
        <span v-else-if="loading && !error" class="dot" role="status" :aria-label="t('正在加载地图', 'Loading map')" :title="t('正在加载地图', 'Loading map')" />
      </button>
    </header>
    <div v-show="controlsOpen" id="panel-content">
      <label class="field">
        {{ t('场景', 'Scene') }}
        <select v-model="selection.preset">
          <option v-for="item in demoPresets" :key="item.id" :value="item.id">{{ t(item.name, item.en) }}</option>
        </select>
      </label>
      <label class="field">
        {{ t('样式', 'Style') }}
        <select v-model="styleChoice" data-testid="source-select">
          <option v-for="item in stylePresets" :key="item.id" :value="item.id">{{ 'en' in item ? t(item.name, item.en) : item.name }}</option>
          <option value="custom">{{ t('自定义样式…', 'Custom style…') }}</option>
        </select>
      </label>
      <form v-if="custom" @submit.prevent="selection.style = customStyleInput.trim()">
        <input
          v-model="customStyleInput"
          :aria-label="t('样式 JSON 地址', 'Style JSON URL')"
          type="url"
          required
          pattern="https?://.*"
          :placeholder="t('样式 JSON 地址', 'Style JSON URL')"
        >
        <button type="submit">
          {{ t('加载', 'Load') }}
        </button>
      </form>
      <label class="field">
        {{ t('视图', 'View') }}
        <select v-model="selection.mode" data-testid="scene-select">
          <option v-for="item in modeOptions" :key="item.id" :value="item.id">{{ t(item.name, item.en) }}</option>
        </select>
      </label>
      <div class="options">
        <label :title="t('在三维地球上显示 ArcGIS 全球高程', 'Use ArcGIS World Elevation in 3D')">
          <input v-model="selection.terrain" type="checkbox" :disabled="selection.mode !== '3d'">
          {{ t('地形', 'Terrain') }}<span v-if="selection.mode !== '3d'">{{ t('（仅三维）', ' (3D only)') }}</span>
        </label>
        <label :title="t('按设备像素比渲染', 'Render at device pixel ratio')">
          <input v-model="selection.highDpi" type="checkbox">
          {{ t('高清渲染', 'High DPI') }}
        </label>
      </div>
      <p v-if="error" class="warning" role="alert">
        {{ error }}
      </p>
      <div class="tools">
        <button :title="t('复制预设和已应用的样式、视图设置', 'Copy the preset, applied style and view settings')" aria-live="polite" @click="copyLink">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <rect x="8" y="8" width="13" height="13" rx="2" />
            <path d="M15 5V3H3v12h2" />
          </svg>
          {{ copyState === 'copied' ? t('已复制', 'Copied') : t('复制预设链接', 'Copy preset link') }}
        </button>
        <button :lang="t('en', 'zh-CN')" @click="language = language === 'en' ? 'zh' : 'en'">
          {{ t('English', '简体中文') }}
        </button>
      </div>
      <p v-if="copyState === 'manual'" role="status">
        {{ t('请复制地址栏中的链接。', 'Copy the URL from the address bar.') }}
      </p>
      <button class="stats" :aria-expanded="showStats" aria-controls="stats-content" @click="showStats = !showStats">
        {{ t('相机与性能', 'Camera and performance') }}
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" />
        </svg>
      </button>
      <div v-if="controlsOpen && showStats" id="stats-content">
        <slot name="stats" />
      </div>
      <PickReadout v-if="feature" :feature="feature" @clear="feature = undefined" />
      <p v-else class="hint">
        {{ t('点击地图查看要素属性', 'Select a feature to inspect its properties.') }}
      </p>
    </div>
  </aside>
</template>

<style scoped>
.panel {
  position: fixed;
  top: calc(12px + env(safe-area-inset-top));
  left: calc(12px + env(safe-area-inset-left));
  width: min(320px, 100vw - 24px - env(safe-area-inset-left) - env(safe-area-inset-right));
  max-height: calc(100dvh - 32px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  overflow-y: auto;
  background: #fff;
  border: 1px solid #dae2e4;
  border-radius: 14px;
  box-shadow: 0 4px 18px #122c4026;
  color: #172e35;
  font-size: 13px;
  color-scheme: light;
}
.compact {
  width: fit-content;
}
header,
a,
button,
.options,
.options label,
form {
  display: flex;
  align-items: center;
  gap: 7px;
}
header {
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 9px 10px 10px 14px;
}
.compact header {
  padding: 2px;
}
a {
  color: inherit;
  font-weight: 650;
  text-decoration: none;
}
a span,
a:hover,
button {
  color: var(--demo-accent);
}
#panel-content {
  padding: 0 14px;
}
.field {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
select,
input[type='url'],
button {
  min-height: 34px;
  min-width: 0;
  border-radius: 7px;
  padding: 4px 8px;
}
select,
input[type='url'] {
  border: 1px solid #ced9db;
  background: #f7f9fa;
  color: inherit;
}
button,
select,
input[type='checkbox'] {
  cursor: pointer;
}
button {
  background: transparent;
  border: 0;
  font-weight: 600;
}
button:hover,
form button {
  background: #e7f5f1;
}
form {
  margin-bottom: 8px;
}
input[type='url'] {
  flex: 1;
}
.options {
  justify-content: space-between;
  padding: 0 3px 6px 0;
}
.options label {
  min-height: 32px;
  gap: 0;
  cursor: pointer;
}
.options label:has(:disabled) {
  color: var(--demo-muted);
  cursor: default;
}
input[type='checkbox'] {
  width: 16px;
  height: 16px;
  margin: 0 6px 0 0;
  accent-color: var(--demo-accent);
}
.tools {
  display: flex;
  justify-content: space-between;
  margin: 0 -6px 4px;
}
.tools button {
  font-size: 12px;
  padding-inline: 6px;
}
.stats {
  width: 100%;
  justify-content: space-between;
  padding: 10px 0;
  border-radius: 0;
  border-top: 1px solid var(--demo-border);
}
.stats[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
p {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--demo-muted);
}
.hint {
  margin: 0;
  padding: 10px 0;
  border-top: 1px solid var(--demo-border);
}
.warning {
  color: #aa341d;
  overflow-wrap: anywhere;
}
.dot {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--demo-accent);
  border-right-color: transparent;
}
@media (prefers-reduced-motion: no-preference) {
  .dot {
    animation: spin 1s linear infinite;
  }
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
:focus-visible {
  outline: 2px solid var(--demo-accent);
  outline-offset: 1px;
}
@media (max-width: 720px) {
  .panel {
    max-height: 62dvh;
  }
  select,
  button,
  input[type='url'],
  .options label {
    min-height: 44px;
  }
  input[type='url'] {
    font-size: 16px;
  }
}
</style>

<script setup lang="ts">
import type { Scene } from 'cesium';
import { Math as CesiumMath, SceneMode } from 'cesium';
import { computed, shallowRef, watch } from 'vue';
import { sampleRenderedFrames } from './frame-sampler';

const props = defineProps<{ scene: Scene }>();
const pose = shallowRef<ReturnType<typeof readPose>>();

function readPose(scene: Scene) {
  // During a morph the camera mixes two projections; show nothing.
  if (scene.mode === SceneMode.MORPHING)
    return undefined;
  const { camera } = scene;
  // Cesium unprojects the camera in 2D and Columbus View. In 2D the height is
  // the width of the orthographic view.
  const { longitude, latitude, height } = camera.positionCartographic;
  return {
    longitude,
    latitude,
    height,
    heading: camera.heading,
    pitch: camera.pitch,
    roll: camera.roll,
    is2D: scene.mode === SceneMode.SCENE2D,
  };
}

watch(() => props.scene, (scene, _previous, onCleanup) => {
  pose.value = readPose(scene);
  onCleanup(sampleRenderedFrames(scene, 100, () => pose.value = readPose(scene)));
}, { immediate: true });

/** Degrees with `digits` decimals; rounding first avoids "-0.0" and "360.0". */
function degrees(radians: number, digits: number): string {
  return (Number(CesiumMath.toDegrees(radians).toFixed(digits)) % 360 || 0).toFixed(digits);
}

const rows = computed(() => {
  const value = pose.value;
  if (!value)
    return [];
  return [
    ['经度', `${degrees(value.longitude, 5)}°`],
    ['纬度', `${degrees(value.latitude, 5)}°`],
    [
      value.is2D ? '视野宽度' : '高度',
      `${Math.round(value.height)} m`,
    ],
    ['方位角', `${degrees(value.heading, 1)}°`],
    ['俯仰角', `${degrees(value.pitch, 1)}°`],
    ['横滚角', `${degrees(value.roll, 1)}°`],
  ];
});
</script>

<template>
  <section class="readout" aria-label="相机">
    <h2>相机</h2>
    <dl class="grid">
      <div v-for="[label, value] in rows" :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </div>
    </dl>
  </section>
</template>

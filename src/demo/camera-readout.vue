<script setup lang="ts">
import type { OrthographicOffCenterFrustum, Scene } from 'cesium';
import { Cartesian3, Math as CesiumMath, SceneMode } from 'cesium';
import { shallowRef, watch } from 'vue';

const props = defineProps<{ scene: Scene }>();
const pose = shallowRef<{
  longitude: number;
  latitude: number;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
}>();

watch(() => props.scene, (scene, _previous, onCleanup) => {
  const position = new Cartesian3();
  const direction = new Cartesian3();
  const up = new Cartesian3();
  let mode: SceneMode | undefined;
  let width: number | undefined;

  function update(): void {
    if (scene.mode === SceneMode.MORPHING) {
      pose.value = undefined;
      mode = scene.mode;
      return;
    }
    const camera = scene.camera;
    const nextPosition = camera.positionWC;
    const nextDirection = camera.directionWC;
    const nextUp = camera.upWC;
    const frustum = camera.frustum as OrthographicOffCenterFrustum;
    const nextWidth = scene.mode === SceneMode.SCENE2D && frustum.right !== undefined && frustum.left !== undefined
      ? frustum.right - frustum.left
      : undefined;
    if (mode === scene.mode && width === nextWidth
      && Cartesian3.equals(position, nextPosition)
      && Cartesian3.equals(direction, nextDirection)
      && Cartesian3.equals(up, nextUp)) {
      return;
    }
    mode = scene.mode;
    width = nextWidth;

    // Cesium unprojects camera coordinates in Columbus View and 2D. In 2D,
    // positionCartographic.height represents the orthographic view width.
    const cartographic = camera.positionCartographic;
    pose.value = {
      longitude: CesiumMath.toDegrees(cartographic.longitude),
      latitude: CesiumMath.toDegrees(cartographic.latitude),
      height: cartographic.height,
      heading: CesiumMath.toDegrees(camera.heading),
      pitch: CesiumMath.toDegrees(camera.pitch),
      roll: CesiumMath.toDegrees(camera.roll),
    };
    // HPR getters temporarily change the camera transform. Keep the final
    // vectors so their rounding does not trigger work on a stationary frame.
    Cartesian3.clone(camera.positionWC, position);
    Cartesian3.clone(camera.directionWC, direction);
    Cartesian3.clone(camera.upWC, up);
  }

  // Camera motion renders frames even in requestRenderMode. Sampling after
  // rendered frames follows flights and gestures without requesting frames
  // for the readout; the trailing timer limits Vue updates to ~10 per second
  // and still catches the final pose.
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(scene.postRender.addEventListener(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      update();
    }, 100);
  }));
  onCleanup(() => clearTimeout(timer));
  update();
}, { immediate: true });

function format(value: number | undefined, digits: number): string {
  if (value === undefined || !Number.isFinite(value))
    return '—';
  return (Math.abs(value) < 0.5 * 10 ** -digits
    ? 0
    : value).toFixed(digits);
}
function formatBearing(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value))
    return '—';
  const normalized = ((value % 360) + 360) % 360;
  return format(normalized > 359.95
    ? 0
    : normalized, 1);
}
</script>

<template>
  <section class="camera" aria-label="实时相机" data-testid="camera-readout">
    <dl>
      <div>
        <dt>经度</dt>
        <dd><output data-testid="camera-longitude" :data-value="pose?.longitude">{{ format(pose?.longitude, 5) }}°</output></dd>
      </div>
      <div>
        <dt>纬度</dt>
        <dd><output data-testid="camera-latitude" :data-value="pose?.latitude">{{ format(pose?.latitude, 5) }}°</output></dd>
      </div>
      <div>
        <dt>{{ scene.mode === SceneMode.SCENE2D ? '视野宽度' : '高度' }}</dt>
        <dd><output data-testid="camera-height" :data-value="pose?.height">{{ format(pose?.height, 0) }} m</output></dd>
      </div>
      <div>
        <dt>方位角</dt>
        <dd><output data-testid="camera-heading" :data-value="pose?.heading">{{ formatBearing(pose?.heading) }}°</output></dd>
      </div>
      <div>
        <dt>俯仰角</dt>
        <dd><output data-testid="camera-pitch" :data-value="pose?.pitch">{{ format(pose?.pitch, 1) }}°</output></dd>
      </div>
      <div>
        <dt>横滚角</dt>
        <dd><output data-testid="camera-roll" :data-value="pose?.roll">{{ formatBearing(pose?.roll) }}°</output></dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.camera {
  padding: 8px 0;
  border-top: 1px solid var(--demo-border);
}
dl {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
dt {
  color: var(--demo-muted);
  font-size: 11px;
}
dd {
  margin: 0;
  font-size: 11px;
  white-space: nowrap;
}
</style>

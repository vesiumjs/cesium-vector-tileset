import type { TilesetPickingOptions } from '../../packages/cesium-vector-tileset/src/tileset-options';
import type { TestTileset, TestViewer } from './browser-types';
import * as Cesium from 'cesium';
import { Camera, Cartesian3, GeographicProjection, HeightReference, Rectangle, SceneMode, SceneTransforms, Viewer, WebMercatorProjection } from 'cesium';
import { countGlResources } from './gl-counters';
import 'cesium/Build/Cesium/Widgets/widgets.css';

async function createValidation() {
  const query = new URLSearchParams(location.search);
  const styleUrl = query.get('style');
  if (!styleUrl)
    throw new Error('render-fixture requires an explicit style URL');
  const publishedUrl = query.get('publishedUrl') ?? `${import.meta.env.BASE_URL}packages/cesium-vector-tileset/dist/index.mjs`;
  const { CesiumVectorTileset } = query.has('published')
    ? await import(/* @vite-ignore */ publishedUrl) as typeof import('../../packages/cesium-vector-tileset/index')
    : await import('../../packages/cesium-vector-tileset/index');
  const center = (query.get('center')?.split(',').map(Number) ?? [-0.1276, 51.5072]) as [number, number];
  const scale = Number(query.get('scale') ?? 1);
  Camera.DEFAULT_VIEW_FACTOR = 0;
  const viewer = new Viewer('cesium', {
    baseLayer: false,
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    requestRenderMode: true,
    useBrowserRecommendedResolution: false,
    ...(query.get('antialias') === '0'
      ? {
          contextOptions: {
            webgl: { antialias: false },
          },
          msaaSamples: 1,
        }
      : {}),
    maximumRenderTimeChange: Infinity,
    // 2D and Columbus View of an EPSG:4326 grid are checked on Cesium's own
    // geographic map, where the poles are map edges.
    mapProjection: query.get('mapProjection') === 'geographic'
      ? new GeographicProjection()
      : new WebMercatorProjection(),
    sceneMode: query.get('mode') === '2d'
      ? SceneMode.SCENE2D
      : query.get('mode') === 'cv'
        ? SceneMode.COLUMBUS_VIEW
        : SceneMode.SCENE3D,
  }) as unknown as TestViewer;
  viewer.scene.debugShowFramesPerSecond = true;
  const viewRectangle = Rectangle.fromDegrees(
    center[0] - 0.0375 * scale,
    center[1] - 0.01575 * scale,
    center[0] + 0.0375 * scale,
    center[1] + 0.01575 * scale,
  );
  viewer.camera.setView({ destination: viewRectangle });
  if (query.has('cameraHeight')) {
    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(center[0], center[1], Number(query.get('cameraHeight'))),
      orientation: {
        heading: Number(query.get('cameraHeading') ?? 0) * Math.PI / 180,
        pitch: Number(query.get('cameraPitch') ?? -90) * Math.PI / 180,
        roll: 0,
      },
    });
  }

  const renderErrors: string[] = [];
  viewer.scene.renderError.addEventListener((_scene, error: Error) => renderErrors.push(error.stack ?? error.message));

  const allowPicking: TilesetPickingOptions = JSON.parse(query.get('picking') ?? 'false');
  const tileset = await CesiumVectorTileset.fromUrl(styleUrl, {
    heightReference: query.has('drape')
      ? HeightReference.CLAMP_TO_GROUND
      : HeightReference.NONE,
    allowPicking,
  }) as unknown as TestTileset;
  // A source that fails to load settles as loaded without tiles; keep the cause.
  const tilesetErrors: string[] = [];
  tileset.errorEvent.addEventListener(error => tilesetErrors.push(error.stack ?? error.message));
  viewer.scene.primitives.add(tileset);

  let renderedFrames = 0;
  let sampledRows: Uint8Array[] = [];
  // Chromium discards the default framebuffer after compositing, and the wake
  // tests must observe frames the tileset requested itself. With `readback=1`
  // three rows are retained at every postRender for polling outside a frame.
  const readback = query.get('readback') === '1';
  viewer.scene.postRender.addEventListener(() => {
    renderedFrames++;
    if (!readback)
      return;
    sampledRows = [0.25, 0.5, 0.75].map(row => viewer.scene.context.readPixels({
      x: Math.floor(viewer.canvas.width * 0.1),
      y: Math.floor(viewer.canvas.height * row),
      width: Math.floor(viewer.canvas.width * 0.8),
      height: 1,
    }));
  });
  function readCoverage(color: number[] = [51, 102, 170], transitionColor?: number[]) {
    if (!readback)
      throw new Error('readCoverage requires the readback=1 fixture parameter');
    if (sampledRows.length === 0)
      return [0, 0, 0];
    const difference = transitionColor?.map((channel, index) => channel - color[index]);
    const lengthSquared = difference?.reduce((sum, channel) => sum + channel * channel, 0) ?? 0;
    return sampledRows.map((pixels) => {
      let filled = 0;
      for (let pixel = 0; pixel < pixels.length; pixel += 4) {
        const progress = difference && lengthSquared
          ? Math.max(0, Math.min(1, difference.reduce((sum, channel, index) => sum + (pixels[pixel + index] - color[index]) * channel, 0) / lengthSquared))
          : 0;
        if (color.every((channel, index) => Math.abs(pixels[pixel + index] - channel - (difference?.[index] ?? 0) * progress) < 5))
          filled++;
      }
      return filled / (pixels.length / 4);
    });
  }

  const validation = {
    viewer,
    tileset,
    renderErrors,
    tilesetErrors,
    cesium: Cesium,
    readCoverage,
    readPixelSamples() {
      return sampledRows.map(pixels => [0.25, 0.5, 0.75].map((fraction) => {
        const offset = Math.floor(pixels.length / 4 * fraction) * 4;
        return Array.from(pixels.subarray(offset, offset + 4));
      }));
    },
    /** Starts counting this context's GL buffer and texture calls. */
    countGlResources: () => countGlResources(viewer.scene.context._gl),
    /** Requests one frame and resolves after its postRender. */
    nextFrame() {
      return new Promise<void>((resolve) => {
        const remove = viewer.scene.postRender.addEventListener(() => {
          remove();
          resolve();
        });
        viewer.scene.requestRender();
      });
    },
    /** True after a settled globe stays without new frames for 400 ms. */
    async idle() {
      const before = renderedFrames;
      await new Promise<void>(resolve => setTimeout(resolve, 400));
      return viewer.scene.globe.tilesLoaded && renderedFrames === before;
    },
    projectPosition(longitude: number, latitude: number, height = 0) {
      return SceneTransforms.worldToWindowCoordinates(viewer.scene, Cartesian3.fromDegrees(longitude, latitude, height));
    },
    get renderedFrames() { return renderedFrames; },
    setTopView() {
      viewer.camera.setView({
        destination: viewRectangle,
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      });
    },
  };
  window.renderValidation = validation;
  return validation;
}

declare global {
  interface Window { renderValidation: Awaited<ReturnType<typeof createValidation>> }
}
void createValidation();

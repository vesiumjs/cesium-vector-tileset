import type { FillLayerSpecification, LineLayerSpecification, StyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { TilesetPickObject } from '../packages/cesium-vector-tileset/index';
import type { GlCounters } from './fixtures/gl-counters';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { expect } from 'playwright/test';
import { fromGeojsonVt, gotoFixture, squareFeature, test } from './fixtures';

declare global {
  interface Window {
    lineFamilyGl: GlCounters;
    stopLineFamilyPixels: () => void;
    lineFamilySnapshot: Uint8Array;
    lineFamilyPixels: (color: number[] | 'outline') => { count: number; position?: { x: number; y: number }; picked?: TilesetPickObject };
    lineFamilyBuilding: () => TilesetPickObject | undefined;
  }
}

const tile = Buffer.from(fromGeojsonVt({
  ground: {
    features: [
      squareFeature(),
    ],
  },
  outlines: {
    features: [
      {
        type: 3,
        geometry: [
          [
            [512, 512],
            [3584, 512],
            [3584, 3584],
            [512, 3584],
            [512, 512],
          ],
        ],
        tags: {},
      },
    ],
  },
  buildings: {
    features: [
      {
        type: 3,
        geometry: [
          [
            [1024, 1024],
            [3072, 1024],
            [3072, 3072],
            [1024, 3072],
            [1024, 1024],
          ],
        ],
        tags: {},
      },
    ],
  },
  // Keep the family in a separate corridor. At the real CSS line width,
  // 32 full-tile casings occlude every building and fill outline in 2D.
  roads: {
    features: Array.from({ length: 8 }, (_, index) => ({
      type: 2,
      geometry: [
        Array.from({ length: 33 }, (_, step) => [step * 128, 3072 + (index + 0.5) * 128 + Math.round(Math.sin(step * Math.PI / 4) * 4)]),
      ],
      tags: {},
    })),
  },
}, { version: 2, extent: 4096 }));

test('roads, fill outlines and buildings retain paint and picking through 2D, CV and 3D handoffs and release GPU resources', async ({ page, renderUrl }, testInfo) => {
  const errors: string[] = [];
  let tileRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  const style = {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      city: {
        type: 'vector',
        tiles: [`${renderUrl}/line-family/{z}/{x}/{y}.pbf`],
        maxzoom: 14,
      },
    },
    layers: [
      {
        'id': 'ground',
        'type': 'fill',
        'source': 'city',
        'source-layer': 'ground',
        'paint': { 'fill-color': '#224455', 'fill-antialias': false },
      },
      {
        'id': 'outlines',
        'type': 'fill',
        'source': 'city',
        'source-layer': 'outlines',
        'paint': { 'fill-color': '#224455', 'fill-outline-color': '#ff8000' },
      },
      {
        'id': 'buildings',
        'type': 'fill-extrusion',
        'source': 'city',
        'source-layer': 'buildings',
        'paint': { 'fill-extrusion-color': '#0000ff', 'fill-extrusion-height': 80 },
      },
      ...([
        ['casing', '#00cc00', 24],
        ['roads', '#ffffff', 6],
      ] as Array<[string, string, number]>).map(([id, color, width]) => ({
        'id': id,
        'type': 'line',
        'source': 'city',
        'source-layer': 'roads',
        'layout': { 'line-join': 'miter', 'line-cap': 'butt' },
        'paint': { 'line-color': color, 'line-width': width },
      } satisfies LineLayerSpecification)),
    ],
  } satisfies StyleSpecification;
  await page.route('**/line-family/**', (route) => {
    const url = route.request().url();
    if (url.endsWith('.pbf')) {
      tileRequests++;
      return route.fulfill({ body: tile, contentType: 'application/x-protobuf' });
    }
    return route.fulfill({ json: style });
  });
  const query = new URLSearchParams({
    mode: '2d',
    style: `${renderUrl}/line-family/style.json`,
    picking: 'true',
  });
  await gotoFixture(page, `${renderUrl}/e2e/fixtures/render-fixture.html?${query}`);
  await expect.poll(() => page.evaluate(() => {
    const validation = window.renderValidation;
    return validation?.tileset.tilesLoaded && validation.tileset.stats().renderableTiles > 0 && validation.viewer.scene.globe.tilesLoaded;
  }), { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => {
    const { viewer, countGlResources } = window.renderValidation;
    window.lineFamilyGl = countGlResources();
    const width = viewer.canvas.width;
    const height = viewer.canvas.height;
    const x = 0;
    const y = 0;
    const rowWidth = width;
    const rows = height;
    // With preserveDrawingBuffer:false only postRender reliably owns the
    // displayed framebuffer. Picking has its own framebuffer as well.
    window.stopLineFamilyPixels = viewer.scene.postRender.addEventListener(() => {
      window.lineFamilySnapshot = viewer.scene.context.readPixels({ x, y, width: rowWidth, height: rows });
    });
    window.lineFamilyPixels = (color) => {
      const pixels = window.lineFamilySnapshot;
      if (!pixels)
        return { count: 0 };
      const matches = (column: number, row: number) => {
        const offset = (row * rowWidth + column) * 4;
        return color === 'outline'
          ? pixels[offset] > 90 && pixels[offset + 1] > 20 && pixels[offset + 1] < pixels[offset] && pixels[offset + 2] < pixels[offset + 1]
          : color.every((channel, index) => Math.abs(pixels[offset + index] - channel) < 3);
      };
      let count = 0;
      let strongest = 0;
      let position: { x: number; y: number } | undefined;
      for (let row = 2; row < rows - 2; row++) {
        for (let column = 2; column < rowWidth - 2; column++) {
          if (!matches(column, row))
            continue;
          count++;
          // Native LINES can cover a single antialiased pixel. Pick its
          // strongest actual pixel instead of requiring a solid five-pixel cross.
          const red = pixels[(row * rowWidth + column) * 4];
          if (color === 'outline'
            ? red > strongest
            : !position && matches(column, row - 1) && matches(column, row + 1)
              && matches(column - 1, row) && matches(column + 1, row)) {
            strongest = red;
            position = { x: (x + column + 0.5) * viewer.canvas.clientWidth / width, y: (height - y - row - 0.5) * viewer.canvas.clientHeight / height };
          }
        }
      }
      return { count, position, picked: position && viewer.scene.pick(position, 1, 1)?.id };
    };
    window.lineFamilyBuilding = () => {
      const pixels = window.lineFamilySnapshot;
      const blue = (column: number, row: number) => {
        const offset = (row * rowWidth + column) * 4;
        return pixels[offset + 2] > 100 && pixels[offset + 2] > pixels[offset] * 4 && pixels[offset + 2] > pixels[offset + 1] * 4;
      };
      for (let row = 2; row < rows - 2; row++) {
        for (let column = 2; column < rowWidth - 2; column++) {
          if (blue(column, row) && blue(column - 2, row) && blue(column + 2, row)
            && blue(column, row - 2) && blue(column, row + 2)) {
            const position = { x: (x + column + 0.5) * viewer.canvas.clientWidth / width, y: (height - y - row - 0.5) * viewer.canvas.clientHeight / height };
            return viewer.scene.pick(position)?.id;
          }
        }
      }
    };
    viewer.scene.requestRender();
  });
  await expect.poll(() => page.evaluate(() => window.lineFamilyPixels([255, 255, 255]).count)).toBeGreaterThan(8);
  await expect.poll(() => page.evaluate(() => window.lineFamilyPixels('outline').count)).toBeGreaterThan(8);
  const initial = await page.evaluate(() => ({
    white: window.lineFamilyPixels([255, 255, 255]),
    drill: (() => {
      const position = window.lineFamilyPixels([255, 255, 255]).position!;
      const { viewer, cesium } = window.renderValidation;
      return viewer.scene.drillPick(new cesium.Cartesian2(position.x, position.y), 10, 1, 1).map(hit => hit.id?.layerId);
    })(),
    green: window.lineFamilyPixels([0, 204, 0]),
    outlines: window.lineFamilyPixels('outline'),
    gl: { ...window.lineFamilyGl },
  }));
  assert.ok(initial.white.count > 8 && initial.green.count > 8, 'both family layers must produce visible pixels');
  assert.ok(initial.drill.includes('roads') && initial.drill.includes('casing'), 'Native drillPick must hide each replay independently and restore its features');
  assert.equal(initial.white.picked?.layerId, 'roads', 'top layer pick did not use its replay batch table');
  assert.equal(initial.green.picked?.layerId, 'casing', 'casing pick lost the base Native instance ID');
  assert.ok(initial.outlines.count > 8, 'Native fill outlines did not produce visible pixels');
  assert.equal(initial.outlines.picked?.layerId, 'outlines', 'visible Native fill outline pixel lost its fill layer pick');
  // Paint-only changes must keep every uploaded GPU buffer and texture.
  const glStable = async (message: string) => {
    const gl = await page.evaluate(() => ({ ...window.lineFamilyGl }));
    assert.deepEqual({
      createdBuffers: gl.createdBuffers - initial.gl.createdBuffers,
      deletedBuffers: gl.deletedBuffers - initial.gl.deletedBuffers,
      bufferData: gl.bufferData - initial.gl.bufferData,
      createdTextures: gl.createdTextures - initial.gl.createdTextures,
      deletedTextures: gl.deletedTextures - initial.gl.deletedTextures,
    }, {
      createdBuffers: 0,
      deletedBuffers: 0,
      bufferData: 0,
      createdTextures: 0,
      deletedTextures: 0,
    }, message);
  };
  const beforeRequests = tileRequests;
  const next = structuredClone(style);
  const roadPaint = (next.layers.find(layer => layer.id === 'roads') as LineLayerSpecification).paint!;
  roadPaint['line-color'] = '#ff0000';
  roadPaint['line-width'] = 10;
  await page.evaluate(next => window.renderValidation.tileset.setStyle(next), next);
  await expect.poll(() => page.evaluate(() => window.lineFamilyPixels([255, 0, 0]).count)).toBeGreaterThan(initial.white.count);
  await expect.poll(() => page.evaluate(() => window.renderValidation.tileset.tilesLoaded)).toBe(true);
  const painted = await page.evaluate(() => ({
    red: window.lineFamilyPixels([255, 0, 0]),
    green: window.lineFamilyPixels([0, 204, 0]),
    white: window.lineFamilyPixels([255, 255, 255]).count,
    commands: window.renderValidation.tileset.stats().submittedCommands,
    errors: window.renderValidation.renderErrors,
  }));
  assert.equal(painted.red.picked?.layerId, 'roads');
  assert.equal(painted.green.picked?.layerId, 'casing');
  assert.equal(painted.white, 0, 'old paint survived after the new frame');
  await glStable('paint replaced the uploaded family geometry');
  assert.equal(tileRequests, beforeRequests, 'paint refetched source tiles');
  const submittedCommands = () => page.evaluate(() => window.renderValidation.tileset.stats().submittedCommands);
  for (const property of ['line-width', 'line-opacity'] as const) {
    const invisible = structuredClone(next);
    (invisible.layers.find(layer => layer.id === 'roads') as LineLayerSpecification).paint![property] = 0;
    await page.evaluate(invisible => window.renderValidation.tileset.setStyle(invisible), invisible);
    await expect.poll(() => page.evaluate(() => window.lineFamilyPixels([255, 0, 0]).count)).toBe(0);
    // A zero-width or transparent layer must stop submitting draw commands.
    await expect.poll(submittedCommands, { message: `${property} zero retained Native roads commands` }).toBeLessThan(painted.commands);
    assert.ok(await page.evaluate(() => window.lineFamilyPixels([0, 204, 0]).count > 8), `${property} zero removed the visible casing`);
    await glStable(`${property} zero replaced line buffers or position textures`);
    await page.evaluate(next => window.renderValidation.tileset.setStyle(next), next);
    await expect.poll(() => page.evaluate(() => window.lineFamilyPixels([255, 0, 0]).count)).toBeGreaterThan(initial.white.count);
    assert.equal(await submittedCommands(), painted.commands, `${property} restoration did not submit Native roads commands`);
    assert.equal((await page.evaluate(() => window.lineFamilyPixels([255, 0, 0]))).picked?.layerId, 'roads', `${property} restoration lost roads picking`);
    await glStable(`${property} restoration replaced line buffers or position textures`);
  }
  assert.equal(tileRequests, beforeRequests, 'line restoration refetched source tiles');
  // Leave gaps between the dense road rows so the same framebuffer can
  // verify buildings as well as roads throughout the mode handoff.
  const separated = structuredClone(next);
  (separated.layers.find(layer => layer.id === 'casing') as LineLayerSpecification).paint!['line-width'] = 14;
  (separated.layers.find(layer => layer.id === 'roads') as LineLayerSpecification).paint!['line-width'] = 6;
  await page.evaluate(separated => window.renderValidation.tileset.setStyle(separated), separated);
  await expect.poll(() => page.evaluate(() => window.lineFamilyBuilding()?.layerId)).toBe('buildings');
  const transitions = [];
  for (const target of ['cv', '2d', '3d', '2d'] as const) {
    const samples = await page.evaluate(async (target) => {
      const { viewer, tileset } = window.renderValidation;
      const fromMode = viewer.scene.mode;
      const frames: Array<{ roads: number; casing: number; buildings: number; outlines: number }> = [];
      const stop = viewer.scene.postRender.addEventListener(() => {
        const pixels = window.lineFamilySnapshot;
        let roads = 0;
        let casing = 0;
        let buildings = 0;
        let outlines = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (pixels[offset] === 255 && pixels[offset + 1] === 0 && pixels[offset + 2] === 0)
            roads++;
          if (pixels[offset] === 0 && pixels[offset + 1] === 204 && pixels[offset + 2] === 0)
            casing++;
          if (pixels[offset + 2] > 100 && pixels[offset + 2] > pixels[offset] * 4 && pixels[offset + 2] > pixels[offset + 1] * 4)
            buildings++;
          if (pixels[offset] > 90 && pixels[offset + 1] > 20 && pixels[offset + 1] < pixels[offset] && pixels[offset + 2] < pixels[offset + 1])
            outlines++;
        }
        frames.push({ roads, casing, buildings, outlines });
      });
      const deletedBuffers = window.lineFamilyGl.deletedBuffers;
      try {
        if (target === 'cv')
          viewer.scene.morphToColumbusView(0);
        else if (target === '3d')
          viewer.scene.morphTo3D(0);
        else viewer.scene.morphTo2D(0);
        window.renderValidation.setTopView();
        const expectedMode = target === 'cv'
          ? 1
          : target === '3d'
            ? 3
            : 2;
        for (let frame = 0; frame < 600; frame++) {
          await window.renderValidation.nextFrame();
          // The replacement generation is complete once the new mode has
          // loaded and the old generation released its GPU buffers.
          if (viewer.scene.mode === expectedMode && tileset.tilesLoaded && tileset.stats().pendingPublishes === 0
            && window.lineFamilyGl.deletedBuffers > deletedBuffers) {
            return {
              frames,
              fromMode,
              mode: viewer.scene.mode,
              roads: window.lineFamilyPixels([255, 0, 0]),
              casing: window.lineFamilyPixels([0, 204, 0]),
              outlines: window.lineFamilyPixels('outline'),
              building: window.lineFamilyBuilding(),
            };
          }
        }
        throw new Error(`Scene mode did not publish and release a complete replacement generation: ${JSON.stringify({
          target,
          mode: viewer.scene.mode,
          tilesLoaded: tileset.tilesLoaded,
          stats: tileset.stats(),
          errors: window.renderValidation.renderErrors,
        })}`);
      }
      finally { stop(); }
    }, target);
    transitions.push({ ...samples, target });
  }
  const transitionPath = testInfo.outputPath('line-mode-transitions.json');
  await writeFile(transitionPath, JSON.stringify(transitions, null, 2));
  await testInfo.attach('line-mode-transitions', { path: transitionPath, contentType: 'application/json' });
  for (const { target, ...samples } of transitions) {
    assert.equal(samples.mode, target === 'cv'
      ? 1
      : target === '3d'
        ? 3
        : 2);
    assert.ok(samples.frames.length > 0 && samples.roads.count > 8 && samples.casing.count > 8, 'mode replacement did not publish visible road/casing layers');
    assert.ok(samples.frames.every(frame => frame.roads > 8 && frame.casing > 8), 'mode replacement produced an empty road/casing frame');
    assert.ok(samples.frames.every(frame => frame.buildings > 8), `${target}: mode replacement produced an empty building frame`);
    assert.ok(samples.outlines.count > 8 && samples.frames.every(frame => frame.outlines > 8), `${target}: mode replacement produced an empty Native fill outline frame`);
    assert.equal(samples.roads.picked?.layerId, 'roads');
    assert.equal(samples.casing.picked?.layerId, 'casing');
    assert.equal(samples.building?.layerId, 'buildings');
    assert.equal(samples.outlines.picked?.layerId, 'outlines', `${target}: visible Native fill outline pixel lost its fill layer pick`);
  }
  assert.deepEqual(painted.errors, []);
  assert.deepEqual(await page.evaluate(() => window.renderValidation.renderErrors), []);
  assert.deepEqual(errors, []);
  const destroyed = await page.evaluate(async () => {
    const { viewer, tileset, nextFrame } = window.renderValidation;
    window.stopLineFamilyPixels();
    const before = { ...window.lineFamilyGl };
    viewer.scene.primitives.remove(tileset);
    await nextFrame();
    return {
      buffers: window.lineFamilyGl.deletedBuffers - before.deletedBuffers,
      textures: window.lineFamilyGl.deletedTextures - before.deletedTextures,
    };
  });
  assert.ok(destroyed.buffers > 0 && destroyed.textures > 0, `Native family resources survived tileset removal: ${JSON.stringify(destroyed)}`);
});

test('surface lines after a building layer remain occluded by the globe', async ({ page, renderUrl }, testInfo) => {
  const style = {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      world: {
        type: 'geojson',
        maxzoom: 0,
        data: {
          type: 'FeatureCollection',
          features: [
            ...([-70, 40] as const).flatMap((longitude, index) => [
              ...([3, 12] as const).map((latitude, row) => ({
                type: 'Feature' as const,
                properties: {
                  side: index === 0
                    ? 'front'
                    : 'back',
                  kind: row === 0
                    ? 'solid'
                    : 'dash',
                },
                geometry: {
                  type: 'LineString' as const,
                  coordinates: [
                    [longitude - 10, latitude],
                    [longitude, latitude],
                    [longitude + 10, latitude],
                  ],
                },
              })),
              {
                type: 'Feature' as const,
                properties: {
                  side: index === 0
                    ? 'front'
                    : 'back',
                  kind: 'outline',
                },
                geometry: {
                  type: 'Polygon' as const,
                  coordinates: [
                    [
                      [longitude - 8, -18],
                      [longitude + 8, -18],
                      [longitude + 8, -8],
                      [longitude - 8, -8],
                      [longitude - 8, -18],
                    ],
                  ],
                },
              },
            ]),
            {
              type: 'Feature',
              properties: { kind: 'crossing' },
              geometry: {
                type: 'LineString',
                coordinates: [
                  [-20, 25],
                  [0, 25],
                  [30, 25],
                ],
              },
            },
          ],
        },
      },
    },
    layers: [
      {
        id: 'ground',
        type: 'background',
        paint: { 'background-color': '#224455' },
      },
      // Liberty retains its 3D paint cutoff even when no building is visible
      // at world zoom. The following surfaces consequently bypass scene depth.
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'world',
        filter: ['==', 'kind', 'building'],
        paint: { 'fill-extrusion-height': 100 },
      },
      ...(['front', 'back'] as const).flatMap(side => [
        ...(['solid', 'dash'] as const).map(kind => ({
          id: `${side}-${kind}`,
          type: 'line' as const,
          source: 'world',
          filter: [
            'all',
            ['==', 'side', side],
            ['==', 'kind', kind],
          ],
          paint: {
            'line-color': side === 'front'
              ? '#ff0000'
              : '#00ff00',
            'line-width': 8,
            ...(kind === 'dash'
              ? {
                  'line-dasharray': [2, 1],
                }
              : {}),
          },
        } satisfies LineLayerSpecification)),
        {
          id: `${side}-outline`,
          type: 'fill' as const,
          source: 'world',
          filter: [
            'all',
            ['==', 'side', side],
            ['==', 'kind', 'outline'],
          ],
          paint: {
            'fill-color': '#224455',
            'fill-outline-color': side === 'front'
              ? '#ff00ff'
              : '#00ffff',
          },
        } satisfies FillLayerSpecification,
      ]),
      {
        id: 'crossing',
        type: 'line',
        source: 'world',
        filter: ['==', 'kind', 'crossing'],
        paint: { 'line-color': '#0000ff', 'line-width': 8 },
      },
    ],
  } satisfies StyleSpecification;
  await page.route('**/globe-line-style.json', route => route.fulfill({ json: style }));
  const query = new URLSearchParams({
    center: '-70.59279,3.68351',
    cameraHeight: '17500704',
    style: `${renderUrl}/globe-line-style.json`,
  });
  await gotoFixture(page, `${renderUrl}/e2e/fixtures/render-fixture.html?${query}`);
  await expect.poll(() => page.evaluate(() => {
    const validation = window.renderValidation;
    return validation?.tileset.tilesLoaded && validation.tileset.stats().renderableTiles > 0 && validation.viewer.scene.globe.tilesLoaded;
  }), { timeout: 60_000 }).toBe(true);

  async function capture() {
    return page.evaluate(async () => {
      const { viewer } = window.renderValidation;
      let counts = {
        front: 0,
        back: 0,
        frontOutline: 0,
        backOutline: 0,
        crossing: 0,
      };
      const stop = viewer.scene.postRender.addEventListener(() => {
        counts = {
          front: 0,
          back: 0,
          frontOutline: 0,
          backOutline: 0,
          crossing: 0,
        };
        const pixels = viewer.scene.context.readPixels({ width: viewer.canvas.width, height: viewer.canvas.height });
        for (let index = 0; index < pixels.length; index += 4) {
          const red = pixels[index] > 180;
          const green = pixels[index + 1] > 180;
          const blue = pixels[index + 2] > 180;
          if (red && pixels[index + 1] < 60 && pixels[index + 2] < 60)
            counts.front++;
          if (green && pixels[index] < 60 && pixels[index + 2] < 60)
            counts.back++;
          if (red && blue && pixels[index + 1] < 60)
            counts.frontOutline++;
          if (green && blue && pixels[index] < 60)
            counts.backOutline++;
          if (blue && pixels[index] < 60 && pixels[index + 1] < 60)
            counts.crossing++;
        }
      });
      try {
        for (let frame = 0; frame < 5; frame++)
          await window.renderValidation.nextFrame();
        return counts;
      }
      finally { stop(); }
    });
  }
  const front = await capture();
  await page.screenshot({
    path: testInfo.outputPath('globe-line-front.png'),
  });
  assert.ok(front.front > 100 && front.frontOutline > 20 && front.crossing > 20, JSON.stringify(front));
  assert.equal(front.back, 0, 'back-side solid/dashed lines must contribute no pixels');
  assert.equal(front.backOutline, 0, 'back-side fill outlines must contribute no pixels');
  await page.evaluate(() => {
    const { Cartesian3 } = window.renderValidation.cesium;
    window.renderValidation.viewer.camera.setView({
      destination: Cartesian3.fromDegrees(40, 3, 17500704),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
  });
  const back = await capture();
  await page.screenshot({
    path: testInfo.outputPath('globe-line-back.png'),
  });
  await writeFile(testInfo.outputPath('globe-line-occlusion.json'), JSON.stringify({ front, back }, null, 2));
  assert.ok(back.back > 100 && back.backOutline > 20 && back.crossing > 20, JSON.stringify(back));
  assert.equal(back.front, 0, 'original front-side lines must be hidden after rotating the camera');
  assert.equal(back.frontOutline, 0, 'original front-side outlines must be hidden after rotating the camera');
  assert.deepEqual(await page.evaluate(() => window.renderValidation.renderErrors), []);
});

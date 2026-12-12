import type { CircleLayerSpecification, FillLayerSpecification, StyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { TilesetPickObject } from '../packages/cesium-vector-tileset/index';
import type { GlCounters } from './fixtures/gl-counters';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { expect } from 'playwright/test';
import { fromGeojsonVt, gotoFixture, squareFeature, test } from './fixtures';

interface BufferSample { count: number; color?: number[]; picked?: TilesetPickObject; samePick?: boolean }

declare global {
  interface Window {
    bufferPixels: Uint8Array;
    bufferSample: (channel: number) => BufferSample;
    bufferInitialPicks: Array<TilesetPickObject | undefined>;
    bufferPickPositions: Array<{ x: number; y: number }>;
    circleCoverage: () => { interior: number; edge: number };
    bufferGl: GlCounters;
  }
}

interface StrokePhase { fill: number; stroke: number; width: number }

const tile = Buffer.from(fromGeojsonVt({
  ground: {
    features: [
      squareFeature(),
    ],
  },
  parcels: {
    features: [
      {
        id: 200,
        type: 3,
        geometry: [
          [
            [768, 768],
            [2304, 768],
            [2304, 2304],
            [768, 2304],
            [768, 768],
          ],
        ],
        tags: {},
      },
    ],
  },
  points: {
    features: [
      {
        id: 300,
        type: 1,
        geometry: [
          [3072, 3072],
        ],
        tags: {},
      },
    ],
  },
}, { version: 2, extent: 4096 }));

test('3D fill and circle alpha crossings keep GPU buffers and pick identity', async ({ page, renderUrl }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const style = {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      city: {
        type: 'vector',
        tiles: [`${renderUrl}/paint-fixture/{z}/{x}/{y}.pbf`],
        maxzoom: 14,
      },
    },
    layers: [
      {
        'id': 'ground',
        'type': 'fill',
        'source': 'city',
        'source-layer': 'ground',
        'paint': { 'fill-color': '#000000', 'fill-antialias': false },
      },
      {
        'id': 'parcels',
        'type': 'fill',
        'source': 'city',
        'source-layer': 'parcels',
        'paint': { 'fill-color': '#ff0000', 'fill-antialias': false },
      },
      {
        'id': 'points',
        'type': 'circle',
        'source': 'city',
        'source-layer': 'points',
        'paint': { 'circle-color': '#00ff00', 'circle-radius': 18 },
      },
    ],
  } satisfies StyleSpecification;
  await page.route('**/paint-fixture/**', route => route.request().url().endsWith('.pbf')
    ? route.fulfill({ body: tile, contentType: 'application/x-protobuf' })
    : route.fulfill({ json: style }));
  const query = new URLSearchParams({
    mode: '3d',
    antialias: '0',
    style: `${renderUrl}/paint-fixture/style.json`,
    picking: 'true',
  });
  await gotoFixture(page, `${renderUrl}/e2e/fixtures/render-fixture.html?${query}`);
  await expect.poll(() => page.evaluate(() => !!window.renderValidation)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const validation = window.renderValidation;
    return validation && {
      loaded: validation.tileset.tilesLoaded,
      globeLoaded: validation.viewer.scene.globe.tilesLoaded,
      renderable: validation.tileset.stats().renderableTiles > 0,
      stats: validation.tileset.stats(),
      errors: validation.renderErrors,
    };
  }), { timeout: 60_000 }).toMatchObject({ loaded: true, globeLoaded: true, renderable: true });
  const before = await page.evaluate(async () => {
    const { viewer, nextFrame, countGlResources } = window.renderValidation;
    viewer.scene.postProcessStages.fxaa.enabled = false;
    window.bufferInitialPicks = [];
    window.bufferPickPositions = [];
    viewer.scene.postRender.addEventListener(() => {
      window.bufferPixels = viewer.scene.context.readPixels({ width: viewer.canvas.width, height: viewer.canvas.height });
    });
    window.bufferSample = (channel) => {
      const pixels = window.bufferPixels;
      const { canvas, scene } = viewer;
      if (!pixels)
        return { count: 0 };
      let count = 0;
      let position: { x: number; y: number } | undefined;
      let color: number[] | undefined;
      const matches = (x: number, y: number) => {
        const index = (y * canvas.width + x) * 4;
        return pixels[index + channel] > 30
          && [0, 1, 2].every(axis => axis === channel || pixels[index + axis] < pixels[index + channel] - 20);
      };
      for (let y = 32; y < canvas.height - 32; y++) {
        for (let x = 32; x < canvas.width - 32; x++) {
          if (!matches(x, y))
            continue;
          count++;
          if (!position && matches(x - 2, y) && matches(x + 2, y) && matches(x, y - 2) && matches(x, y + 2)) {
            position = { x: (x + 0.5) * canvas.clientWidth / canvas.width, y: (canvas.height - y - 0.5) * canvas.clientHeight / canvas.height };
            color = [
              ...pixels.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4),
            ];
          }
        }
      }
      const hit = position && scene.pick(position);
      const picked = hit && (hit.id ?? hit) as TilesetPickObject;
      // The first pick of each channel is the identity every paint must keep.
      if (picked && !window.bufferInitialPicks[channel]) {
        window.bufferInitialPicks[channel] = picked;
        window.bufferPickPositions[channel] = position!;
      }
      return {
        count,
        color,
        picked,
        samePick: !!picked && picked === window.bufferInitialPicks[channel],
      };
    };
    window.circleCoverage = () => {
      const pixels = window.bufferPixels;
      const { width, height } = viewer.canvas;
      let interior = 0;
      let edge = 0;
      for (let y = 32; y < height - 32; y++) {
        for (let x = 32; x < width - 32; x++) {
          const index = (y * width + x) * 4;
          if (pixels[index] > 2 || pixels[index + 2] > 2)
            continue;
          const green = pixels[index + 1];
          if (green >= 250)
            interior++;
          else if (green > 2)
            edge++;
        }
      }
      return { interior, edge };
    };
    await nextFrame();
    // Record identities and counters from the settled initial upload: every
    // later step only changes paint.
    window.bufferSample(0);
    window.bufferSample(1);
    window.bufferGl = countGlResources();
    return { ...window.bufferGl };
  });
  const samples: Array<{ alpha: number; channel: number } & BufferSample> = [];
  for (const alpha of [1, 0.5, 0, 1]) {
    (style.layers[1] as FillLayerSpecification).paint!['fill-opacity'] = alpha;
    (style.layers[2] as CircleLayerSpecification).paint!['circle-opacity'] = alpha;
    await page.evaluate(style => window.renderValidation.tileset.setStyle(style), style);
    for (const channel of [0, 1]) {
      await expect.poll(() => page.evaluate(({ channel, alpha }) => {
        const sample = window.bufferSample(channel);
        // Translucent paint must actually blend with the black ground.
        return alpha === 0
          ? sample.count === 0
          : sample.count > 100 && (alpha === 1 || sample.color![channel] < 240);
      }, { channel, alpha })).toBe(true);
      const sample = await page.evaluate(channel => window.bufferSample(channel), channel);
      samples.push({ alpha, channel, ...sample });
      if (alpha > 0) {
        assert.equal(sample.picked?.layerId, channel === 0
          ? 'parcels'
          : 'points');
        assert.ok(sample.samePick, 'paint changed the actual Native pick object');
      }
    }
    if (alpha === 1) {
      const coverage = await page.evaluate(() => window.circleCoverage());
      assert.ok(coverage.interior > 100, 'the coverage test did not render opaque circle interiors');
      assert.ok(coverage.edge > 20, 'opaque circle edges lost Native shader antialiasing coverage');
    }
  }
  const strokeSamples: Array<{ phase: StrokePhase; channel: number } & BufferSample> = [];
  for (const phase of [
    { fill: 1, stroke: 0.5, width: 4 },
    { fill: 0, stroke: 1, width: 4 },
    { fill: 1, stroke: 0, width: 0 },
    { fill: 1, stroke: 1, width: 4 },
  ]) {
    Object.assign((style.layers[2] as CircleLayerSpecification).paint!, {
      'circle-opacity': phase.fill,
      'circle-stroke-color': '#0000ff',
      'circle-stroke-opacity': phase.stroke,
      'circle-stroke-width': phase.width,
    });
    await page.evaluate(style => window.renderValidation.tileset.setStyle(style), style);
    for (const channel of [1, 2]) {
      const visible = channel === 1
        ? phase.fill > 0
        : phase.stroke > 0 && phase.width > 0;
      const translucent = channel === 2 && phase.stroke === 0.5;
      await expect.poll(() => page.evaluate(({ channel, visible, translucent }) => {
        const sample = window.bufferSample(channel);
        return visible
          ? sample.count > 30 && (!translucent || sample.color![channel] < 240)
          : sample.count === 0;
      }, { channel, visible, translucent })).toBe(true);
      const sample = await page.evaluate(channel => window.bufferSample(channel), channel);
      if (visible) {
        assert.equal(sample.picked?.layerId, 'points');
        if (channel === 1)
          assert.ok(sample.samePick, 'stroke paint changed the actual Native pick object');
      }
      strokeSamples.push({ phase, channel, ...sample });
    }
  }
  const painted = await page.evaluate(() => ({ ...window.bufferGl }));
  // Paint updates existing vertex attributes in place; a reallocation or new
  // buffer means the collection rebuilt geometry for a paint-only change.
  assert.equal(painted.createdBuffers - before.createdBuffers, 0, 'paint created new GPU buffers');
  assert.equal(painted.bufferData - before.bufferData, 0, 'paint reallocated an existing GPU buffer');
  assert.equal(painted.deletedBuffers - before.deletedBuffers, 0, 'paint released uploaded GPU buffers');
  assert.ok(painted.bufferSubData > before.bufferSubData, 'the test did not observe actual GPU paint uploads');
  const removed = await page.evaluate(async () => {
    const { viewer, tileset, renderErrors, nextFrame } = window.renderValidation;
    viewer.scene.primitives.remove(tileset);
    await nextFrame();
    return {
      deletedBuffers: window.bufferGl.deletedBuffers,
      picks: window.bufferPickPositions.map(position => viewer.scene.pick(position)),
      renderErrors,
    };
  });
  assert.ok(removed.deletedBuffers > painted.deletedBuffers, 'removing the tileset did not release its GPU buffers');
  assert.ok(removed.picks.length > 0 && removed.picks.every(pick => pick === undefined), 'removed features remained pickable');
  assert.deepEqual(removed.renderErrors, []);
  assert.deepEqual(errors, []);
  const output = testInfo.outputPath('buffer-paint.json');
  await writeFile(output, JSON.stringify({
    before,
    samples,
    strokeSamples,
    painted,
    removed: removed.deletedBuffers,
  }, null, 2));
  await testInfo.attach('buffer-paint', { path: output, contentType: 'application/json' });
});

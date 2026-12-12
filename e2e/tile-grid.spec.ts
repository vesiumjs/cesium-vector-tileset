import type { StyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { expect } from 'playwright/test';
import { gotoFixture, test } from './fixtures';

// Guards placement in a non-Mercator tile grid against the screen, which unit
// tests of the conversion functions did not catch: before PR #19, EPSG:4326
// tiles touching a pole sheared into triangles in 2D, because each vertex at
// ±90° lost its longitude when Cesium projected it to the flat map; circles
// exactly on a pole collapsed onto longitude 0 the same way.

const CELL = 30;

/** 30° checkerboard over the whole globe; `odd` alternates between neighbours. */
const checkerboard = {
  type: 'FeatureCollection',
  features: Array.from({ length: 360 / CELL * 180 / CELL }, (_, index) => {
    const column = index % (360 / CELL);
    const row = Math.floor(index / (360 / CELL));
    const west = -180 + column * CELL;
    const south = -90 + row * CELL;
    return {
      type: 'Feature',
      properties: { odd: (column + row) % 2 },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [west, south],
            [west + CELL, south],
            [west + CELL, south + CELL],
            [west, south + CELL],
            [west, south],
          ],
        ],
      },
    };
  }),
} satisfies GeoJSON.FeatureCollection;

/** Circles exactly on the north pole, each at its own longitude. */
const POLE_LONGITUDES = [-105, 75];
const poles = {
  type: 'FeatureCollection',
  features: POLE_LONGITUDES.map(lng => ({
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Point',
      coordinates: [lng, 90],
    },
  })),
} satisfies GeoJSON.FeatureCollection;

const style = {
  version: 8,
  projection: { type: 'EPSG:4326' },
  transition: { duration: 0, delay: 0 },
  sources: {
    // Inline data: the only request is the style itself.
    checkerboard: { type: 'geojson', data: checkerboard },
    poles: { type: 'geojson', data: poles },
  },
  layers: [
    {
      id: 'checkerboard',
      type: 'fill',
      source: 'checkerboard',
      paint: {
        'fill-antialias': false,
        'fill-color': [
          'match',
          ['get', 'odd'],
          1,
          '#ff0000',
          '#0000ff',
        ],
      },
    },
    {
      id: 'poles',
      type: 'circle',
      source: 'poles',
      paint: { 'circle-color': '#00ff00', 'circle-radius': 10 },
    },
  ],
} satisfies StyleSpecification;

const views = [
  // A hemisphere from above, its centre on a cell corner.
  {
    mode: '3d',
    mapProjection: 'mercator',
    center: '0,20',
    cameraHeight: '20000000',
  },
  // The whole plate carrée, the poles as the top and bottom map edges.
  {
    mode: '2d',
    mapProjection: 'geographic',
    center: '0,0',
    scale: String(360 / 0.075),
  },
] as const;

for (const view of views) {
  test(`EPSG:4326 checkerboard and pole circles land at their positions in ${view.mode}`, async ({ page, renderUrl }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/grid-fixture/style.json', route => route.fulfill({ json: style }));
    const { mode, mapProjection, center, ...camera } = view;
    const query = new URLSearchParams({
      mode,
      mapProjection,
      center,
      ...camera,
      antialias: '0',
      style: `${renderUrl}/grid-fixture/style.json`,
    });
    await gotoFixture(page, `${renderUrl}/e2e/fixtures/render-fixture.html?${query}`);
    await expect.poll(() => page.evaluate(() => !!window.renderValidation)).toBe(true);
    await expect.poll(() => page.evaluate(async () => {
      const { tileset, renderErrors, tilesetErrors, idle } = window.renderValidation;
      return {
        loaded: tileset.tilesLoaded,
        renderable: tileset.stats().renderableTiles > 0,
        idle: await idle(),
        errors: [
          ...renderErrors,
          ...tilesetErrors,
        ],
      };
    }), { timeout: 60_000 }).toMatchObject({
      loaded: true,
      renderable: true,
      idle: true,
      errors: [],
    });

    // Cell centres in every row, the polar rows included, and points just
    // south of each pole circle, read back from one rendered frame.
    const cells: Array<{ lng: number; lat: number; expected: 'red' | 'blue' | 'green' }> = [];
    for (let lng = -180 + CELL / 2; lng < 180; lng += CELL) {
      for (let lat = -90 + CELL / 2; lat < 90; lat += CELL) {
        const odd = (Math.floor((lng + 180) / CELL) + Math.floor((lat + 90) / CELL)) % 2;
        cells.push({
          lng,
          lat,
          expected: odd ? 'red' : 'blue',
        });
      }
    }
    if (mode === '2d') {
      for (const lng of POLE_LONGITUDES)
        cells.push({ lng, lat: 88, expected: 'green' });
    }
    const samples = await page.evaluate(async (cells) => {
      const { viewer, projectPosition, cesium } = window.renderValidation;
      viewer.scene.postProcessStages.fxaa.enabled = false;
      const { canvas, scene } = viewer;
      const center = cesium.Cartesian3.normalize(scene.camera.positionWC, new cesium.Cartesian3());
      const visible = cells.flatMap((cell) => {
        // In 3D only the front of the globe, away from its limb, is sampled.
        if (scene.mode === cesium.SceneMode.SCENE3D) {
          const normal = cesium.Cartesian3.normalize(cesium.Cartesian3.fromDegrees(cell.lng, cell.lat), new cesium.Cartesian3());
          if (cesium.Cartesian3.dot(normal, center) < 0.5)
            return [];
        }
        const position = projectPosition(cell.lng, cell.lat);
        if (!position || position.x < 8 || position.y < 8 || position.x > canvas.clientWidth - 8 || position.y > canvas.clientHeight - 8)
          return [];
        return [
          { ...cell, x: position.x, y: position.y },
        ];
      });
      const pixels = await new Promise<Uint8Array>((resolve) => {
        const remove = scene.postRender.addEventListener(() => {
          remove();
          resolve(scene.context.readPixels({ width: canvas.width, height: canvas.height }));
        });
        scene.requestRender();
      });
      return visible.map((cell) => {
        const x = Math.floor(cell.x * canvas.width / canvas.clientWidth);
        const y = canvas.height - 1 - Math.floor(cell.y * canvas.height / canvas.clientHeight);
        const index = (y * canvas.width + x) * 4;
        const [red, green, blue] = pixels.slice(index, index + 3);
        const color = red > 200 && green < 50 && blue < 50
          ? 'red'
          : blue > 200 && red < 50 && green < 50
            ? 'blue'
            : green > 200 && red < 50 && blue < 50
              ? 'green'
              : `rgb(${red},${green},${blue})`;
        return { ...cell, color };
      });
    }, cells);
    const json = testInfo.outputPath(`tile-grid-${mode}.json`);
    await writeFile(json, JSON.stringify(samples, null, 2));
    await testInfo.attach(`tile-grid-${mode}`, { path: json, contentType: 'application/json' });
    const screenshot = testInfo.outputPath(`tile-grid-${mode}.png`);
    await page.screenshot({ path: screenshot });
    await testInfo.attach(`tile-grid-${mode}`, { path: screenshot, contentType: 'image/png' });

    assert.deepEqual(errors, []);
    // Every row of the 3D hemisphere and the whole 2D map must be sampled,
    // so the polar rows that sheared are part of the check.
    const rows = new Set(samples.filter(sample => sample.expected !== 'green').map(sample => sample.lat));
    assert.equal(rows.size, mode === '2d'
      ? 180 / CELL
      : 4, `sampled rows: ${[...rows].join(', ')}`);
    if (mode === '2d')
      assert.equal(samples.filter(sample => sample.expected === 'green').length, POLE_LONGITUDES.length);
    const misplaced = samples.filter(sample => sample.color !== sample.expected);
    assert.deepEqual(misplaced, []);
  });
}

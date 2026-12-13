import type { GeoJSONVTTile } from '@maplibre/geojson-vt';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fromGeojsonVt as encodeTile } from '@maplibre/vt-pbf';
import { test as base } from 'playwright/test';
import { createServer } from 'vite';

export { GeoJSONVT } from '@maplibre/geojson-vt';
// geojson-vt's tile type intersects pre-transform and integer geometries.
// The encoder consumes the transformed geometry below, also used by fixtures.
export const fromGeojsonVt = encodeTile as (
  layers: Record<string, GeoJSONVTTile | { features: Array<{
    type: number;
    geometry: number[][] | number[][][];
    tags?: Record<string, unknown>;
    id?: string | number;
  }>; }>,
  options?: { extent?: number; version?: number },
) => Uint8Array;

/** Square fill covering a whole tile, the common MVT feature of render fixtures. */
export function squareFeature(extent = 4096, tags: Record<string, unknown> = {}) {
  return {
    type: 3,
    geometry: [
      [
        [0, 0],
        [extent, 0],
        [extent, extent],
        [0, extent],
        [0, 0],
      ],
    ],
    tags,
  };
}

const softwareRenderer = /swiftshader|llvmpipe|lavapipe|software/i;

/** Hardware-only oracle comparisons reject software rasterizers explicitly. */
export function assertHardwareGpu(gpu: Record<string, string>) {
  for (const renderer of Object.values(gpu))
    assert.ok(!softwareRenderer.test(renderer), `Hardware comparison ran on a software renderer: ${renderer}`);
}

export interface WorkerFixtures { renderUrl: string; cesiumBuild: 'source' | 'production' }

export const test = base.extend<object, WorkerFixtures>({
  // Chromium aborts in-flight requests with net::ERR_NETWORK_CHANGED whenever
  // a host network interface changes (seen on WSL and VPN hosts), loopback
  // included. A dev-server page imports a few hundred source modules, and one
  // aborted import fails the page for good. Node fetches the responses of the
  // local test servers instead, off Chromium's network stack. Page routes run
  // first; they reach this one through `route.fallback()`.
  context: async ({ context }, use) => {
    await context.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fetch().then(
      response => route.fulfill({ response }),
      // The page or context may already be gone; there is nothing to abort then.
      () => route.abort().catch(() => {}),
    ));
    await use(context);
  },
  // The hardware project renders through Cesium's production build, which
  // its oracle comparisons were qualified against.
  cesiumBuild: [
    'source',
    { option: true, scope: 'worker' },
  ],
  renderUrl: [
    async ({ cesiumBuild }, use, workerInfo) => {
      if (process.env.RENDER_URL) {
        await use(process.env.RENDER_URL);
        return;
      }
      const server = await createServer({
        resolve: {
          alias: cesiumBuild === 'production'
            ? [
                {
                  find: /^cesium$/,
                  replacement: path.join(path.dirname(createRequire(import.meta.url).resolve('cesium/package.json')), 'Build/Cesium/index.js'),
                },
              ]
            : [],
        },
        // A stable directory per worker slot and build keeps optimized deps
        // across worker restarts instead of rebundling them for every test.
        cacheDir: path.resolve('node_modules/.cache/playwright/vite', `${cesiumBuild}-${workerInfo.parallelIndex}`),
        optimizeDeps: {
          entries: [
            'index.html',
            'packages/cesium-vector-tileset/src/worker/tile.worker.ts',
            'e2e/fixtures/*.html',
          ],
        },
        server: { host: '127.0.0.1', port: 0, hmr: false },
      });
      try {
        await server.listen();
        const address = server.httpServer?.address();
        if (!address || typeof address === 'string')
          throw new Error('E2E render server did not expose a TCP address');
        await use(`http://127.0.0.1:${address.port}${server.config.base.replace(/\/$/, '')}`);
      }
      finally {
        await server.close();
      }
    },
    { scope: 'worker' },
  ],
});

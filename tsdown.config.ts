import type { Plugin } from 'rolldown';
import type { UserConfig } from 'tsdown';
import { fileURLToPath } from 'node:url';
import { replacePlugin } from 'rolldown/plugins';
import { defineConfig } from 'tsdown';
import { writeThirdPartyNotices } from './packages/cesium-vector-tileset/build/write-third-party-notices.ts';

const packageDirectory = fileURLToPath(new URL('./packages/cesium-vector-tileset', import.meta.url));

// Workers bundle every import. Fail the build when worker-reachable code pulls
// in main-thread Cesium (rendering, widgets, scene graph) or the URL parser that
// only the main-thread request scheduler needs. PrimitivePipeline is the one
// Scene module the geometry worker runs.
const mainThreadOnly = /[\\/]@cesium[\\/]engine[\\/]Source[\\/](?:Renderer|Widget|DataSources|Scene[\\/](?!PrimitivePipeline\.js))|[\\/]urijs[\\/]/;
const workerImportGuard: Plugin = {
  name: 'worker-import-guard',
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type !== 'chunk')
        continue;
      const leaked = output.moduleIds.filter(id => mainThreadOnly.test(id));
      if (leaked.length)
        this.error(`Worker chunk ${output.fileName} bundles main-thread modules:\n${leaked.join('\n')}`);
    }
  },
};

export default defineConfig([false, true].flatMap<UserConfig>((minify) => {
  const extension = minify ? '.min.mjs' : '.mjs';
  const output = {
    cwd: packageDirectory,
    platform: 'browser' as const,
    minify,
    outExtensions: () => ({ js: extension }),
  };
  return [
    {
      ...output,
      entry: 'index.ts',
      dts: !minify,
      tsconfig: '../../tsconfig.build.json',
      hooks: minify
        ? undefined
        : { 'build:done': writeThirdPartyNotices },
      deps: {
        alwaysBundle: [/^(?!cesium(?:\/|$))/],
        dts: { alwaysBundle: [] },
      },
      // Vite consumes the source URL; published modules load the bundled worker.
      plugins: [
        {
          name: 'geometry-worker-url',
          resolveId(id) {
            if (id.endsWith('/geometry.worker.ts?worker&url'))
              return '\0geometry-worker-url';
          },
          load(id) {
            if (id === '\0geometry-worker-url')
              return `export default new URL('./geometry-worker${extension}', import.meta.url).href;`;
          },
        },
        replacePlugin({ './tile.worker.ts': `./worker${extension}` }, {
          delimiters: ['', ''],
        }),
      ],
    },
    {
      ...output,
      entry: {
        'worker': 'src/worker/tile.worker.ts',
        'geometry-worker': 'src/worker/geometry.worker.ts',
      },
      dts: false,
      // Workers cannot inherit the document's import map.
      deps: {
        alwaysBundle: [/.*/],
      },
      plugins: [workerImportGuard],
    },
  ];
}));

import type { WorkerFixtures } from './e2e/fixtures';
import process from 'node:process';
import { defineConfig } from 'playwright/test';

// `E2E_GPU=hardware` renders through the host GPU and adds the `hardware`
// project: oracle comparisons tagged `@hardware` against actual MapLibre,
// which software rasterizers cannot qualify. The default run excludes them.
const hardware = process.env.E2E_GPU === 'hardware';
const args = hardware
  ? [
      '--enable-gpu',
      '--use-angle=vulkan',
      '--enable-features=Vulkan',
      '--disable-vulkan-surface',
    ]
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export default defineConfig<object, WorkerFixtures>({
  testDir: './e2e',
  outputDir: './node_modules/.cache/playwright/test-results',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    [
      'html',
      { open: 'never', outputFolder: './node_modules/.cache/playwright/report' },
    ],
  ],
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 720 },
    launchOptions: { args },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'default', grepInvert: /@hardware/ },
    ...(hardware
      ? [
          {
            name: 'hardware',
            grep: /@hardware/,
            use: { cesiumBuild: 'production' as const },
          },
        ]
      : []),
  ],
});

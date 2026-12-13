import type { Page, TestInfo } from 'playwright/test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { expect } from 'playwright/test';
import { test } from './fixtures';

test.use({ deviceScaleFactor: 1 });

async function save(testInfo: TestInfo, page: Page, capture: unknown) {
  const path = testInfo.outputPath('symbol-terrain.json');
  await writeFile(path, JSON.stringify(capture, null, 2));
  await testInfo.attach('symbol-terrain', { path, contentType: 'application/json' });
  const png = testInfo.outputPath('symbol-terrain.png');
  await page.screenshot({ path: png });
  await testInfo.attach('symbol-terrain', { path: png, contentType: 'image/png' });
}

// Terrain heights flow from Cesium's drawn mesh through CPU sampling, the
// symbol height stream and the vertex shader's raise and depth test. Each
// link depends on Cesium internals (quadtree, terrain mesh encoding, globe
// depth copy) that unit tests cannot render, so this one scene guards them.
for (const scheme of ['geographic', 'mercator']) {
  test(`icons stand on the drawn terrain and hide behind a hill (${scheme})`, async ({ page, renderUrl }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${renderUrl}/e2e/fixtures/symbol-terrain-fixture.html?${scheme}`);
    await expect.poll(() => page.evaluate(() => window.symbolTerrain?.ready()), { timeout: 90_000 }).toBe(true);
    const capture = await page.evaluate(() => window.symbolTerrain.capture());
    await save(testInfo, page, capture);
    assert.deepEqual(errors, []);
    assert.deepEqual(capture.errors, []);
    for (const surface of capture.surfaces.slice(0, 2)) {
      assert.ok(surface.ground! > 1500 && surface.channel > 160 && surface.picked, JSON.stringify(surface));
    }
    const [, , blocked, park] = capture.surfaces;
    assert.ok(blocked.channel < 64 && !blocked.picked, JSON.stringify(blocked));
    // Half-transparent green over black must not turn fully saturated.
    assert.ok(Math.abs(park.channel - 128) <= 2 && park.picked, JSON.stringify(park));
    const [summit, behind, raised] = capture.points;
    for (const point of capture.points) {
      assert.ok(point.ground !== undefined && point.symbol && point.expected, `${point.id}: drawn terrain, symbol and projection`);
      assert.ok(Math.abs(point.symbol.height - point.ground - (point.id === 'raised'
        ? 3000
        : 0)) < 1, `${point.id}: height ${point.symbol.height} on ground ${point.ground}`);
      // Collision keeps every symbol; only the terrain depth test may hide one.
      assert.equal(point.symbol.opacity, 1, `${point.id}: placed`);
    }
    assert.ok(summit.ground! > 1900);
    assert.ok(summit.ellipsoid && summit.ellipsoid.y - summit.expected!.y > 100, 'the summit draws far above its ellipsoid position');
    for (const point of [summit, raised]) {
      // Both 16px squares lie beyond the visible hill face. Perspective
      // shrinks them, using the ellipsoid horizon would inflate them to 64px.
      assert.ok(point.pixels!.count >= 10 ** 2 && point.pixels!.count <= 16 ** 2 && point.pixels!.center, `${point.id}: terrain-relative icon size`);
      assert.ok(Math.hypot(point.pixels!.center.x - point.expected!.x, point.pixels!.center.y - point.expected!.y) < 1.5, `${point.id}: icon at the terrain position`);
    }
    assert.equal(behind.pixels!.count, 0, 'the hill hides the icon behind it');
  });
}

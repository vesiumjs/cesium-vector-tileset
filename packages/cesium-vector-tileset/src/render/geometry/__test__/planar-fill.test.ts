import type { TilePoint } from '../surface-subdivision';
import earcut from 'earcut';
import { describe, expect, it } from 'vitest';
import { clipPlanarFill } from '../planar-fill';

function meshArea(mesh: ReturnType<typeof clipPlanarFill>) {
  let total = 0;
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const [a, b, c] = mesh.indices.slice(index, index + 3).map(vertex => mesh.points[vertex]);
    total += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  return total;
}

function meshContains(mesh: ReturnType<typeof clipPlanarFill>, point: TilePoint) {
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const triangle = mesh.indices.slice(index, index + 3).map(vertex => mesh.points[vertex]);
    const crosses = triangle.map((from, side) => {
      const to = triangle[(side + 1) % 3];
      return (to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0]);
    });
    if (crosses.every(value => value >= 0) || crosses.every(value => value <= 0))
      return true;
  }
  return false;
}

function clip(points: TilePoint[], holes: number[] = []) {
  return clipPlanarFill(points, earcut(points.flat(), holes));
}

describe('clipped planar fill boundary', () => {
  it('renders the actual Shanghai fill whose thin clipped source triangle collapses under integer rounding', () => {
    const points: TilePoint[] = [
      [332, 4],
      [360, 26],
      [364, 56],
      [350, 88],
      [298, 122],
      [196, 82],
      [204, 56],
      [188, 46],
      [176, 8],
      [220, -14],
      [196, -32],
      [200, -46],
      [228, -38],
      [206, -50],
      [212, -60],
      [196, -84],
      [214, -76],
      [212, -92],
      [226, -94],
      [232, -52],
      [240, -100],
      [258, -100],
      [260, -62],
      [246, -52],
      [258, -56],
      [274, -38],
      [266, -8],
      [286, -2],
      [264, 32],
      [300, 26],
      [316, -12],
      [356, -38],
      [362, -20],
      [336, -10],
      [346, -4],
      [332, 4],
    ];
    const triangles = [
      [0, 2, 1],
      [0, 3, 2],
      [0, 4, 3],
      [4, 6, 5],
      [6, 8, 7],
      [6, 9, 8],
      [9, 11, 10],
      [9, 12, 11],
      [12, 14, 13],
      [12, 15, 14],
      [12, 16, 15],
      [12, 17, 16],
      [12, 18, 17],
      [12, 19, 18],
      [19, 21, 20],
      [19, 22, 21],
      [19, 23, 22],
      [23, 25, 24],
      [23, 26, 25],
      [26, 28, 27],
      [29, 31, 30],
      [31, 33, 32],
      [33, 0, 34],
      [33, 4, 0],
      [4, 9, 6],
      [4, 12, 9],
      [4, 19, 12],
      [19, 26, 23],
      [19, 28, 26],
      [29, 33, 31],
      [29, 4, 33],
      [4, 28, 19],
      [4, 29, 28],
    ].flat();
    const mesh = clipPlanarFill(points, triangles);
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(meshContains(mesh, [280, 80])).toBe(true);
    expect(meshContains(mesh, [280, 10])).toBe(false);
    expect(meshArea(mesh)).toBeCloseTo(15970.978328173374, 8);
    expect(mesh.points.every(([x, y]) => x >= 0 && x <= 8192 && y >= 0 && y <= 8192)).toBe(true);
  });

  it('shares fractional crossings exactly across reversed source edges and duplicated chunk vertices', () => {
    // Actual Shanghai crossings 251.724... and 251.809... must stay
    // distinct: integer rounding reverses the thin clipped face.
    const points: TilePoint[] = [
      [298, 122],
      [264, 32],
      [232, -52],
      [300, 26],
    ];
    const triangles = [0, 1, 2, 0, 3, 1];
    const source = clipPlanarFill(points, triangles);
    const reversed = clipPlanarFill(points, [2, 1, 0, 1, 3, 0]);
    const chunkPoints = triangles.map(vertex => points[vertex]);
    const chunks = clipPlanarFill(chunkPoints, [0, 1, 2, 3, 4, 5]);
    for (const mesh of [source, reversed, chunks]) {
      expect(meshContains(mesh, [280, 60])).toBe(true);
      expect(meshContains(mesh, [240, 30])).toBe(false);
      expect(meshArea(mesh)).toBeCloseTo(1731.7799671592784, 8);
      expect(mesh.points.filter(point => point[1] === 0).map(point => point[0]).sort((a, b) => a - b)).toEqual([251.72413793103448, 251.8095238095238]);
    }
  });

  it('does not create boundary edges for outside faces that only touch a tile corner or edge', () => {
    const mesh = clipPlanarFill([
      [-10, 0],
      [0, 0],
      [0, -10],
      [-20, 0],
      [0, 0],
      [0, -20],
      [-10, 200],
      [0, 100],
      [0, 300],
    ], [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(mesh.indices).toEqual([]);
    expect(mesh.points).toEqual([]);
  });

  it('preserves a hole wholly inside the clipped outer ring', () => {
    const mesh = clip([
      [-100, -100],
      [9000, -100],
      [9000, 9000],
      [-100, 9000],
      [1000, 1000],
      [1000, 3000],
      [3000, 3000],
      [3000, 1000],
    ], [4]);
    expect(meshArea(mesh)).toBe(8192 ** 2 - 2000 ** 2);
    expect(meshContains(mesh, [2000, 2000])).toBe(false);
    expect(meshContains(mesh, [4000, 2000])).toBe(true);
  });

  it('opens a hole crossing the tile boundary without filling the notch', () => {
    const mesh = clip([
      [-1000, -1000],
      [9000, -1000],
      [9000, 9000],
      [-1000, 9000],
      [-500, 1000],
      [-500, 3000],
      [3000, 3000],
      [3000, 1000],
    ], [4]);
    expect(meshArea(mesh)).toBe(8192 ** 2 - 3000 * 2000);
    expect(meshContains(mesh, [1000, 2000])).toBe(false);
    expect(meshContains(mesh, [4000, 2000])).toBe(true);
  });

  it('keeps disconnected pieces of a concave polygon separate', () => {
    const mesh = clip([
      [-200, 1000],
      [2000, 1000],
      [2000, 2000],
      [-100, 2000],
      [-100, 5000],
      [2000, 5000],
      [2000, 6000],
      [-200, 6000],
    ]);
    expect(meshArea(mesh)).toBe(4000000);
    expect(meshContains(mesh, [1000, 1500])).toBe(true);
    expect(meshContains(mesh, [1000, 5500])).toBe(true);
    expect(meshContains(mesh, [1000, 3500])).toBe(false);
  });

  it('rejoins duplicated triangle vertices from two chunks of one polygon', () => {
    const points: TilePoint[] = [
      [-2048, 2987],
      [-2048, -2048],
      [10240, -2048],
      [10240, 2987],
      [-2048, 2987],
    ];
    const triangles = earcut(points.flat());
    const chunkPoints = triangles.map(vertex => points[vertex]);
    const mesh = clipPlanarFill(chunkPoints, chunkPoints.map((_point, index) => index));
    expect(meshArea(mesh)).toBe(8192 * 2987);
    for (const edge of [0, 8192])
      expect(mesh.points.filter(point => point[0] === edge).map(point => point[1]).sort((a, b) => a - b)).toEqual([0, 2987]);
    // The same chunk data processed independently preserves artificial cuts,
    // demonstrating why explicit polygon lineage is required at the caller.
    const separate = [0, 3].map(start => clipPlanarFill(chunkPoints.slice(start, start + 3), [0, 1, 2]));
    expect(separate.flatMap(part => part.points.filter(point => point[0] === 8192))).toHaveLength(4);
  });

  it('keeps components that touch at one vertex from bridging empty space', () => {
    const points: TilePoint[] = [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
      [1000, 1000],
      [2000, 1000],
      [2000, 2000],
      [1000, 2000],
    ];
    const mesh = clipPlanarFill(points, [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    expect(meshArea(mesh)).toBe(2000000);
    expect(meshContains(mesh, [500, 1500])).toBe(false);
    expect(meshContains(mesh, [1500, 500])).toBe(false);
  });

  it('preserves a hole tangent to the tile boundary at a single vertex', () => {
    const mesh = clip([
      [-100, -100],
      [9000, -100],
      [9000, 9000],
      [-100, 9000],
      [0, 2000],
      [1000, 3000],
      [2000, 2000],
      [1000, 1000],
    ], [4]);
    expect(meshArea(mesh)).toBe(8192 ** 2 - 2000000);
    expect(meshContains(mesh, [1000, 2000])).toBe(false);
    expect(meshContains(mesh, [3000, 2000])).toBe(true);
  });
  it('renders the actual Mont Blanc fill whose hole touches its clipped outer ring at a vertex', () => {
    // A draped Liberty landcover polygon near Chamonix: the hole's first
    // traced vertex is also an outer-ring vertex, where a crossing test
    // cannot tell inside from outside.
    const points: TilePoint[] = [
      [-58, 7692],
      [-48, 7680],
      [2, 7680],
      [34, 7656],
      [26, 7648],
      [52, 7658],
      [48, 7660],
      [68, 7664],
      [116, 7666],
      [126, 7654],
      [148, 7666],
      [150, 7690],
      [204, 7660],
      [200, 7690],
      [152, 7744],
      [136, 7792],
      [78, 7790],
      [66, 7772],
      [64, 7776],
      [12, 7766],
      [0, 7746],
      [10, 7716],
      [-14, 7720],
      [-8, 7742],
      [-22, 7744],
      [-50, 7706],
      [-32, 7736],
      [-50, 7748],
      [-26, 7748],
      [-26, 7784],
      [-78, 7816],
      [-86, 7800],
      [-72, 7760],
      [-88, 7730],
      [-84, 7706],
      [-62, 7688],
      [-58, 7692],
      [68, 7664],
      [76, 7756],
      [74, 7762],
      [80, 7750],
      [68, 7664],
    ];
    const triangles = [
      6,
      38,
      37,
      6,
      39,
      38,
      40,
      8,
      7,
      40,
      9,
      8,
      40,
      10,
      9,
      40,
      11,
      10,
      40,
      12,
      11,
      40,
      13,
      12,
      40,
      14,
      13,
      40,
      15,
      14,
      40,
      16,
      15,
      17,
      19,
      18,
      17,
      20,
      19,
      17,
      21,
      20,
      22,
      24,
      23,
      22,
      25,
      24,
      25,
      27,
      26,
      27,
      29,
      28,
      27,
      30,
      29,
      27,
      31,
      30,
      27,
      32,
      31,
      27,
      33,
      32,
      27,
      34,
      33,
      27,
      35,
      34,
      27,
      0,
      35,
      0,
      2,
      1,
      3,
      5,
      4,
      3,
      6,
      5,
      3,
      39,
      6,
      39,
      16,
      40,
      39,
      17,
      16,
      39,
      21,
      17,
      21,
      25,
      22,
      25,
      0,
      27,
      25,
      2,
      0,
      2,
      39,
      3,
      2,
      21,
      39,
      2,
      25,
      21,
    ];
    const mesh = clipPlanarFill(points, triangles);
    // Clipping each source triangle alone involves no ring tracing or hole
    // ownership, so its total is the coverage the traced mesh must keep.
    const separate = triangles.reduce((sum, _vertex, index) => index % 3
      ? sum
      : sum + meshArea(clipPlanarFill(triangles.slice(index, index + 3).map(vertex => points[vertex]), [0, 1, 2])), 0);
    expect(mesh.polygons.map(polygon => polygon.holes.length)).toEqual([1]);
    expect(meshArea(mesh)).toBeCloseTo(separate, 6);
    expect(meshContains(mesh, [75, 7740])).toBe(false);
  });
});

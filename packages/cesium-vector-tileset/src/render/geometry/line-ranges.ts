import type { Geometry, GeometryAttribute } from 'cesium';

// Triangle-aligned runs in Native's final index order. A run can start inside
// a feature, so every referenced centre (including shared joins) contributes.
export const LINE_RANGE_SIZE = 192;

export interface LineRanges {
  count: number;
  spheres: Float64Array;
}

// Replayed layers share the index buffer but have independent paint/visibility.
export const lineRanges = new WeakMap<object, LineRanges>();

export function compileLineRanges(geometry: Geometry, records: Float32Array): LineRanges | undefined {
  const indices = geometry.indices;
  if (!indices || indices.length < LINE_RANGE_SIZE * 2)
    return undefined;
  const ids = (geometry.attributes as Geometry['attributes'] & { a_lineRecord: GeometryAttribute }).a_lineRecord.values;
  const spheres = new Float64Array(4 * Math.ceil(indices.length / LINE_RANGE_SIZE));
  for (let start = 0, k = 0; start < indices.length; start += LINE_RANGE_SIZE, k += 4) {
    const end = Math.min(indices.length, start + LINE_RANGE_SIZE);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let last = -1;
    for (let i = start; i < end; i++) {
      const id = ids[indices[i]];
      if (id === last)
        continue;
      last = id;
      const j = id * 12;
      const x = records[j] * 65536 + records[j + 3];
      const y = records[j + 1] * 65536 + records[j + 4];
      const z = records[j + 2] * 65536 + records[j + 5];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }
    spheres[k] = (minX + maxX) / 2;
    spheres[k + 1] = (minY + maxY) / 2;
    spheres[k + 2] = (minZ + maxZ) / 2;
    spheres[k + 3] = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2;
  }
  return { count: indices.length, spheres };
}

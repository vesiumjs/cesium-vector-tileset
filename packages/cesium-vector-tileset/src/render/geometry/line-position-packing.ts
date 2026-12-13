import type { LineRanges } from './line-ranges';

export interface LinePositionRecords {
  spatial: Float32Array;
  planar?: Float32Array;
}

export interface PreparedLinePositionTexture {
  ranges?: Array<LineRanges | undefined>;
  /** Start of the planar track in RGBA texels, or zero in a 3D-only scene. */
  planarStart: number;
  width: number;
  height: number;
  values: Float32Array;
}

/**
 * Three aligned RGBA texels per source point. Keep the original split
 * coordinates and neighbour offsets. A line join can reuse a point many
 * times, so decoding a variable bit layout per expanded vertex is expensive.
 */
export function compileLinePositionTexture(records: LinePositionRecords, maximum: number): PreparedLinePositionTexture {
  const { spatial, planar } = records;
  if (spatial.length % 12 !== 0 || (planar && spatial.length !== planar.length))
    throw new RangeError('line position texture requires matching complete spatial and planar records');
  const texels = (spatial.length + (planar?.length ?? 0)) / 4;
  const width = Math.min(maximum, Math.ceil(Math.sqrt(texels)));
  const height = Math.ceil(texels / width);
  if (width <= 0 || height > maximum)
    throw new RangeError(`line position texture needs ${spatial.length / 12} records (${width}x${height} texels), exceeding Native's ${maximum}x${maximum} limit`);
  const values = new Float32Array(width * height * 4);
  values.set(spatial);
  if (planar)
    values.set(planar, spatial.length);
  return {
    planarStart: planar
      ? spatial.length / 4
      : 0,
    width,
    height,
    values,
  };
}

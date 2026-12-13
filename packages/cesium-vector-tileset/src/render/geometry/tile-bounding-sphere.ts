import type { Rectangle } from 'cesium';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import { BoundingSphere, Cartesian3, Cartesian4, Ellipsoid } from 'cesium';

type TileID = CanonicalTileID | OverscaledTileID;

/** Canonical tile footprint in its world, shared by ECEF and projected bounds. */
export function tileRectangle(tileID: TileID): Rectangle {
  // ECEF positions are wrap-invariant (tileLocalToWorld shifts longitude by
  // whole world widths, which sin/cos fold away), so the canonical rectangle
  // contains every world copy by construction.
  const canonical = 'canonical' in tileID
    ? tileID.canonical
    : tileID;
  return canonical.world.tileRectangle(canonical.z, canonical.x, canonical.y);
}

/**
 * Bounding sphere for a tile rectangle on the WGS84 ellipsoid surface.
 *
 * Passing this as the Buffer*Collection `boundingVolume` constructor option
 * disables Cesium's per-update `BoundingSphere.fromVertices` scan over every
 * vertex (see `_updateBoundingVolume`). This bounds the canonical rectangle
 * on the ellipsoid, rather than arbitrary content or screen-space expansion.
 *
 * The 0.1% + 1m padding provides a small numerical margin. Callers must
 * separately account for heights, buffered geometry and pixel-sized symbols.
 */
export function tileBoundingSphere(tileID: TileID): BoundingSphere {
  const sphere = BoundingSphere.fromRectangle3D(tileRectangle(tileID), Ellipsoid.WGS84, 0);
  const canonical = 'canonical' in tileID
    ? tileID.canonical
    : tileID;
  // Mercator globe tile meshes include their polar cap. Keep tileRectangle
  // finite because projected CV bounds use its Mercator footprint independently.
  if (canonical.world.polarCaps && canonical.y === 0)
    BoundingSphere.expand(sphere, new Cartesian3(0, 0, Ellipsoid.WGS84.radii.z), sphere);
  if (canonical.world.polarCaps && canonical.y === 2 ** canonical.z - 1)
    BoundingSphere.expand(sphere, new Cartesian3(0, 0, -Ellipsoid.WGS84.radii.z), sphere);
  sphere.radius = sphere.radius * 1.001 + 1;
  return sphere;
}

/**
 * XYZ shift and radius increase for heights along WGS84 geodetic normals.
 * For small footprints, bound the variation of the normal from the centre
 * using |normalize(a) - normalize(b)| <= 2 |a - b| / |a|. On large tiles
 * the maximum absolute height alone gives a tighter bound.
 */
export function terrainDisplacement(bounds: BoundingSphere, minimum: number, maximum: number, result: Cartesian4): Cartesian4 {
  const middle = (maximum + minimum) * 0.5;
  if (middle !== 0) {
    const { center } = bounds;
    const inv = Ellipsoid.WGS84.oneOverRadiiSquared;
    const nx = center.x * inv.x;
    const ny = center.y * inv.y;
    const nz = center.z * inv.z;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const variation = 2 * bounds.radius * inv.z / length;
    if (variation < 1) {
      const shift = middle / length;
      const margin = (maximum - minimum) * 0.5 + Math.abs(middle) * variation;
      return Cartesian4.fromElements(nx * shift, ny * shift, nz * shift, margin, result);
    }
  }
  return Cartesian4.fromElements(0, 0, 0, Math.max(-minimum, maximum), result);
}

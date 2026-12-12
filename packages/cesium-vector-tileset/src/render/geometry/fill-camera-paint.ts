import type { FillStyleLayer } from '../../style/style-layer/fill-style-layer';
import { Cartesian2 } from 'cesium';
import { mercatorTranslation } from './mercator-translation';

interface FillCameraPaintOwner {
  updateCameraPaint: (layer: FillStyleLayer, zoom: number, bearing?: number) => void;
  captureCameraPaint: (layer: FillStyleLayer) => (zoom: number, bearing?: number) => void;
}

/** Publication collections own this index until their geometry is destroyed. */
export const fillCameraPaintOwners = new WeakMap<object, Array<{ layerId: string; paint: FillCameraPaintOwner }>>();

/** Shared camera paint for shader fills, Native polygons and fill outlines. */
export class FillCameraPaint {
  readonly translation = new Cartesian2();
  private readonly _pixels = new Cartesian2();

  update(paint: FillStyleLayer['paint'], zoom: number, bearing?: number): boolean {
    const pixels = paint.get('fill-translate');
    this._pixels.x = pixels[0];
    this._pixels.y = pixels[1];
    const { x, y } = this.translation;
    mercatorTranslation(this._pixels, paint.get('fill-translate-anchor') === 'viewport', zoom, bearing, this.translation);
    return x !== this.translation.x || y !== this.translation.y;
  }

  capture(layer: FillStyleLayer, apply?: () => void): (zoom: number, bearing?: number) => void {
    const held = layer.holdCameraPaint(['fill-translate', 'fill-translate-anchor']);
    return (zoom, bearing) => {
      if (this.update(held.at(zoom), zoom, bearing))
        apply?.();
    };
  }
}

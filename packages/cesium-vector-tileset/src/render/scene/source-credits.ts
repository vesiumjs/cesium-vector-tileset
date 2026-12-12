import type { CreditDisplay } from 'cesium';
import { Credit } from 'cesium';

/**
 * Shows source `attribution` as Cesium credits, the way MapLibre's
 * AttributionControl lists it: blank entries and entries contained in a longer
 * one are dropped. Attributions are HTML; Cesium sanitizes a credit's HTML
 * before inserting it, as MapLibre does.
 *
 * Cesium clears frame credits every frame, so the tileset submits its credits
 * from each update, like Cesium3DTileset and imagery layers do.
 */
export class SourceCredits {
  private _key?: string;

  private _credits: readonly Credit[] = [];

  /** Adds the credits of `attributions`, from the sources drawn this frame, to the next frame. */
  addToFrame(creditDisplay: Pick<CreditDisplay, 'addCreditToNextFrame'>, attributions: readonly string[], showOnScreen: boolean): void {
    const key = attributions.join('\n');
    if (key !== this._key) {
      this._key = key;
      const unique = [
        ...new Set(attributions.filter(attribution => attribution.trim())),
      ];
      this._credits = unique
        .filter(attribution => !unique.some(other => other !== attribution && other.includes(attribution)))
        .map(attribution => new Credit(attribution));
    }
    for (const credit of this._credits) {
      credit.showOnScreen = showOnScreen;
      creditDisplay.addCreditToNextFrame(credit);
    }
  }
}

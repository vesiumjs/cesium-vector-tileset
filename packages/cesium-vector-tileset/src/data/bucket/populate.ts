import type { FeatureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { PossiblyEvaluatedPropertyValue } from '../../style/properties';
import type { CanonicalTileID } from '../../tile/tile-id';
import type { BucketFeature, IndexedFeature } from '../bucket';
import { EvaluationParameters } from '../../style/evaluation-parameters';
import { numericEvaluationFeature } from '../evaluation-feature';
import { loadGeometry } from '../load-geometry';

// Keep the source ID for style expressions and the promoted ID for rendering.
// A filter that doesn't request geometry must see the same input regardless
// of whether another layer already decoded this feature.
export function filterFeature(input: IndexedFeature, filter: FeatureFilter | undefined, parameters: EvaluationParameters, canonical: CanonicalTileID) {
  const { feature } = input;
  const evaluated = numericEvaluationFeature({
    type: feature.type,
    id: feature.id,
    properties: feature.properties,
    geometry: filter?.needGeometry
      ? (input.geometry ??= loadGeometry(feature))
      : [],
  });
  if (!filter || filter.filter(parameters, evaluated, canonical))
    return evaluated;
}

/** Only a data-driven sort key requires buffering the whole bucket. */
export function populateGeometry(
  features: IndexedFeature[],
  filter: FeatureFilter,
  zoom: number,
  canonical: CanonicalTileID,
  emit: (feature: BucketFeature) => void,
  sortKey?: PossiblyEvaluatedPropertyValue<number>,
  availableImages?: string[],
): void {
  const parameters = new EvaluationParameters(zoom);
  const sorted: BucketFeature[] | undefined = sortKey && !sortKey.isConstant()
    ? []
    : undefined;
  for (const input of features) {
    const evaluated = filterFeature(input, filter, parameters, canonical);
    if (!evaluated)
      continue;
    const { feature, id, index, sourceLayerIndex } = input;
    const output: BucketFeature = {
      id,
      index,
      sourceLayerIndex,
      type: feature.type,
      properties: feature.properties,
      geometry: input.geometry ??= loadGeometry(feature),
      patterns: {},
    };
    if (sorted && sortKey) {
      output.sortKey = sortKey.evaluate(evaluated, {}, canonical, availableImages);
      sorted.push(output);
    }
    else {
      emit(output);
    }
  }
  if (sorted) {
    sorted.sort((a, b) => a.sortKey === undefined || b.sortKey === undefined
      ? 0
      : a.sortKey - b.sortKey);
    for (const feature of sorted)
      emit(feature);
  }
}

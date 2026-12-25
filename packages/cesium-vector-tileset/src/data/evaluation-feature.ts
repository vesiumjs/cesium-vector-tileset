import type { Feature } from '@maplibre/maplibre-gl-style-spec';

const minimumSafeInteger = BigInt(Number.MIN_SAFE_INTEGER);
const maximumSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
const propertyViews = new WeakMap<Record<string, unknown>, Record<string, unknown>>();

/** Published source properties are immutable; expressions require Number scalars. */
function evaluationProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const cached = propertyViews.get(properties);
  if (cached)
    return cached;
  let view = properties;
  for (const key in properties) {
    const value = properties[key];
    if (typeof value === 'bigint' && Object.hasOwn(properties, key) && value >= minimumSafeInteger && value <= maximumSafeInteger) {
      if (view === properties)
        view = { ...properties };
      view[key] = Number(value);
    }
  }
  propertyViews.set(properties, view);
  return view;
}

/** Keep raw picking metadata and unsafe integers intact while evaluating safe scalars. */
export function numericEvaluationFeature<F extends Feature | null | undefined>(feature: F): F {
  // Native expression evaluation treats absent feature/properties as empty.
  // Preserve that input so its existing default/coalesce behavior still runs.
  if (!feature?.properties)
    return feature;
  const properties = evaluationProperties(feature.properties);
  // Geometry can be assigned after filtering; cache only the properties view.
  return properties === feature.properties
    ? feature
    : { ...feature, properties };
}

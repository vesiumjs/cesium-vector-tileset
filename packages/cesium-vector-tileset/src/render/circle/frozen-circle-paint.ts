import { CircleBucket } from '../../data/bucket-runtime';
import { ProgramConfigurationSet } from '../../data/program-configuration';
import { CircleStyleLayer } from '../../style/style-layer/circle-style-layer';
import { layerFor } from '../vector/feature-attributes';

const properties = [
  'circle-color',
  'circle-opacity',
  'circle-radius',
  'circle-stroke-color',
  'circle-stroke-opacity',
  'circle-stroke-width',
  'circle-blur',
  'circle-pitch-alignment',
  'circle-pitch-scale',
  'circle-translate',
  'circle-translate-anchor',
] as const;

/** Capture actual worker paint and the old expression tree before style mutation. */
export function freezeCircleCameraPaint(bucket: CircleBucket, layerId: string) {
  const layer = layerFor(bucket, layerId);
  const camera = properties.some(property => layer.paintChainHasExpressionKind(property, ['camera']));
  const original = bucket.programConfigurations.get(layerId);
  const composite = original.hasCompositeProperties();
  if (!camera && !composite)
    return;
  const featureCamera = ([
    'circle-color',
    'circle-opacity',
    'circle-stroke-color',
    'circle-stroke-opacity',
  ] as const)
    .some(property => layer.paintChainHasExpressionKind(property, ['camera']));
  const paint = layer.holdCameraPaint(properties);
  // Binders and feature-style decoding read a CircleStyleLayer; only its paint is held.
  const heldLayer = new CircleStyleLayer({ id: layerId, type: 'circle', source: layer.source! }, {});
  const evaluate = (zoom: number) => {
    heldLayer.paint = paint.at(zoom);
  };
  evaluate(paint.zoom);
  const configurations = new ProgramConfigurationSet([heldLayer], bucket.zoom);
  configurations._featureRanges = bucket.programConfigurations.getFeatureRanges().map(range => ({ ...range }));
  configurations._featureRangeByIndex = undefined;
  const held = configurations.get(layerId);
  for (const [property, binder] of Object.entries(held.binders)) {
    const source = original.getAttributeArray(property);
    if (!source)
      throw new Error(`Missing committed circle paint ${layerId}.${property}`);
    const target = binder.paintVertexArray;
    target.resize(source.length);
    target.uint8.set(new Uint8Array(source.arrayBuffer, 0, source.length * source.bytesPerElement));
  }
  const heldBucket = new CircleBucket();
  heldBucket.zoom = bucket.zoom;
  heldBucket.layers = [heldLayer];
  heldBucket.programConfigurations = configurations;
  return { bucket: heldBucket, evaluate, featureCamera: featureCamera || composite };
}

// This file is generated. Edit build/generate-style-code.ts, then run 'npm run codegen'.

import type { Color, ResolvedImage, StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';

import type {
  CrossFaded,
  PossiblyEvaluatedPropertyValue,
} from '../properties';

import { latest as styleSpec } from '@maplibre/maplibre-gl-style-spec';

import {
  CrossFadedDataDrivenProperty,
  DataConstantProperty,
  DataDrivenProperty,
  Properties,
} from '../properties';

export interface FillExtrusionLayoutProps {
  'fill-extrusion-rounded-corner-distance': DataConstantProperty<number>;
  'fill-extrusion-roof-shape': DataDrivenProperty<'flat' | 'skillion' | 'gabled' | 'hipped' | 'half_hipped' | 'pyramidal' | 'mansard' | 'gambrel' | 'saltbox' | 'round' | 'dome'>;
  'fill-extrusion-roof-direction': DataDrivenProperty<number>;
}

export interface FillExtrusionLayoutPropsPossiblyEvaluated {
  'fill-extrusion-rounded-corner-distance': number;
  'fill-extrusion-roof-shape': PossiblyEvaluatedPropertyValue<'flat' | 'skillion' | 'gabled' | 'hipped' | 'half_hipped' | 'pyramidal' | 'mansard' | 'gambrel' | 'saltbox' | 'round' | 'dome'>;
  'fill-extrusion-roof-direction': PossiblyEvaluatedPropertyValue<number>;
}

let layout: Properties<FillExtrusionLayoutProps>;
function getLayout(): Properties<FillExtrusionLayoutProps> {
  return layout = layout || new Properties({
    'fill-extrusion-rounded-corner-distance': new DataConstantProperty(styleSpec['layout_fill-extrusion']['fill-extrusion-rounded-corner-distance'] as any as StylePropertySpecification, 'fill-extrusion-rounded-corner-distance'),
    'fill-extrusion-roof-shape': new DataDrivenProperty(styleSpec['layout_fill-extrusion']['fill-extrusion-roof-shape'] as any as StylePropertySpecification, 'fill-extrusion-roof-shape'),
    'fill-extrusion-roof-direction': new DataDrivenProperty(styleSpec['layout_fill-extrusion']['fill-extrusion-roof-direction'] as any as StylePropertySpecification, 'fill-extrusion-roof-direction'),
  });
}

export interface FillExtrusionPaintProps {
  'fill-extrusion-opacity': DataDrivenProperty<number>;
  'fill-extrusion-color': DataDrivenProperty<Color>;
  'fill-extrusion-roof-color': DataDrivenProperty<Color>;
  'fill-extrusion-roof-height': DataDrivenProperty<number>;
  'fill-extrusion-translate': DataConstantProperty<[number, number]>;
  'fill-extrusion-translate-anchor': DataConstantProperty<'map' | 'viewport'>;
  'fill-extrusion-pattern': CrossFadedDataDrivenProperty<ResolvedImage>;
  'fill-extrusion-height': DataDrivenProperty<number>;
  'fill-extrusion-base': DataDrivenProperty<number>;
  'fill-extrusion-vertical-gradient': DataConstantProperty<boolean>;
  'fill-extrusion-ambient-occlusion-wall-intensity': DataConstantProperty<number>;
  'fill-extrusion-ambient-occlusion-wall-radius': DataConstantProperty<number>;
  'fill-extrusion-ambient-occlusion-ground-intensity': DataConstantProperty<number>;
  'fill-extrusion-ambient-occlusion-ground-radius': DataConstantProperty<number>;
}

export interface FillExtrusionPaintPropsPossiblyEvaluated {
  'fill-extrusion-opacity': PossiblyEvaluatedPropertyValue<number>;
  'fill-extrusion-color': PossiblyEvaluatedPropertyValue<Color>;
  'fill-extrusion-roof-color': PossiblyEvaluatedPropertyValue<Color>;
  'fill-extrusion-roof-height': PossiblyEvaluatedPropertyValue<number>;
  'fill-extrusion-translate': [number, number];
  'fill-extrusion-translate-anchor': 'map' | 'viewport';
  'fill-extrusion-pattern': PossiblyEvaluatedPropertyValue<CrossFaded<ResolvedImage>>;
  'fill-extrusion-height': PossiblyEvaluatedPropertyValue<number>;
  'fill-extrusion-base': PossiblyEvaluatedPropertyValue<number>;
  'fill-extrusion-vertical-gradient': boolean;
  'fill-extrusion-ambient-occlusion-wall-intensity': number;
  'fill-extrusion-ambient-occlusion-wall-radius': number;
  'fill-extrusion-ambient-occlusion-ground-intensity': number;
  'fill-extrusion-ambient-occlusion-ground-radius': number;
}

let paint: Properties<FillExtrusionPaintProps>;
function getPaint(): Properties<FillExtrusionPaintProps> {
  return paint = paint || new Properties({
    'fill-extrusion-opacity': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-opacity'] as any as StylePropertySpecification, 'fill-extrusion-opacity'),
    'fill-extrusion-color': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-color'] as any as StylePropertySpecification, 'fill-extrusion-color'),
    'fill-extrusion-roof-color': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-roof-color'] as any as StylePropertySpecification, 'fill-extrusion-roof-color'),
    'fill-extrusion-roof-height': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-roof-height'] as any as StylePropertySpecification, 'fill-extrusion-roof-height'),
    'fill-extrusion-translate': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-translate'] as any as StylePropertySpecification, 'fill-extrusion-translate'),
    'fill-extrusion-translate-anchor': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-translate-anchor'] as any as StylePropertySpecification, 'fill-extrusion-translate-anchor'),
    'fill-extrusion-pattern': new CrossFadedDataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-pattern'] as any as StylePropertySpecification, 'fill-extrusion-pattern'),
    'fill-extrusion-height': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-height'] as any as StylePropertySpecification, 'fill-extrusion-height'),
    'fill-extrusion-base': new DataDrivenProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-base'] as any as StylePropertySpecification, 'fill-extrusion-base'),
    'fill-extrusion-vertical-gradient': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-vertical-gradient'] as any as StylePropertySpecification, 'fill-extrusion-vertical-gradient'),
    'fill-extrusion-ambient-occlusion-wall-intensity': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-ambient-occlusion-wall-intensity'] as any as StylePropertySpecification, 'fill-extrusion-ambient-occlusion-wall-intensity'),
    'fill-extrusion-ambient-occlusion-wall-radius': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-ambient-occlusion-wall-radius'] as any as StylePropertySpecification, 'fill-extrusion-ambient-occlusion-wall-radius'),
    'fill-extrusion-ambient-occlusion-ground-intensity': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-ambient-occlusion-ground-intensity'] as any as StylePropertySpecification, 'fill-extrusion-ambient-occlusion-ground-intensity'),
    'fill-extrusion-ambient-occlusion-ground-radius': new DataConstantProperty(styleSpec['paint_fill-extrusion']['fill-extrusion-ambient-occlusion-ground-radius'] as any as StylePropertySpecification, 'fill-extrusion-ambient-occlusion-ground-radius'),
  });
}

export default ({
  get paint(): Properties<FillExtrusionPaintProps> { return getPaint(); },
  get layout(): Properties<FillExtrusionLayoutProps> { return getLayout(); },
});

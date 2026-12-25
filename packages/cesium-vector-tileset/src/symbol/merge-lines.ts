import type Point from '@mapbox/point-geometry';
import type { SymbolFeature } from '../data/bucket/symbol-bucket';

export function mergeLines(features: SymbolFeature[]): SymbolFeature[] {
  const leftIndex: { [_: string]: number } = {};
  const rightIndex: { [_: string]: number } = {};
  const mergedFeatures: SymbolFeature[] = [];
  // Consumed joins leave the result without invalidating feature geometry.
  const removedFeatures = new Set<SymbolFeature>();
  let mergedIndex = 0;

  function add(k: number) {
    mergedFeatures.push(features[k]);
    mergedIndex++;
  }

  function mergeFromRight(leftKey: string, rightKey: string, geom: Point[][]) {
    const i = rightIndex[leftKey];
    delete rightIndex[leftKey];
    rightIndex[rightKey] = i;

    const current = mergedFeatures[i].geometry;
    mergedFeatures[i].geometry = [
      current[0].slice(0, -1).concat(geom[0]),
      ...current.slice(1),
    ];
    return i;
  }

  function mergeFromLeft(leftKey: string, rightKey: string, geom: Point[][]) {
    const i = leftIndex[rightKey];
    delete leftIndex[rightKey];
    leftIndex[leftKey] = i;

    const current = mergedFeatures[i].geometry;
    mergedFeatures[i].geometry = [
      geom[0].concat(current[0].slice(1)),
      ...current.slice(1),
    ];
    return i;
  }

  function getKey(text: string, geom: Point[][], onRight = false) {
    const point = onRight
      ? geom[0][geom[0].length - 1]
      : geom[0][0];
    return `${text}:${point.x}:${point.y}`;
  }

  for (let k = 0; k < features.length; k++) {
    const feature = features[k];
    const geom = feature.geometry;
    const text = feature.text
      ? feature.text.toString()
      : null;

    if (!text) {
      add(k);
      continue;
    }

    const leftKey = getKey(text, geom);
    const rightKey = getKey(text, geom, true);

    if ((leftKey in rightIndex) && (rightKey in leftIndex) && (rightIndex[leftKey] !== leftIndex[rightKey])) {
      // found lines with the same text adjacent to both ends of the current line, merge all three
      const j = mergeFromLeft(leftKey, rightKey, geom);
      const i = mergeFromRight(leftKey, rightKey, mergedFeatures[j].geometry);

      delete leftIndex[leftKey];
      delete rightIndex[rightKey];

      rightIndex[getKey(text, mergedFeatures[i].geometry, true)] = i;
      removedFeatures.add(mergedFeatures[j]);
    }
    else if (leftKey in rightIndex) {
      // found mergeable line adjacent to the start of the current line, merge
      mergeFromRight(leftKey, rightKey, geom);
    }
    else if (rightKey in leftIndex) {
      // found mergeable line adjacent to the end of the current line, merge
      mergeFromLeft(leftKey, rightKey, geom);
    }
    else {
      // no adjacent lines, add as a new item
      add(k);
      leftIndex[leftKey] = mergedIndex - 1;
      rightIndex[rightKey] = mergedIndex - 1;
    }
  }

  return mergedFeatures.filter(feature => !removedFeatures.has(feature));
}

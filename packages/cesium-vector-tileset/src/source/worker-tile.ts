import type { PromoteIdSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { DashEntry } from '../assets/dash-atlas';
import type { BucketParameters, IndexedFeature, PopulateParameters } from '../data/bucket';
import type { FeatureSnapshotInput } from '../data/feature-snapshot';
import type { StyleLayer } from '../style/style-layer';
import type { StyleLayerIndex } from '../style/style-layer-index';
import type { OverscaledTileID } from '../tile/tile-id';
import type { GetDashesResponse, GetGlyphsResponse, GetImagesResponse } from '../worker/messages';
import type { WorkerMessageSender } from '../worker/worker-channel';
import type { VectorTileData } from './vector-tile-data';
import type {
  WorkerTileParameters,
  WorkerTileWithData,
} from './worker-source';
import { GlyphAtlas } from '../assets/glyph-atlas';
import { ImageAtlas } from '../assets/image-atlas';
import { CollisionBoxArray } from '../data/array-types.g';
import { CircleBucket } from '../data/bucket/circle-bucket';
import { FillBucket } from '../data/bucket/fill-bucket';

import { FillExtrusionBucket } from '../data/bucket/fill-extrusion-bucket';
import { LineBucket } from '../data/bucket/line-bucket';
import { SymbolBucket } from '../data/bucket/symbol-bucket';
import { FeatureIndex, GEOJSON_TILE_LAYER_NAME } from '../data/feature-index';
import { FeatureSnapshot } from '../data/feature-snapshot';
import { loadGeometry } from '../data/load-geometry';
import { EvaluationParameters } from '../style/evaluation-parameters';
import { performSymbolLayout } from '../symbol/symbol-layout';
import { throwIfAborted } from '../util/abort-error';
import { warnOnce } from '../util/errors';
import { mapObject } from '../util/objects';
import { MessageType } from '../worker/messages';

type WorkerBucket = CircleBucket<any> | FillBucket | FillExtrusionBucket | LineBucket | SymbolBucket;

function createBucket(type: StyleLayer['type'], parameters: BucketParameters<any>): WorkerBucket {
  switch (type) {
    case 'circle': return new CircleBucket(parameters);
    case 'fill': return new FillBucket(parameters);
    case 'fill-extrusion': return new FillExtrusionBucket(parameters);
    case 'line': return new LineBucket(parameters);
    case 'symbol': return new SymbolBucket(parameters);
    default: throw new Error(`Unsupported worker bucket type: ${type}`);
  }
}

export class WorkerTile {
  tileID: OverscaledTileID;
  zoom: number;
  pixelRatio: number;
  source: string;
  promoteId?: PromoteIdSpecification;
  overscaling: number;

  status: 'parsing' | 'done' = 'done';
  collisionBoxArray: CollisionBoxArray;

  abort?: AbortController;
  vectorTile?: VectorTileData;
  inFlightDependencies: AbortController[];

  constructor(params: WorkerTileParameters) {
    // TileWorker has already placed the transferred ID in its world.
    this.tileID = params.tileID;
    this.zoom = params.zoom;
    this.pixelRatio = params.pixelRatio;
    this.source = params.source;
    this.overscaling = this.tileID.overscaleFactor();
    this.promoteId = params.promoteId;
    this.collisionBoxArray = new CollisionBoxArray();
    this.inFlightDependencies = [];
  }

  async parse(data: VectorTileData, layerIndex: StyleLayerIndex, availableImages: string[], channel: WorkerMessageSender, controller = new AbortController()): Promise<WorkerTileWithData> {
    throwIfAborted(controller.signal);
    if (this.abort !== controller)
      this.abort?.abort();
    this.abort = controller;
    this.status = 'parsing';
    const dependencies: AbortController[] = [];
    this.inFlightDependencies = dependencies;
    const cancel = () => {
      for (const dependency of dependencies)
        dependency.abort();
    };
    controller.signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await this._parse(data, layerIndex, availableImages, channel, controller, dependencies);
      throwIfAborted(controller.signal);
      return result;
    }
    finally {
      controller.signal.removeEventListener('abort', cancel);
      cancel();
      if (this.abort === controller) {
        this.status = 'done';
        this.inFlightDependencies = [];
      }
    }
  }

  private async _parse(data: VectorTileData, layerIndex: StyleLayerIndex, availableImages: string[], channel: WorkerMessageSender, controller: AbortController, dependencies: AbortController[]): Promise<WorkerTileWithData> {
    // WorkerTile instances are reused for reloads. Collision boxes belong to
    // one parse result; retaining the previous array duplicates collision
    // data and leaves stale boxes in the next serialized tile.
    const collisionBoxArray = this.collisionBoxArray = new CollisionBoxArray();
    const sourceLayerIds = Object.keys(data.layers).sort();
    const sourceLayerIndices = new Map(sourceLayerIds.map((id, index) => [id, index]));

    const featureIndex = new FeatureIndex(this.promoteId);
    featureIndex.bucketLayerIDs = [];
    featureIndex.sourceLayerIds = sourceLayerIds;

    const buckets: { [_: string]: WorkerBucket } = Object.create(null);
    const sourceFeatures = new Map<string, IndexedFeature[]>();

    const options: PopulateParameters = {
      featureIndex,
      iconDependencies: {},
      patternDependencies: {},
      glyphDependencies: {},
      dashDependencies: {},
      availableImages,
    };

    const layerFamilies = layerIndex.familiesBySource[this.source];
    for (const sourceLayerId in layerFamilies) {
      const sourceLayer = data.layers[sourceLayerId];
      if (!sourceLayer) {
        continue;
      }

      if (sourceLayer.version === 1) {
        warnOnce(`Vector tile source "${this.source}" layer "${sourceLayerId}" `
          + 'does not use vector tile spec v2 and therefore may have some rendering errors.');
      }

      const sourceLayerIndex = sourceLayerIndices.get(sourceLayerId)!;
      let features: IndexedFeature[] | undefined;
      for (const family of layerFamilies[sourceLayerId]) {
        const layer = family[0];

        if (layer.source !== this.source) {
          warnOnce(`layer.source = ${layer.source} does not equal this.source = ${this.source}`);
        }
        if (layer.isHidden(this.zoom, true))
          continue;
        if (!features) {
          features = [];
          for (let index = 0; index < sourceLayer.length; index++) {
            const feature = sourceLayer.feature(index);
            const id = featureIndex.getId(feature, sourceLayerId);
            features.push({
              feature,
              id,
              index,
              sourceLayerIndex,
              geometry: undefined,
            });
          }
          sourceFeatures.set(sourceLayerId, features);
        }
        recalculateLayers(family, this.zoom, availableImages);

        const bucket = buckets[layer.id] = createBucket(layer.type, {
          index: featureIndex.bucketLayerIDs.length,
          layers: family,
          availableImages,
          zoom: this.zoom,
          pixelRatio: this.pixelRatio,
          overscaling: this.overscaling,
          collisionBoxArray,
          sourceLayerIndex,
          sourceID: this.source,
        });

        bucket.populate(features, options, this.tileID.canonical);
        featureIndex.bucketLayerIDs.push(family.map(l => l.id));
      }
      // Atlas requests can outlive this synchronous pass. Retain only
      // coordinates still owned by a deferred bucket during the wait.
      if (features) {
        for (const input of features)
          input.geometry = undefined;
      }
    }

    // Glyph dependencies are keyed by the graphemes drawn for each font stack.
    // this line makes an object like: {"SomeFontName":[10,32]}
    const stacks: { [_: string]: string[] } = mapObject(options.glyphDependencies, glyphs => Object.keys(glyphs));

    throwIfAborted(controller.signal);

    let getGlyphsPromise = Promise.resolve<GetGlyphsResponse>({});
    if (Object.keys(stacks).length) {
      const abortController = new AbortController();
      dependencies.push(abortController);
      getGlyphsPromise = channel.sendAsync({
        type: MessageType.getGlyphs,
        data: {
          stacks,
          source: this.source,
          tileID: this.tileID,
          type: 'glyphs',
        },
      }, abortController);
    }

    const icons = Object.keys(options.iconDependencies);
    let getIconsPromise = Promise.resolve<GetImagesResponse>({});
    if (icons.length) {
      const abortController = new AbortController();
      dependencies.push(abortController);
      getIconsPromise = channel.sendAsync({
        type: MessageType.getImages,
        data: {
          icons,
          source: this.source,
          tileID: this.tileID,
          type: 'icons',
        },
      }, abortController);
    }

    const patterns = Object.keys(options.patternDependencies);
    let getPatternsPromise = Promise.resolve<GetImagesResponse>({});
    if (patterns.length) {
      const abortController = new AbortController();
      dependencies.push(abortController);
      getPatternsPromise = channel.sendAsync({
        type: MessageType.getImages,
        data: {
          icons: patterns,
          source: this.source,
          tileID: this.tileID,
          type: 'patterns',
        },
      }, abortController);
    }

    const dashes = options.dashDependencies;
    let getDashesPromise = Promise.resolve<GetDashesResponse>({} as GetDashesResponse);
    if (Object.keys(dashes).length) {
      const abortController = new AbortController();
      dependencies.push(abortController);
      getDashesPromise = channel.sendAsync({
        type: MessageType.getDashes,
        data: { dashes },
      }, abortController);
    }

    const [glyphMap, iconMap, patternMap, dashResponse] = await Promise.all([
      getGlyphsPromise,
      getIconsPromise,
      getPatternsPromise,
      getDashesPromise,
    ]);
    throwIfAborted(controller.signal);
    const dashPositions: Record<string, DashEntry> = {};
    for (const [key, entry] of Object.entries(dashResponse)) {
      if (entry)
        dashPositions[key] = entry;
    }

    // Resolve the numeric dash patterns the getDashes round-trip received.
    // The atlas positions come back keyed by the same dash key; the renderer
    // reads the per-feature atlas row from the vertex attributes, so the rows
    // are re-keyed by `y:height` here.
    const dashRows: { [_: string]: { dasharray: number[]; round: boolean } } = {};
    for (const key in dashPositions) {
      const entry = dashPositions[key];
      const dependency = dashes[key];
      if (entry && dependency) {
        dashRows[`${entry.y}:${entry.height}`] = {
          dasharray: dependency.dasharray,
          round: dependency.round,
        };
      }
    }

    const glyphAtlas = new GlyphAtlas(glyphMap);
    const imageAtlas = new ImageAtlas(iconMap, patternMap);

    for (const key in buckets) {
      const bucket = buckets[key];
      if (bucket instanceof SymbolBucket) {
        // Symbol layout is a separate pass: shaping needs the resolved glyph
        // and icon bitmaps, which only exist after the dependency requests.
        recalculateLayers(bucket.layers, this.zoom, availableImages);
        performSymbolLayout({
          bucket,
          glyphMap,
          glyphPositions: glyphAtlas.positions,
          imageMap: iconMap,
          imagePositions: imageAtlas.iconPositions,
          canonical: this.tileID.canonical,
        });
      }
      else if (bucket.hasDependencies && (bucket instanceof FillBucket || bucket instanceof FillExtrusionBucket || bucket instanceof LineBucket)) {
        recalculateLayers(bucket.layers, this.zoom, availableImages);
        bucket.addFeatures(options, this.tileID.canonical, imageAtlas.patternPositions, dashPositions);
      }
    }

    const outputBuckets = Object.values(buckets).filter(bucket => !bucket.isEmpty());
    const outputIndices = new Set(outputBuckets.map(bucket => bucket.index));
    const selected = new Map<string, Map<number, boolean>>();
    const select = (sourceLayer: string, index: number, needsGeometry: boolean) => {
      let indices = selected.get(sourceLayer);
      if (!indices) {
        indices = new Map();
        selected.set(sourceLayer, indices);
      }
      indices.set(index, needsGeometry || indices.get(index) === true);
    };
    for (let i = 0; i < featureIndex.featureIndexArray.length; i++) {
      const entry = featureIndex.featureIndexArray.get(i);
      if (outputIndices.has(entry.bucketIndex))
        select(featureIndex.sourceLayerIds[entry.sourceLayerIndex], entry.featureIndex, false);
    }
    for (const bucket of outputBuckets) {
      const sourceLayer = bucket.layers[0].sourceLayer || GEOJSON_TILE_LAYER_NAME;
      const configurations = bucket instanceof SymbolBucket
        ? [bucket.text.programConfigurations, bucket.icon.programConfigurations]
        : [bucket.programConfigurations];
      // Placement evaluates a symbol camera filter on these retained features.
      const { needCamera, needGeometry } = bucket.layers[0]._featureFilter;
      for (const configuration of configurations) {
        const needsGeometry = configuration.hasStateDependentGeometry() || (bucket instanceof SymbolBucket && needCamera && needGeometry);
        for (const range of configuration.getFeatureRanges())
          select(sourceLayer, range.index, needsGeometry);
      }
    }
    const snapshot: FeatureSnapshotInput[] = [];
    for (const [sourceLayer, indices] of selected) {
      const features = sourceFeatures.get(sourceLayer)!;
      for (const [index, needsGeometry] of indices) {
        const { feature, id } = features[index];
        snapshot.push({
          sourceLayer,
          index,
          id,
          type: feature.type,
          properties: feature.properties,
          geometry: needsGeometry
            ? loadGeometry(feature)
            : undefined,
        });
      }
    }
    featureIndex.features = new FeatureSnapshot(snapshot);

    return {
      buckets: outputBuckets,
      featureIndex,
      collisionBoxArray,
      glyphAtlasImage: glyphAtlas.image,
      imageAtlas,
      dashPositions,
      dashRows,
    };
  }
}

function recalculateLayers(layers: readonly StyleLayer[], zoom: number, availableImages: string[]) {
  // Layers are shared and may have been used by a WorkerTile with a different zoom.
  const parameters = new EvaluationParameters(zoom);
  for (const layer of layers) {
    layer.recalculate(parameters, availableImages);
  }
}

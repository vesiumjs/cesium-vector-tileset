import type { PromoteIdSpecification, VectorSourceSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { Style } from '../style/style';
import type { Tile } from '../tile/tile';

import type { OverscaledTileID } from '../tile/tile-id';
import type { SourceEventType } from '../util/events';
import type { WorkerChannel } from '../worker/worker-channel';
import type { Source } from './source';
import type { TileLoadAttempt } from './tile-loads';
import type { OverzoomParameters, TileEncoding, WorkerTileParameters, WorkerTileResult } from './worker-source';

import { TileBounds } from '../tile/tile-bounds';
import { isAbortError } from '../util/abort-error';
import { ensureError, hasHttpStatus } from '../util/errors';
import { ErrorEvent, Evented } from '../util/evented';
import { SourceDataEvent } from '../util/events';
import { pick } from '../util/objects';
import { ResourceType, transformRequest } from '../util/request';
import { MessageType } from '../worker/messages';
import { loadTileJson } from './load-tilejson';
import { TileLoads } from './tile-loads';

type VectorTileSourceOptions = VectorSourceSpecification & {
  collectResourceTiming?: boolean;
  tileSize?: number;
};

export interface LoadTileResult {
  /**
   * Indicates that the tile requested was not modified.
   */
  unmodified?: boolean;
}

/**
 * Loads MVT or MLT tiles, following VectorSourceSpecification.
 * Configure the source in StyleSpecification.sources and apply changes with CesiumVectorTileset.setStyle.
 *
 * @internal
 */
export class VectorTileSource extends Evented<SourceEventType> implements Source {
  type: 'vector';
  id: string;
  minzoom: number;
  maxzoom: number;
  url?: string;
  scheme: string;
  encoding: TileEncoding = 'mvt';
  tileSize: number;
  promoteId?: PromoteIdSpecification;

  _options: VectorSourceSpecification;
  _collectResourceTiming: boolean;
  readonly style: Style;
  bounds?: [number, number, number, number];
  tiles: string[];
  tileBounds?: TileBounds;
  reparseOverscaled: boolean;
  _tileJSONRequest?: AbortController;
  _loaded: boolean;

  private _removed = false;

  private readonly _tileLoads: TileLoads<LoadTileResult>;

  constructor(id: string, options: VectorTileSourceOptions, style: Style, eventedParent: Evented) {
    super();
    this.id = id;
    this.style = style;

    this.type = 'vector';
    this.minzoom = 0;
    this.maxzoom = 22;
    this.scheme = 'xyz';
    this.tileSize = 512;
    this.reparseOverscaled = true;
    this._loaded = false;
    this.tiles = options.tiles ?? [];
    this.url = options.url;

    Object.assign(this, pick(options, [
      'url',
      'scheme',
      'tileSize',
      'promoteId',
      'encoding',
    ]));
    this._options = Object.assign({ type: 'vector' }, options);

    this._collectResourceTiming = options.collectResourceTiming ?? false;

    if (this.tileSize !== 512) {
      throw new Error('vector tile sources must have a tileSize of 512');
    }

    this._tileLoads = new TileLoads({
      source: this.id,
      style,
      removed: () => this._removed,
      attempt: (tile, attempt) => this._loadTile(tile, attempt),
      fail: (tile, err) => this._failTileLoad(tile, err),
    });
    this.setEventedParent(eventedParent);
  }

  async load(): Promise<void> {
    this._loaded = false;
    this.fire(new SourceDataEvent('dataloading'));
    const tileJSONRequest = new AbortController();
    this._tileJSONRequest = tileJSONRequest;
    try {
      const tileJSON = await loadTileJson(this._options, this.style.transformRequest, tileJSONRequest);
      // A URL/tile-template update or source removal may replace the request
      // while the old promise is unwinding. Ignore that stale response and do
      // not clear the controller belonging to the newer request.
      if (this._tileJSONRequest !== tileJSONRequest || tileJSONRequest.signal.aborted) {
        return;
      }
      this._tileJSONRequest = undefined;
      this._loaded = true;
      if (tileJSON) {
        Object.assign(this, tileJSON);
        this.tileBounds = tileJSON.bounds
          ? new TileBounds(tileJSON.bounds)
          : undefined;

        // `content` is included here to prevent a race condition where `Style._updateSources` is called
        // before the TileJSON arrives. this makes sure the tiles needed are loaded once TileJSON arrives
        this.fire(new SourceDataEvent('data', { sourceDataType: 'metadata' }));
        this.fire(new SourceDataEvent('data', { sourceDataType: 'content' }));
      }
    }
    catch (err) {
      if (this._tileJSONRequest !== tileJSONRequest) {
        return;
      }
      this._tileJSONRequest = undefined;
      if (tileJSONRequest.signal.aborted) {
        return;
      }
      this._loaded = true; // let's pretend it's loaded so the source will be ignored

      // only fire error event if it is not due to aborting the request
      if (!isAbortError(err)) {
        this.fire(new ErrorEvent(ensureError(err)));
      }
    }
  }

  loaded(): boolean {
    return this._loaded;
  }

  hasTile(tileID: OverscaledTileID): boolean {
    return !this.tileBounds || this.tileBounds.contains(tileID.canonical);
  }

  onAdd(): void {
    this._removed = false;
    this.load();
  }

  async onRemove(): Promise<void> {
    this._removed = true;
    this._tileLoads.abortAll();
    if (this._tileJSONRequest) {
      this._tileJSONRequest.abort();
      this._tileJSONRequest = undefined;
    }
    await this.style.dispatcher.broadcast(MessageType.removeSource, { type: this.type, source: this.id }).catch(() => {});
  }

  serialize(): VectorSourceSpecification {
    return Object.assign({}, this._options);
  }

  loadTile(tile: Tile): Promise<LoadTileResult | undefined> {
    return this._tileLoads.load(tile);
  }

  private async _loadTile(tile: Tile, attempt: TileLoadAttempt): Promise<LoadTileResult> {
    const url = tile.tileID.canonical.url(this.tiles, this.style.pixelRatio, this.scheme);
    const params: WorkerTileParameters = {
      request: await attempt.step(transformRequest(url, ResourceType.Tile, this.style.transformRequest)),
      uid: tile.uid,
      tileID: tile.tileID,
      world: tile.tileID.canonical.world.descriptor,
      zoom: tile.tileID.overscaledZ,
      type: this.type,
      source: this.id,
      pixelRatio: this.style.pixelRatio,
      promoteId: this.promoteId,
      encoding: this.encoding,
      overzoomParameters: await attempt.step(this._getOverzoomParameters(tile)),
      etag: tile.etag,
      hasData: tile.hasData(),
      projectedSurface: this.style.projectedSurface,
    };
    if (params.request) {
      params.request.collectResourceTiming = this._collectResourceTiming;
    }
    await attempt.step(this.style.dispatcher.waitForInitComplete());
    let messageType: typeof MessageType.loadTile | typeof MessageType.reloadTile = MessageType.reloadTile;
    let channel = tile.channel;
    if (!tile.channel || tile.state === 'expired') {
      channel = this.style.dispatcher.getReadyChannel();
      messageType = MessageType.loadTile;
    }
    if (!channel) {
      throw new Error(`No channel is available for tile ${tile.uid}.`);
    }
    attempt.channel = channel;
    // A pending refresh owns its cancellation channel, while tile.channel
    // continues to identify the worker that can reparse retained data.
    tile.channel ??= channel;
    const data = await attempt.step(channel.sendAsync({ type: messageType, data: params }, attempt.controller));
    if (!data?.etagUnmodified)
      tile.channel = channel;
    this._afterTileLoadWorkerResponse(tile, data);

    const result: LoadTileResult = {};
    if (data?.etagUnmodified)
      result.unmodified = true;
    return result;
  }

  private _failTileLoad(tile: Tile, err: unknown): undefined {
    // A first 304 published nothing and left no decoded worker result.
    // Its next attempt must download, rather than reparse an empty cache.
    if (hasHttpStatus(err) && err.status === 304 && !tile.hasData())
      tile.channel = undefined;
    if (err && (!hasHttpStatus(err) || err.status !== 404)) {
      throw err;
    }
    this._afterTileLoadWorkerResponse(tile, undefined);
    return undefined;
  }

  /**
   * When the requested tile has a higher canonical Z than source maxzoom, pass overzoom parameters so worker can load the
   * deepest tile at source max zoom to generate sub tiles using geojsonvt for highest performance on vector overscaling
   */
  private async _getOverzoomParameters(tile: Tile): Promise<OverzoomParameters | undefined> {
    if (tile.tileID.canonical.z <= this.maxzoom) {
      return undefined;
    }
    if (this.style.zoomLevelsToOverscale === undefined) {
      return undefined;
    }
    const maxZoomTileID = tile.tileID.scaledTo(this.maxzoom).canonical;
    const maxZoomTileUrl = maxZoomTileID.url(this.tiles, this.style.pixelRatio, this.scheme);

    return {
      maxZoomTileID,
      overzoomRequest: await transformRequest(maxZoomTileUrl, ResourceType.Tile, this.style.transformRequest),
    };
  }

  private _afterTileLoadWorkerResponse(tile: Tile, data: WorkerTileResult) {
    if (data?.resourceTiming) {
      tile.resourceTiming = data.resourceTiming;
    }

    if (data && this.style.refreshExpiredTiles) {
      tile.setExpiryData(data);
    }
    tile.etag = data?.etag;

    tile.loadVectorData(data, this.style);
  }

  async abortTile(tile: Tile): Promise<void> {
    const channel = this._tileLoads.activeChannel(tile) ?? tile.channel;
    tile.aborted = true;
    this._tileLoads.abort(tile);
    if (channel) {
      await channel.sendAsync({
        type: MessageType.abortTile,
        data: { uid: tile.uid, type: this.type, source: this.id },
      });
    }
  }

  async unloadTile(tile: Tile): Promise<void> {
    const channels = new Set([
      tile.channel,
      this._tileLoads.activeChannel(tile),
    ]);
    this._tileLoads.abort(tile);
    tile.unloadVectorData();
    await Promise.all([...channels].filter((channel): channel is WorkerChannel => channel !== undefined).map(channel => channel.sendAsync({
      type: MessageType.removeTile,
      data: {
        uid: tile.uid,
        type: this.type,
        source: this.id,
      },
    })));
  }

  hasTransition() {
    return false;
  }
}

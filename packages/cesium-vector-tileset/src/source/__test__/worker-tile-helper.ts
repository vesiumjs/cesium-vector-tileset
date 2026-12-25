import type { FeatureCollection } from 'geojson';
import type { StyleLayerIndex } from '../../style/style-layer-index';
import type { OverscaledTileID } from '../../tile/tile-id';
import type { WorkerMessageSender } from '../../worker/worker-channel';
import type { WorkerTileWithData } from '../worker-source';
import { vi } from 'vitest';
import { mercatorWorld } from '../../geo/world-coordinate-helper';
import { createTileTransferRegistry } from '../../worker/tile-transfer';
import { GeoJSONWorkerSource } from '../geojson-worker-source';

/** Parses one tile through the real GeoJSON worker source at full 8192 precision. */
export async function parseGeoJSONTile(index: StyleLayerIndex, source: string, data: FeatureCollection, tileID: OverscaledTileID): Promise<WorkerTileWithData> {
  // Layers without images or glyphs never call back to the main thread.
  const worker = new GeoJSONWorkerSource({
    sendAsync: vi.fn().mockResolvedValue({}),
  } as unknown as WorkerMessageSender, index, []);
  await worker.loadData({
    type: 'geojson',
    source,
    world: mercatorWorld.descriptor,
    data,
    geojsonVtOptions: { extent: 8192, tolerance: 0 },
  });
  return await worker.loadTile({
    uid: source,
    type: 'geojson',
    source,
    world: mercatorWorld.descriptor,
    tileID,
    zoom: tileID.overscaledZ,
    pixelRatio: 1,
    promoteId: undefined,
    request: { url: '' },
    encoding: 'mvt',
    projectedSurface: 'globe',
  }) as WorkerTileWithData;
}

/** Crosses the worker boundary the way tile results do: serialized, transferred, revived. */
export function transferTile(result: WorkerTileWithData): WorkerTileWithData {
  const transfers = new Set<Transferable>();
  const serialized = createTileTransferRegistry().serialize(result, transfers);
  return createTileTransferRegistry().deserialize(structuredClone(serialized, {
    transfer: [...transfers],
  })) as WorkerTileWithData;
}

import { createTaskProcessorWorker } from '../cesium-internals';
import { prepareGeometryBatch } from '../render/geometry/geometry-preparation';

createTaskProcessorWorker(prepareGeometryBatch);

/**
 * This is a global config object used to store the configuration
 * It is available in the workers as well.
 * Only serializable data should be stored in it.
 */
interface Config {
  MAX_TILE_CACHE_ZOOM_LEVELS: number;
  WORKER_URL: string;
}

export const config: Config = {
  MAX_TILE_CACHE_ZOOM_LEVELS: 5,
  WORKER_URL: '',
};

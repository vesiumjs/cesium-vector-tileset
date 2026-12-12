import type { RequestParameters } from './ajax';

/**
 * A type of MapLibre resource.
 */
export const ResourceType = {
  Glyphs: 'Glyphs',
  Image: 'Image',
  Source: 'Source',
  SpriteImage: 'SpriteImage',
  SpriteJSON: 'SpriteJSON',
  Style: 'Style',
  Tile: 'Tile',
  Unknown: 'Unknown',
} as const;

export type ResourceTypeValue = typeof ResourceType[keyof typeof ResourceType];

/**
 * Rewrites a request before it is sent: called with the URL and resource
 * type of every style, source, tile, sprite, glyph and image request. Return
 * the parameters to use, such as a new URL, headers or credentials, or a
 * promise for them. Returning `undefined` sends the original request.
 */
export type RequestTransformFunction = (url: string, resourceType?: ResourceTypeValue) => RequestParameters | Promise<RequestParameters> | undefined;

export function transformRequest(url: string, resourceType: ResourceTypeValue, callback?: RequestTransformFunction): RequestParameters | Promise<RequestParameters> {
  return callback?.(url, resourceType) ?? { url };
}

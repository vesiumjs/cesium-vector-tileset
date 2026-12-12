// Counts WebGL resource calls on one context. Browser tests use it to observe
// GPU allocation and release through the GL API instead of renderer internals.
export interface GlCounters {
  createdBuffers: number;
  deletedBuffers: number;
  bufferData: number;
  bufferSubData: number;
  createdTextures: number;
  deletedTextures: number;
}

const installed = new WeakMap<WebGL2RenderingContext, GlCounters>();

export function countGlResources(gl: WebGL2RenderingContext): GlCounters {
  const existing = installed.get(gl);
  if (existing)
    return existing;
  const counters: GlCounters = {
    createdBuffers: 0,
    deletedBuffers: 0,
    bufferData: 0,
    bufferSubData: 0,
    createdTextures: 0,
    deletedTextures: 0,
  };
  const count = <Name extends 'createBuffer' | 'deleteBuffer' | 'bufferData' | 'bufferSubData' | 'createTexture' | 'deleteTexture'>(name: Name, counter: keyof GlCounters, counts: (args: Parameters<WebGL2RenderingContext[Name]>) => boolean = () => true) => {
    const original = gl[name] as (...args: unknown[]) => unknown;
    (gl as unknown as Record<string, unknown>)[name] = function (this: WebGL2RenderingContext, ...args: Parameters<WebGL2RenderingContext[Name]>) {
      if (counts(args))
        counters[counter]++;
      return original.apply(this, args);
    };
  };
  count('createBuffer', 'createdBuffers');
  count('deleteBuffer', 'deletedBuffers', ([buffer]) => !!buffer);
  count('bufferData', 'bufferData');
  count('bufferSubData', 'bufferSubData');
  count('createTexture', 'createdTextures');
  count('deleteTexture', 'deletedTextures', ([texture]) => !!texture);
  installed.set(gl, counters);
  return counters;
}

import type { Primitive } from 'cesium';
import type { NativeTexture } from '../../cesium-internals';
import type { PreparedLinePositionTexture } from '../geometry/line-position-packing';
import { PixelDatatype, PixelFormat } from 'cesium';
import { Sampler, Texture } from '../../cesium-internals';

type PrimitiveOptions = NonNullable<ConstructorParameters<typeof Primitive>[0]>;
type LineAppearance = NonNullable<PrimitiveOptions['appearance']> & { uniforms: Record<string, unknown> };

/**
 * Rewritten vertex shaders by source text. Every line primitive builds its own
 * appearance, but the source text comes from a few shared shaders; keying by
 * text runs the rewrite once per distinct shader and keeps one copy of each
 * result instead of one per primitive.
 */
const positionShaders = new Map<string, string>();

function positionShader(source: string): string {
  let shader = positionShaders.get(source);
  if (shader === undefined) {
    shader = rewritePositionShader(source);
    positionShaders.set(source, shader);
  }
  return shader;
}

function rewritePositionShader(source: string): string {
  for (const track of ['3D', '2D']) {
    for (const name of [
      `position${track}High`,
      `position${track}Low`,
      `prevOffset${track}`,
      `nextOffset${track}`,
    ]) {
      const declaration = `in vec3 ${name};`;
      if (source.split(declaration).length !== 2)
        throw new TypeError(`line position texture requires exactly one ${declaration}`);
      source = source.replace(declaration, '');
    }
  }
  const main = /void main\(\)\s*\{/;
  if (!main.test(source))
    throw new TypeError('line position texture requires a line vertex shader main function');
  return `
uniform highp sampler2D lineRecord_texture;
uniform int lineRecord_width;
uniform int lineRecord_start2D;
in float a_lineRecord;
vec4 lineRecord_texel(int texel)
{
    return texelFetch(lineRecord_texture, ivec2(texel % lineRecord_width, texel / lineRecord_width), 0);
}
${source.replace(main, match => `${match}
${(['3D', '2D'] as const).map(track => `
    vec3 position${track}High = vec3(0.0);
    vec3 position${track}Low = vec3(0.0);
    vec3 prevOffset${track} = vec3(0.0);
    vec3 nextOffset${track} = vec3(0.0);
    if (czm_morphTime != ${track === '3D'
      ? '0.0'
      : '1.0'})
    {
        int start = ${track === '2D'
          ? 'lineRecord_start2D + '
          : ''}int(a_lineRecord) * 3;
        vec4 a = lineRecord_texel(start);
        vec4 b = lineRecord_texel(start + 1);
        vec4 c = lineRecord_texel(start + 2);
        position${track}High = a.xyz;
        position${track}Low = vec3(a.w, b.xy);
        prevOffset${track} = vec3(b.zw, c.x);
        nextOffset${track} = c.yzw;
    }
`).join('')}
`)}`;
}

const UPLOAD_BYTES = 256 * 1024;

/** Immutable source positions. Native vertices retain their shared record IDs. */
export class LinePositionTexture {
  readonly texture: NativeTexture;
  readonly appearance: LineAppearance;

  private _values?: Float32Array;

  constructor(prepared: PreparedLinePositionTexture, appearance: PrimitiveOptions['appearance'], context: object) {
    if (!appearance)
      throw new TypeError('line position texture requires an appearance');
    if (!(context as { webgl2: boolean }).webgl2)
      throw new TypeError('line position texture requires Native WebGL2 texture support');
    const { planarStart, width, height, values } = prepared;
    const shader = positionShader(appearance.vertexShaderSource);
    const uniforms = {
      ...(appearance as LineAppearance).uniforms,
      lineRecord_texture: undefined as NativeTexture | undefined,
      lineRecord_width: width,
      lineRecord_start2D: planarStart,
    };
    this.appearance = Object.create(Object.getPrototypeOf(appearance), {
      ...Object.getOwnPropertyDescriptors(appearance),
      vertexShaderSource: { value: shader, configurable: true },
      uniforms: {
        value: uniforms,
        writable: true,
        configurable: true,
        enumerable: true,
      },
    }) as LineAppearance;
    // A whole page that fits one upload step can initialize storage directly.
    // Larger pages retain bounded row writes across render admissions.
    const initialize = values.byteLength <= UPLOAD_BYTES;
    this.texture = new Texture({
      context,
      width,
      height,
      source: initialize
        ? { width, height, arrayBufferView: values }
        : undefined,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.FLOAT,
      sampler: Sampler.NEAREST,
      flipY: false,
    });
    if (!initialize)
      this._values = values;
    uniforms.lineRecord_texture = this.texture;
  }

  * upload(): Generator<void> {
    const values = this._values;
    if (!values) {
      yield;
      return;
    }
    const width = this.texture.width;
    const height = this.texture.height;
    const rows = Math.max(1, Math.floor(UPLOAD_BYTES / (width * 16)));
    for (let row = 0; row < height; row += rows) {
      const count = Math.min(rows, height - row);
      this.texture.copyFrom({
        source: {
          width,
          height: count,
          arrayBufferView: values.subarray(row * width * 4, (row + count) * width * 4),
        },
        xOffset: 0,
        yOffset: row,
      });
      yield;
    }
    this._values = undefined;
  }

  destroy(): void {
    this._values = undefined;
    if (!this.texture.isDestroyed())
      this.texture.destroy();
  }
}

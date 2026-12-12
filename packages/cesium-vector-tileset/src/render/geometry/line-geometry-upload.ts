import type { Geometry } from 'cesium';
import type { NativeBuffer, NativeVertexArray } from '../../cesium-internals';
import { ComponentDatatype, IndexDatatype, Geometry as NativeGeometry } from 'cesium';
import { Buffer, BufferUsage, VertexArray } from '../../cesium-internals';

export interface LineIndexRange {
  index: number;
  offset: number;
  count: number;
}

const uploadBytes = 256 * 1024;

/** One permanent VA per Native geometry; bounded writes never create draw owners. */
export class LineGeometryUpload {
  readonly vertexArrays: NativeVertexArray[] = [];
  readonly counts: number[];

  private readonly _buffers: NativeBuffer[] = [];

  /**
   * A finished generator still references its arguments (the source
   * geometries with their attribute and index arrays), so it is dropped once
   * the upload completes or is destroyed.
   */
  private _steps: Generator<void> | undefined;

  get complete(): boolean {
    return this._steps === undefined;
  }

  constructor(geometries: Geometry[], locations: Record<string, number>, ranges: readonly LineIndexRange[], context: object) {
    this.counts = geometries.map(() => 0);
    this._steps = this._upload(geometries, locations, ranges, context);
  }

  advance(): void {
    if (this._steps?.next().done === true)
      this._steps = undefined;
  }

  count(vertexArray: unknown): number {
    const index = this.vertexArrays.indexOf(vertexArray as NativeVertexArray);
    return index < 0
      ? 0
      : this.counts[index];
  }

  /**
   * @internal
   */
  private* _upload(geometries: Geometry[], locations: Record<string, number>, ranges: readonly LineIndexRange[], context: object): Generator<void> {
    for (const [geometryIndex, geometry] of geometries.entries()) {
      const attributes: object[] = [];
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (!attribute)
          continue;
        if (attribute.componentDatatype === ComponentDatatype.DOUBLE)
          throw new TypeError('prepared line attributes must use their exact packed GPU representation');
        const values = attribute.values;
        if (!ArrayBuffer.isView(values))
          throw new TypeError('prepared line attributes require typed storage');
        const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
        const buffer = Buffer.createVertexBuffer({ context, sizeInBytes: bytes.byteLength, usage: BufferUsage.STATIC_DRAW });
        this._buffers.push(buffer);
        attributes.push({
          index: locations[name],
          vertexBuffer: buffer,
          componentDatatype: attribute.componentDatatype,
          componentsPerAttribute: attribute.componentsPerAttribute,
          normalize: attribute.normalize,
        });
        for (let offset = 0; offset < bytes.length; offset += uploadBytes) {
          buffer.copyFromArrayView(bytes.subarray(offset, Math.min(bytes.length, offset + uploadBytes)), offset);
          yield;
        }
      }
      const storedIndices: unknown = geometry.indices;
      const indexKind = Object.prototype.toString.call(storedIndices);
      if (indexKind !== '[object Uint16Array]' && indexKind !== '[object Uint32Array]')
        throw new TypeError('prepared line indices require unsigned typed storage');
      const indices = storedIndices as Uint16Array | Uint32Array;
      const indexDatatype = indexKind === '[object Uint32Array]'
        ? IndexDatatype.UNSIGNED_INT
        : IndexDatatype.UNSIGNED_SHORT;
      const indexBuffer = Buffer.createIndexBuffer({
        context,
        sizeInBytes: indices.byteLength,
        indexDatatype,
        usage: BufferUsage.STATIC_DRAW,
      });
      this._buffers.push(indexBuffer);
      this.vertexArrays.push(new VertexArray({ context, attributes, indexBuffer }));
      const ends = ranges.filter(range => range.index === geometryIndex).map(range => range.offset + range.count);
      if (ends.at(-1) !== indices.length)
        throw new RangeError('line feature ranges must cover every uploaded index');
      let offset = 0;
      for (let range = 0; range < ends.length;) {
        let end = ends[range++];
        while (range < ends.length && (ends[range] - offset) * indices.BYTES_PER_ELEMENT <= uploadBytes)
          end = ends[range++];
        // A feature can exceed a write quantum. Upload it over several writes,
        // then publish its complete index prefix in one atomic count change.
        for (let index = offset; index < end;) {
          const next = Math.min(end, index + uploadBytes / indices.BYTES_PER_ELEMENT);
          indexBuffer.copyFromArrayView(indices.subarray(index, next), index * indices.BYTES_PER_ELEMENT);
          index = next;
          if (index < end)
            yield;
        }
        offset = end;
        this.counts[geometryIndex] = end;
        yield;
      }
      if (NativeGeometry.computeNumberOfVertices(geometry) === 0)
        throw new RangeError('line upload requires nonempty geometry');
    }
  }

  destroy(): void {
    this._steps?.return(undefined);
    this._steps = undefined;
    for (const vertexArray of this.vertexArrays) {
      if (!vertexArray.isDestroyed())
        vertexArray.destroy();
    }
    for (const buffer of this._buffers) {
      if (!buffer.isDestroyed())
        buffer.destroy();
    }
  }
}

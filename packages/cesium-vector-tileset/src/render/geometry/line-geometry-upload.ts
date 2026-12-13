import type { Geometry } from 'cesium';
import type { NativeBuffer, NativeVertexArray } from '../../cesium-internals';
import { ComponentDatatype, IndexDatatype, Geometry as NativeGeometry } from 'cesium';
import { Buffer, BufferUsage, VertexArray } from '../../cesium-internals';

/**
 * Build one vertex array per geometry. Each step uploads a complete buffer
 * with its initial data so the driver can allocate and populate it together.
 */
export class LineGeometryUpload {
  readonly vertexArrays: NativeVertexArray[] = [];
  hasIndices = false;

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

  constructor(geometries: Geometry[], locations: Record<string, number>, context: object) {
    this._steps = this._upload(geometries, locations, context);
  }

  advance(): void {
    if (this._steps?.next().done === true)
      this._steps = undefined;
  }

  private* _upload(geometries: Geometry[], locations: Record<string, number>, context: object): Generator<void> {
    for (const geometry of geometries) {
      const attributes: object[] = [];
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (!attribute)
          continue;
        if (attribute.componentDatatype === ComponentDatatype.DOUBLE)
          throw new TypeError('prepared line attributes must use their exact packed GPU representation');
        const values = attribute.values;
        if (!ArrayBuffer.isView(values))
          throw new TypeError('prepared line attributes require typed storage');
        const buffer = Buffer.createVertexBuffer({ context, typedArray: values, usage: BufferUsage.STATIC_DRAW });
        this._buffers.push(buffer);
        attributes.push({
          index: locations[name],
          vertexBuffer: buffer,
          componentDatatype: attribute.componentDatatype,
          componentsPerAttribute: attribute.componentsPerAttribute,
          normalize: attribute.normalize,
        });
        yield;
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
        typedArray: indices,
        indexDatatype,
        usage: BufferUsage.STATIC_DRAW,
      });
      this._buffers.push(indexBuffer);
      this.vertexArrays.push(new VertexArray({ context, attributes, indexBuffer }));
      this.hasIndices ||= indices.length > 0;
      yield;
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

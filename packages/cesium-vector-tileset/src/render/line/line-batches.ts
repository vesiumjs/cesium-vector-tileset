import type { NativeVertexArray } from '../../cesium-internals';
import type { LineStrip } from '../geometry/line-geometry-upload';
import type { LinePaintUniforms } from '../scene/draw-batch';
import type { ReplayDrawCommand } from '../scene/draw-command-replay';
import type { RenderFrameState } from '../scene/render-frame';
import { BoundingSphere, Cartesian3, Color, ComponentDatatype, IndexDatatype, Matrix4, SceneMode } from 'cesium';
import { Buffer, BufferUsage, DrawCommand, Pass, ShaderProgram, VertexArray } from '../../cesium-internals';
import { lineStrips } from '../geometry/line-geometry-upload';
import { drawBatchForOwner, linePaintForOwner, uniformLineExtentForOwner } from '../scene/draw-batch';
import { LINE_BATCH_SIZE, lineBatchShaders } from './line-appearances';

// Even if each index introduces a vertex the upload bound fits Uint16.
const UPLOAD_LIMIT = 256 * 1024;
const MAX_BYTES = 4 * 1024 * 1024;
const locations = {
  position3DHigh: 0,
  position3DLow: 1,
  prevOffset3D: 2,
  nextOffset3D: 3,
  a_lineFlags: 4,
  a_tileMiter: 5,
  a_linesofar: 6,
  a_dashFrom: 7,
  a_dashTo: 8,
};

interface Part {
  command: ReplayDrawCommand;
  paint: LinePaintUniforms;
  strip: LineStrip;
  start: number;
  length: number;
}

interface Group {
  parts: Part[];
  frame: number;
  stable: number;
  draw?: {
    command: ReplayDrawCommand;
    vao: NativeVertexArray;
    bounds: BoundingSphere;
    bytes: number;
  };
}

function createArray(context: object, parts: Part[], vertices: number, count: number, stride: number) {
  const data = new Float32Array(vertices * stride);
  const indices = new Uint16Array(count);
  let offset = 0;
  let base = 0;
  const remap = new Uint16Array(Math.max(...parts.map(p => p.strip.ids.length)));
  let target = 0;
  for (let tile = 0; tile < parts.length; tile++) {
    const { strip, start, length } = parts[tile];
    remap.fill(0, 0, strip.ids.length);
    for (let i = start; i < start + length; i++) {
      const id = strip.indices[i];
      if (!remap[id]) {
        const src = strip.ids[id] * 12;
        for (let j = 0; j < 12; j++)
          data[target++] = strip.records[src + j];
        data[target++] = strip.flags[id];
        data[target++] = tile;
        data[target++] = strip.miters[strip.instances[id]];
        if (strip.dash) {
          data[target++] = strip.dash.distance[id];
          for (let k = 0; k < 3; k++)
            data[target++] = strip.dash.from[3 * id + k];
          for (let k = 0; k < 3; k++)
            data[target++] = strip.dash.to[3 * id + k];
        }
        remap[id] = ++base;
      }
      indices[offset++] = remap[id] - 1;
    }
  }
  const vertexBuffer = Buffer.createVertexBuffer({
    context,
    typedArray: data.subarray(0, target),
    usage: BufferUsage.STATIC_DRAW,
  });
  let indexBuffer;
  try {
    indexBuffer = Buffer.createIndexBuffer({
      context,
      typedArray: indices,
      indexDatatype: IndexDatatype.UNSIGNED_SHORT,
      usage: BufferUsage.STATIC_DRAW,
    });
    let offsetInBytes = 0;
    const sizes = parts[0].strip.dash
      ? [3, 3, 3, 3, 1, 2, 1, 3, 3]
      : [3, 3, 3, 3, 1, 2];
    const attributes = sizes.map((componentsPerAttribute, index) => {
      const attribute = {
        index,
        vertexBuffer,
        componentsPerAttribute,
        componentDatatype: ComponentDatatype.FLOAT,
        offsetInBytes,
        strideInBytes: stride * 4,
      };
      offsetInBytes += componentsPerAttribute * 4;
      return attribute;
    });
    return {
      vao: new VertexArray({ context, attributes, indexBuffer }),
      bytes: vertexBuffer.sizeInBytes + indexBuffer.sizeInBytes,
    };
  }
  catch (error) {
    vertexBuffer.destroy();
    indexBuffer?.destroy();
    throw error;
  }
}

function compatible(a: LinePaintUniforms, b: LinePaintUniforms) {
  return a.width === b.width && a.metersPerPixel === b.metersPerPixel && Color.equals(a.color, b.color) && Cartesian3.equals(a.shape, b.shape);
}

/**
 * Only adjacent, identically painted strips share a color draw. Each
 * fragment selects its own tile's exact eye-space clipping equations.
 */
export class LineBatches {
  private _frame = 0;
  private readonly _groups = new Map<ReplayDrawCommand, Group>();
  private readonly _shaders = new Map<string, ReturnType<typeof ShaderProgram.fromCache>>();
  memoryBytes = 0;

  combine<T extends ReplayDrawCommand>(commands: T[], frame: RenderFrameState, mode: SceneMode, allowUpload: boolean): void {
    const scene = frame.camera._scene;
    const context = frame.context;
    const passes = frame.passes as { postProcess?: boolean };
    const native = scene as {
      isVisible?: (volume: unknown, command: unknown, occluder?: unknown) => boolean;
      useWebVR?: boolean;
    } | undefined;
    const stamp = ++this._frame;
    let budget = allowUpload ? UPLOAD_LIMIT : 0;
    if (context && mode === SceneMode.SCENE3D && !passes.postProcess && native?.isVisible && !native.useWebVR && frame.cullingVolume) {
      let write = 0;
      for (let i = 0; i < commands.length;) {
        const first = commands[i];
        const batch = drawBatchForOwner(first.owner);
        if ((batch?.kind !== 'line' && batch?.kind !== 'dash') || first.pass !== Pass.OPAQUE || first.castShadows || first.receiveShadows || !first.uniformMap || !first.renderState) {
          commands[write++] = commands[i++];
          continue;
        }
        const paint = linePaintForOwner(first.owner);
        if (!paint || !commands[i + 1] || drawBatchForOwner(commands[i + 1].owner)?.layerId !== batch.layerId) {
          commands[write++] = commands[i++];
          continue;
        }
        const stride = batch.kind === 'dash'
          ? 22
          : 15;
        // Prefer more tiles per draw to large partial strips. Bounding
        // remapped storage by input index count keeps assembly bounded.
        const previous = this._groups.get(first);
        let group = previous;
        let count = 0;
        let vertices = 0;
        let n = 0;
        for (; n < LINE_BATCH_SIZE && i + n < commands.length; n++) {
          const c = commands[i + n];
          const b = drawBatchForOwner(c.owner);
          if (b?.kind !== batch.kind || b.layerId !== batch.layerId || c.shaderProgram !== first.shaderProgram || c.renderState !== first.renderState || c.pass !== first.pass
            || c.castShadows || c.receiveShadows || !c.boundingVolume || !c.vertexArray || (c.modelMatrix && !Matrix4.equals(c.modelMatrix as Matrix4, Matrix4.IDENTITY))) {
            break;
          }
          const strip = lineStrips.get(c.vertexArray as object);
          if (!strip || !uniformLineExtentForOwner(c.owner) || (n > 0 && strip.dash?.material !== group?.parts[0].strip.dash?.material))
            break;
          const start = c.offset ?? 0;
          const length = c.count ?? strip.indices.length;
          const additional = Math.min(length, strip.ids.length);
          if (start + length > strip.indices.length || (vertices + additional) * stride * 4 + (count + length) * 2 > UPLOAD_LIMIT)
            break;
          const input = linePaintForOwner(c.owner);
          if (!input || !compatible(input, paint) || !native.isVisible(frame.cullingVolume, c, frame.occluder))
            break;
          const part = group?.parts[n];
          // Replays are mutable: a range may move even when its command
          // and VA identities stay the same.
          if (!part || part.command !== c || part.strip !== strip || part.paint !== input || part.start !== start || part.length !== length) {
            if (!group || group === previous)
              group = { frame: stamp, stable: 0, parts: previous?.parts.slice(0, n) ?? [] };
            group.parts.push({
              command: c,
              strip,
              paint: input,
              start,
              length,
            });
          }
          count += length;
          vertices += additional;
        }
        if (!group || n < 2) {
          commands[write++] = commands[i++];
          continue;
        }
        if (group !== previous || group.parts.length !== n) {
          if (previous)
            this._release(previous);
          if (group === previous) {
            group = {
              frame: stamp,
              stable: 0,
              parts: group.parts.slice(0, n),
            };
          }
          this._groups.set(first, group);
        }
        group.frame = stamp;
        group.stable++;
        const bytes = vertices * stride * 4 + count * 2;
        // Let visibility and tile replacements settle before copying a
        // range. Pick frames never enter this loop or retire color buffers.
        if (!group.draw && group.stable >= 6 && bytes <= budget && bytes + this.memoryBytes <= MAX_BYTES) {
          const dash = group.parts[0].strip.dash?.material;
          const key = dash?.shaderSource ?? '';
          let shader = this._shaders.get(key);
          if (!shader) {
            shader = ShaderProgram.fromCache({
              context,
              ...lineBatchShaders(dash),
              attributeLocations: locations,
            });
            this._shaders.set(key, shader);
          }
          const parts = group.parts;
          const planes = Array.from<Readonly<Matrix4>>({ length: LINE_BATCH_SIZE }).fill(Matrix4.IDENTITY);
          const latitudes = planes.slice();
          const { vao, bytes: actual } = createArray(context, parts, vertices, count, stride);
          const bounds = new BoundingSphere();
          const command = new DrawCommand({
            owner: first.owner,
            vertexArray: vao,
            boundingVolume: bounds,
            shaderProgram: shader,
            pass: Pass.OPAQUE,
            renderState: first.renderState,
            uniformMap: {
              ...first.uniformMap,
              u_batchPlanes: () => {
                for (let j = 0; j < parts.length; j++)
                  planes[j] = parts[j].paint.clip.uniforms.u_line_clip_planes() as Matrix4;
                return planes;
              },
              u_batchLatitudes: () => {
                for (let j = 0; j < parts.length; j++)
                  latitudes[j] = parts[j].paint.clip.uniforms.u_line_clip_latitudes() as Matrix4;
                return latitudes;
              },
            },
          });
          group.draw = { command, vao, bounds, bytes: actual };
          budget -= bytes;
          this.memoryBytes += actual;
        }
        if (group.draw) {
          const { command, bounds } = group.draw;
          BoundingSphere.clone(first.boundingVolume!, bounds);
          for (let j = 1; j < n; j++)
            BoundingSphere.union(bounds, commands[i + j].boundingVolume!, bounds);
          command.renderState = first.renderState;
          commands[write++] = command as T;
          i += n;
        }
        else {
          for (let j = 0; j < n; j++)
            commands[write++] = commands[i++];
        }
      }
      commands.length = write;
    }
    for (const [source, group] of this._groups) {
      if (group.frame !== stamp) {
        this._release(group);
        this._groups.delete(source);
      }
    }
  }

  private _release(group: Group): void {
    if (group.draw) {
      group.draw.vao.destroy();
      this.memoryBytes -= group.draw.bytes;
    }
  }

  destroy(): void {
    for (const group of this._groups.values())
      this._release(group);
    this._groups.clear();
    for (const shader of this._shaders.values())
      shader.destroy();
    this._shaders.clear();
  }
}

import type { ExtrusionDepthScene } from '../vector/extrusion-depth-pass';
import type { ReplayDrawCommand } from './draw-command-replay';
import type { DrawVisibility } from './draw-visibility';
import type { LineVisibilityScene } from './line-visibility';
import type { RenderFrameState } from './render-frame';
import type { TerrainHeights } from './terrain-height';
import type { TerrainOcclusion } from './terrain-occlusion';
import { BoundingSphere, BufferPolygonCollection, DepthFunction, SceneMode, WebMercatorProjection } from 'cesium';
import { DrawCommand, Pass, RenderState } from '../../cesium-internals';
import { LineBatches } from '../line/line-batches';
import { ExtrusionDepthPass } from '../vector/extrusion-depth-pass';
import { drawBatchForOwner, linePaintForOwner, tileClipForOwner, uniformLineExtentForOwner } from './draw-batch';
import { DrawCommandReplay } from './draw-command-replay';
import { LineVisibility } from './line-visibility';
import { TerrainAtlas } from './terrain-atlas';

const surfaceStates = new WeakMap<object, { ground: object; overlay: object }>();

type NativeCommand = NonNullable<RenderFrameState['commandList']>[number] & { dirty: boolean; shaderProgram?: object; renderState?: { depthMask?: boolean } };
// Native collection renderers own their blend pass. Prepare a cached Native derivative
// so style ordering never changes the renderer's blend-transition detection.
const paintCommands = new WeakMap<NativeCommand, NativeCommand>();
const extrusionCommands = new WeakMap<NativeCommand, { color: NativeCommand; depth: NativeCommand }>();
const extrusionStates = new WeakMap<object, { offscreen: object; opaque: object }>();
const extrusionIdCommands = new WeakMap<NativeCommand, DrawCommandReplay>();
const extrusionIdStates = new WeakMap<object, object>();
const extrusionPickStates = new WeakMap<object, object>();

function extrusionCommand(source: NativeCommand): { color: NativeCommand; depth: NativeCommand } {
  let commands = extrusionCommands.get(source);
  if (!commands || source.dirty) {
    commands = {
      color: DrawCommand.shallowClone(source, commands?.color),
      depth: DrawCommand.shallowClone(source, commands?.depth),
    };
    commands.depth.pass = Pass.OPAQUE;
    Object.assign(commands.depth, { pickId: undefined, castShadows: false });
    extrusionCommands.set(source, commands);
    source.dirty = false;
  }
  return commands;
}

function extrusionState(state: object): { offscreen: object; opaque: object } {
  let states = extrusionStates.get(state);
  if (!states) {
    const options = state as { depthTest?: object };
    states = {
      offscreen: RenderState.fromCache({
        ...state,
        depthTest: { ...options.depthTest, enabled: true, func: DepthFunction.LESS_OR_EQUAL },
        depthMask: true,
        blending: { enabled: false },
      }),
      opaque: RenderState.fromCache({
        ...state,
        depthTest: { ...options.depthTest, enabled: true, func: DepthFunction.LESS_OR_EQUAL },
        depthMask: true,
      }),
    };
    extrusionStates.set(state, states);
  }
  return states;
}

function paintCommand(source: NativeCommand): NativeCommand {
  let command = paintCommands.get(source);
  if (!command || source.dirty) {
    command = DrawCommand.shallowClone(source, command);
    source.dirty = false;
    paintCommands.set(source, command);
  }
  return command;
}

interface VisibleScene extends LineVisibilityScene {
  isVisible?: (volume: unknown, command: unknown, occluder?: unknown) => boolean;
  updateDerivedCommands?: (command: NonNullable<RenderFrameState['commandList']>[number]) => void;
}

interface DerivedCommand {
  renderState?: { depthMask?: boolean; depthTest?: { enabled?: boolean; func?: number } };
  derivedCommands?: {
    picking?: { pickCommand: DerivedCommand };
    logDepth?: { command: DerivedCommand };
  };
}

function surfaceState(state: { depthMask?: boolean }, overlay = false): object {
  let states = surfaceStates.get(state);
  if (!states) {
    states = {
      ground: RenderState.fromCache({ ...state, depthMask: false }),
      overlay: RenderState.fromCache({
        ...state,
        depthMask: false,
        depthTest: { enabled: false },
      }),
    };
    surfaceStates.set(state, states);
  }
  return overlay ? states.overlay : states.ground;
}

type FrameCommand = NonNullable<RenderFrameState['commandList']>[number] & {
  cull?: boolean;
  uniformMap?: Record<string, () => unknown>;
  renderState?: { depthMask?: boolean };
};

interface DrawCommandEntry {
  command: FrameCommand;
  batch: NonNullable<ReturnType<typeof drawBatchForOwner>>;
  layer: number;
  promotionLayer: number;
  phase: number;
  tile?: number;
  order: number;
  surfaceOverlay: boolean;
  sourceState?: FrameCommand['renderState'];
  preparedState?: FrameCommand['renderState'];
  extrusion?: { depth: NativeCommand; states: ReturnType<typeof extrusionState>; translucent: boolean };
}

function commandBatch(command: { owner?: object }): ReturnType<typeof drawBatchForOwner> {
  return drawBatchForOwner(command) ?? drawBatchForOwner(command.owner);
}

function paintOrder(a: DrawCommandEntry, b: DrawCommandEntry): number {
  const layerDifference = a.layer - b.layer;
  if (layerDifference !== 0) {
    return layerDifference;
  }
  const phaseDifference = a.phase - b.phase;
  if (phaseDifference !== 0)
    return phaseDifference;
  if (a.tile !== undefined && b.tile !== undefined) {
    const tileDifference = b.tile - a.tile;
    if (tileDifference !== 0) {
      return tileDifference;
    }
  }
  return a.order - b.order;
}

function symbolOrder(a: DrawCommandEntry, b: DrawCommandEntry): number {
  return a.layer - b.layer || a.order - b.order;
}

function preservePickDepth(command: DerivedCommand | undefined, colorState: NonNullable<DerivedCommand['renderState']>): void {
  const pick = command?.derivedCommands?.picking?.pickCommand;
  const state = pick?.renderState;
  if (!pick || !state)
    return;
  // Native caches pick state by shader, so layer reordering can change the
  // color command's depth policy while its existing pick state stays stale.
  if (state.depthMask || state.depthTest?.enabled !== colorState.depthTest?.enabled || state.depthTest?.func !== colorState.depthTest?.func)
    pick.renderState = RenderState.fromCache({ ...state, depthMask: false, depthTest: colorState.depthTest });
}

function enableExtrusionPickColor(command: DerivedCommand | undefined): void {
  const pick = command?.derivedCommands?.picking?.pickCommand;
  if (!pick?.renderState)
    return;
  let state = extrusionPickStates.get(pick.renderState);
  if (!state) {
    state = RenderState.fromCache({
      ...pick.renderState,
      depthMask: true,
      colorMask: {
        red: true,
        green: true,
        blue: true,
        alpha: true,
      },
    });
    extrusionPickStates.set(pick.renderState, state);
    extrusionPickStates.set(state, state);
  }
  pick.renderState = state;
}

function extrusionIdCommand(source: NativeCommand, scene: VisibleScene): NativeCommand {
  // Native owns geometry, shaders and its real picking derivatives. This
  // separate cached command participates only in selected-ID rendering;
  // its ordinary color draw contributes neither color nor scene depth.
  let replay = extrusionIdCommands.get(source);
  if (!replay) {
    replay = new DrawCommandReplay(source);
    extrusionIdCommands.set(source, replay);
  }
  const command = replay.update(source) as NativeCommand;
  let state = extrusionIdStates.get(source.renderState!);
  if (!state) {
    state = RenderState.fromCache({
      ...source.renderState,
      depthMask: false,
      blending: { enabled: false },
      colorMask: {
        red: false,
        green: false,
        blue: false,
        alpha: false,
      },
    });
    extrusionIdStates.set(source.renderState!, state);
  }
  command.renderState = state;
  replay.command.castShadows = false;
  // Native also checks changes to log depth, HDR and shadows. Preserve its
  // clean-command fast path without skipping that scene-level validation.
  scene.updateDerivedCommands!(command);
  enableExtrusionPickColor(command as DerivedCommand);
  enableExtrusionPickColor((command as DerivedCommand).derivedCommands?.logDepth?.command);
  return command;
}

/** Own reusable command preparation and ordering for one tileset. */
export class DrawCommands {
  private readonly _atlas = new TerrainAtlas();
  private readonly _raised = new WeakMap<object, { replay: DrawCommandReplay; bounds: BoundingSphere }>();
  private readonly _lineVisibility = new LineVisibility();
  private readonly _batches = new LineBatches();

  private _lineMercatorProjection = 0;
  private readonly _lineProjectionUniform = () => this._lineMercatorProjection;

  private readonly _records = new WeakMap<object, DrawCommandEntry>();

  private readonly _entries: Array<DrawCommandEntry | undefined> = [];

  private readonly _paint: DrawCommandEntry[] = [];

  private readonly _symbols: DrawCommandEntry[] = [];

  private readonly _paintSlots: number[] = [];

  private readonly _symbolSlots: number[] = [];

  private readonly _extrusionLayers = new Map<string, DrawCommandEntry[]>();

  private readonly _prepared: FrameCommand[] = [];

  private readonly _extrusionDepth = new ExtrusionDepthPass();

  private readonly _compositedLayers = new Set<string>();

  destroy(): void {
    this._atlas.destroy();
    this._extrusionDepth.destroy();
    this._batches.destroy();
  }

  /** Native terrain commands arrive after the owner's ordered slots prepare. */
  finishSurfaceCommand(command: ReplayDrawCommand, frame: RenderFrameState, scene: { updateDerivedCommands?: (command: object) => void }): void {
    if (!frame.passes?.pick || !scene.updateDerivedCommands)
      return;
    scene.updateDerivedCommands(command);
    const derived = command as DerivedCommand;
    if (derived.renderState) {
      preservePickDepth(derived, derived.renderState);
      preservePickDepth(derived.derivedCommands?.logDepth?.command, derived.renderState);
    }
  }

  visibleLineRange<T extends ReplayDrawCommand>(command: T, occlusion: TerrainOcclusion): T | null | undefined {
    if (command.uniformMap?.u_cvtNodes !== this._atlas.uniforms.u_cvtNodes || !this._atlas.extent)
      return;
    return this._lineVisibility.visibleRange(command, this._atlas, occlusion);
  }

  get gpuBytes(): number {
    return this._extrusionDepth.memoryBytes + this._atlas.memoryBytes + this._batches.memoryBytes;
  }

  private _prepareSurfaceState(record: DrawCommandEntry): void {
    const state = record.command.renderState;
    // Native canonicalizes equal states. A prepared overlay can be another
    // command's original state, so its role belongs to this entry, not the
    // shared object. Accept a producer's fresh state before applying policy.
    if (state !== record.preparedState)
      record.sourceState = state;
    if (record.sourceState)
      record.command.renderState = surfaceState(record.sourceState, record.surfaceOverlay);
    record.preparedState = record.command.renderState;
  }

  prepare(
    frameState: RenderFrameState,
    firstCommand: number,
    mode: SceneMode,
    visibility: DrawVisibility,
    scene?: VisibleScene,
    terrain?: TerrainHeights,
    allowBatchUpload = true,
  ): void {
    this._lineMercatorProjection = (frameState.mapProjection ?? frameState.camera._scene?.mapProjection) instanceof WebMercatorProjection
      ? 1
      : 0;
    const commands = frameState.commandList;
    if (!commands) {
      return;
    }
    try {
      this._lineVisibility.prepare(frameState, mode, scene);
      let atlasReady = false;
      let lastGeometryLayer = -1;
      const { firstExtrusionLayerId, retainedStyle } = visibility;
      const firstExtrusionLayer = firstExtrusionLayerId === undefined
        ? Infinity
        : visibility.layerOrder.get(firstExtrusionLayerId) ?? Infinity;
      const retainedFirstExtrusionLayer = retainedStyle?.firstExtrusionLayerId === undefined
        ? Infinity
        : retainedStyle.layerOrder.get(retainedStyle.firstExtrusionLayerId) ?? Infinity;
      let write = firstCommand;
      for (let index = firstCommand; index < commands.length; index++) {
        const source = commands[index];
        const batch = commandBatch(source);
        if (batch && visibility.hides(batch)) {
          continue;
        }
        // Native preparation and paint have already run. Zero uniform paint
        // needs neither a color command nor a pick command this frame.
        const uniforms = linePaintForOwner(source.owner);
        if (uniforms && (uniforms.width <= 0 || uniforms.color.alpha <= 0)) {
          continue;
        }
        let command = source as FrameCommand;
        if (batch && batch.kind !== 'symbol' && batch.kind !== 'background' && batch.kind !== 'fill') {
          if (!atlasReady) {
            this._atlas.update(frameState, mode === SceneMode.SCENE3D
              ? terrain
              : undefined);
            atlasReady = true;
          }
          const bounds = (source as ReplayDrawCommand).boundingVolume;
          if ((batch.kind === 'line' || batch.kind === 'dash')
            && this._lineVisibility.outside(bounds, uniforms, uniformLineExtentForOwner(source.owner), this._atlas)) {
            continue;
          }
          if (this._atlas.extent > 0 && bounds) {
            let raised = this._raised.get(source);
            if (!raised) {
              raised = {
                replay: new DrawCommandReplay(source),
                bounds: new BoundingSphere(),
              };
              this._raised.set(source, raised);
            }
            BoundingSphere.clone(bounds, raised.bounds);
            raised.bounds.radius += this._atlas.extent;
            command = raised.replay.update(source, raised.bounds) as FrameCommand;
          }
          if (command.uniformMap?.u_cvtNodes !== this._atlas.uniforms.u_cvtNodes) {
            command.uniformMap = {
              ...command.uniformMap,
              ...this._atlas.uniforms,
            };
          }
        }
        const extrusion = batch?.kind === 'extrusion' && command.renderState
          ? {
              ...extrusionCommand(command as NativeCommand),
              states: extrusionState(command.renderState),
              translucent: source.pass === Pass.TRANSLUCENT,
            }
          : undefined;
        if (extrusion) {
          command = extrusion.color;
        }
        else if (command.owner instanceof BufferPolygonCollection) {
          command = paintCommand(command as NativeCommand);
        }
        const clip = (uniforms?.clip ?? tileClipForOwner(command.owner))?.bind(frameState);
        if (clip && !uniforms && command.uniformMap?.u_line_clip_planar !== clip.u_line_clip_planar) {
          command.uniformMap = {
            ...command.uniformMap,
            ...clip,
          };
        }
        if (uniforms && (command.uniformMap?.u_line_width !== uniforms.widthUniform || command.uniformMap?.u_line_mercator_projection !== this._lineProjectionUniform)) {
          command.uniformMap = {
            ...command.uniformMap,
            ...clip,
            u_line_width: uniforms.widthUniform,
            u_line_shape: uniforms.shapeUniform,
            u_line_color: uniforms.colorUniform,
            u_line_meters_per_pixel: uniforms.metersPerPixelUniform,
            u_line_mercator_projection: this._lineProjectionUniform,
          };
        }
        let record: DrawCommandEntry | undefined;
        if (batch) {
          // A retained source still owns its old style.
          const heldStyle = visibility.retainedStyleOf(batch);
          const layer = (heldStyle?.layerOrder ?? visibility.layerOrder).get(batch.layerId);
          record = this._records.get(source);
          if (!record) {
            record = {
              command,
              batch,
              layer: 0,
              promotionLayer: 0,
              phase: 0,
              order: 0,
              surfaceOverlay: false,
            };
            this._records.set(source, record);
          }
          record.command = command;
          record.batch = batch;
          record.layer = layer ?? Number.MAX_SAFE_INTEGER;
          record.promotionLayer = layer ?? -1;
          record.phase = batch.kind === 'fill-outline' && batch.explicit
            ? 1
            : 0;
          record.tile = batch.tileId
            ? visibility.tileRanks.get(batch.tileId)
            : undefined;
          record.order = index;
          record.surfaceOverlay = record.layer > (heldStyle ? retainedFirstExtrusionLayer : firstExtrusionLayer);
          record.extrusion = extrusion;
          if (batch.kind !== 'symbol') {
            lastGeometryLayer = Math.max(lastGeometryLayer, record.promotionLayer);
          }
        }
        this._entries.push(record);
        commands[write++] = command;
      }
      if (!atlasReady && frameState.passes?.render)
        this._atlas.destroy();
      commands.length = write;
      if (!frameState.passes?.render && !frameState.passes?.pick) {
        return;
      }

      // OVERLAY is collected once after both 2D date-line viewports. Only
      // visible symbols above all geometry can leave the in-frustum paint pass.
      const promoteSymbols = frameState.passes.render && mode !== SceneMode.SCENE2D && frameState.cullingVolume && scene?.isVisible;
      const occluder = mode === SceneMode.SCENE3D
        ? frameState.occluder
        : undefined;
      write = firstCommand;
      for (let index = firstCommand; index < commands.length; index++) {
        const command = commands[index];
        const record = this._entries[index - firstCommand];
        if (record?.batch.kind === 'symbol') {
          // Decide the final pass once. Resetting a stable OVERLAY command to
          // OPAQUE first invalidates Native's cached derivatives every frame.
          let symbolPass = Pass.OPAQUE;
          if (promoteSymbols && scene?.isVisible) {
            if (!scene.isVisible(frameState.cullingVolume, command, occluder))
              continue;
            if (record.promotionLayer > lastGeometryLayer)
              symbolPass = Pass.OVERLAY;
          }
          command.pass = symbolPass;
        }
        commands[write] = command;
        this._entries[write - firstCommand] = record;
        if (record) {
          if (command.pass === Pass.OVERLAY) {
            this._symbols.push(record);
            this._symbolSlots.push(write);
          }
          else if (command.pass === Pass.OPAQUE || command.pass === Pass.TRANSLUCENT) {
            // Native pass selection does not define MapLibre paint order.
            command.pass = Pass.OPAQUE;
            this._paint.push(record);
            this._paintSlots.push(write);
          }
        }
        write++;
      }
      commands.length = write;
      this._entries.length = write - firstCommand;
      this._paint.sort(paintOrder);
      this._symbols.sort(symbolOrder);
      for (let index = 0; index < this._paint.length; index++) {
        const slot = this._paintSlots[index];
        const record = this._paint[index];
        commands[slot] = record.command;
        this._entries[slot - firstCommand] = record;
      }
      for (let index = 0; index < this._symbols.length; index++) {
        const slot = this._symbolSlots[index];
        const record = this._symbols[index];
        commands[slot] = record.command;
        this._entries[slot - firstCommand] = record;
        this._prepareSurfaceState(record);
      }
      for (const record of this._paint) {
        if (!record.extrusion) {
          // MapLibre's opaque-pass cutoff is its first 3D layer. Later
          // surfaces follow paint order above buildings, while earlier ones
          // retain scene depth and never write it for subsequent surfaces.
          this._prepareSurfaceState(record);
          continue;
        }
        const id = record.batch.layerId;
        let layer = this._extrusionLayers.get(id);
        if (!layer) {
          layer = [];
          this._extrusionLayers.set(id, layer);
        }
        layer.push(record);
      }
      for (const records of this._extrusionLayers.values()) {
        for (const record of records) {
          const extrusion = record.extrusion!;
          record.command.renderState = extrusion.states.opaque;
          extrusion.depth.renderState = extrusion.states.offscreen;
        }
      }
      if (frameState.passes.render && !frameState.passes.pick) {
        // A layer's owned compositor retains all owners together across
        // Native's independent depth frustums and resolves coincident faces
        // without borrowing scene stencil bits or accumulating surface alpha.
        for (let index = firstCommand; index < commands.length; index++) {
          const record = this._entries[index - firstCommand];
          if (record?.extrusion) {
            if (this._compositedLayers.has(record.batch.layerId))
              continue;
            const layer = this._extrusionLayers.get(record.batch.layerId);
            if (layer) {
              if (layer.some(entry => entry.extrusion!.translucent)) {
                if (!scene?.updateDerivedCommands)
                  throw new Error('Extrusion compositor requires the owning Native scene');
                this._compositedLayers.add(record.batch.layerId);
                this._prepared.push(this._extrusionDepth.prepare(record.batch.layerId, layer.map(entry => entry.extrusion!.depth), frameState, scene as unknown as ExtrusionDepthScene) as FrameCommand);
                // Native sets this flag from PostProcessStageCollection's
                // actual selected feature list. ClearCommand compositors
                // have no Native ID derivatives, so retain each source's
                // real geometry solely for that selected-ID pass.
                if ((frameState.passes as { postProcess?: boolean }).postProcess) {
                  for (const entry of layer)
                    this._prepared.push(extrusionIdCommand(entry.command as NativeCommand, scene));
                }
                continue;
              }
            }
          }
          if (record && (record.batch.kind === 'line' || record.batch.kind === 'dash')
            && this._lineVisibility.appendVisible(record.command, linePaintForOwner(record.command.owner), uniformLineExtentForOwner(record.command.owner), this._atlas, this._prepared)) {
            continue;
          }
          this._prepared.push(commands[index]);
        }
        this._batches.combine(this._prepared, frameState, mode, allowBatchUpload);
        for (let index = 0; index < this._prepared.length; index++)
          commands[firstCommand + index] = this._prepared[index];
        commands.length = firstCommand + this._prepared.length;
        this._extrusionDepth.retain(this._compositedLayers);
      }
      if (frameState.passes.pick && scene?.updateDerivedCommands) {
        for (const record of this._entries) {
          if (!record || record.batch.kind === 'extrusion') {
            continue;
          }
          // Derive through Native before command collection, then preserve
          // surface depth state for ordinary and logarithmic-depth picking.
          scene.updateDerivedCommands(record.command);
          const derived = record.command as DerivedCommand;
          if (derived.renderState) {
            preservePickDepth(derived, derived.renderState);
            preservePickDepth(derived.derivedCommands?.logDepth?.command, derived.renderState);
          }
        }
      }
    }
    finally {
      // Scratch must not keep commands or their retired owners alive between
      // frames. Cached records survive only as long as their actual command.
      this._entries.length = 0;
      this._paint.length = 0;
      this._symbols.length = 0;
      this._paintSlots.length = 0;
      this._symbolSlots.length = 0;
      this._extrusionLayers.clear();
      this._prepared.length = 0;
      this._compositedLayers.clear();
    }
  }
}

import type { Style } from '../style/style';
import type { Tile } from '../tile/tile';
import type { WorkerChannel } from '../worker/worker-channel';
import { AbortError, isAbortError } from '../util/abort-error';

/** One attempt of a tile load, handed to the source that builds its worker request. */
export interface TileLoadAttempt {
  /** Passed to `sendAsync` so cancellation also aborts the worker side. */
  readonly controller: AbortController;
  /**
   * The worker channel this attempt sends to. It may differ from `tile.channel`,
   * which keeps naming the worker that holds the retained data.
   */
  channel?: WorkerChannel;
  /**
   * Awaits a dependency of the attempt. Cancellation settles it even when the
   * dependency ignores the AbortSignal; a reload request or a new source parse
   * state arriving meanwhile restarts the load with a fresh attempt.
   */
  step: <Value>(value: Value | PromiseLike<Value>) => Promise<Value>;
}

interface TileLoadsOptions<Result> {
  source: string;
  style: Style;
  removed: () => boolean;
  /** Builds and sends one worker request, then applies its result to the tile. */
  attempt: (tile: Tile, attempt: TileLoadAttempt) => Promise<Result>;
  /** Handles a current failure; rethrows by default. */
  fail?: (tile: Tile, error: unknown) => Result | undefined;
}

/** Thrown by `step` when the attempt's inputs went out of date; never leaves this module. */
class SupersededAttempt extends Error {}

/** One cancellable load lease; every coalesced caller waits for its latest version. */
class TileLoadRequest<Result> implements TileLoadAttempt {
  readonly controller = new AbortController();
  channel?: WorkerChannel;
  readonly promise: Promise<Result | undefined>;
  private _version = 0;
  private _attemptVersion = 0;
  private _attemptParseState?: ReturnType<Style['getSourceParseState']>;

  private readonly _tile: Tile;
  private readonly _options: TileLoadsOptions<Result>;

  constructor(tile: Tile, options: TileLoadsOptions<Result>) {
    this._tile = tile;
    this._options = options;
    this.promise = Promise.resolve().then(() => this._run());
  }

  /** A reload arrived while this load was in flight; its result must reflect the newer request. */
  restart(): void {
    this._version++;
  }

  async step<Value>(value: Value | PromiseLike<Value>): Promise<Value> {
    const result = await this._wait(value);
    if (this._cancelled())
      throw new AbortError(this.controller.signal.reason);
    if (this._superseded())
      throw new SupersededAttempt();
    return result;
  }

  private async _run(): Promise<Result | undefined> {
    const { style, source } = this._options;
    while (!this._cancelled()) {
      this._attemptVersion = this._version;
      const parseState = style.getSourceParseState(source);
      this._attemptParseState = parseState;
      try {
        await this.step(parseState.ready);
        return await this._options.attempt(this._tile, this);
      }
      catch (err) {
        if (this._cancelled() || isAbortError(err))
          return undefined;
        if (this._superseded())
          continue;
        if (!this._options.fail)
          throw err;
        return this._options.fail(this._tile, err);
      }
    }
    return undefined;
  }

  private _cancelled(): boolean {
    return this._options.removed() || this._tile.aborted || this.controller.signal.aborted;
  }

  private _superseded(): boolean {
    return this._attemptVersion !== this._version
      || this._attemptParseState !== this._options.style.getSourceParseState(this._options.source);
  }

  private _wait<Value>(value: Value | PromiseLike<Value>): Promise<Value> {
    const signal = this.controller.signal;
    if (signal.aborted)
      return Promise.reject(new AbortError(signal.reason));
    return new Promise<Value>((resolve, reject) => {
      const abort = () => reject(new AbortError(signal.reason));
      signal.addEventListener('abort', abort, { once: true });
      Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }
}

/**
 * The worker-backed tile loads of one source. A load restarts when a reload
 * coalesces into it or the source's parse state changes, settles quietly when
 * the tile, the load or the source is cancelled, and reports only current
 * failures.
 */
export class TileLoads<Result> {
  private readonly _requests = new Map<Tile, TileLoadRequest<Result>>();

  private readonly _options: TileLoadsOptions<Result>;

  constructor(options: TileLoadsOptions<Result>) {
    this._options = options;
  }

  load(tile: Tile): Promise<Result | undefined> {
    if (this._options.removed() || tile.aborted)
      return Promise.resolve(undefined);
    const active = this._requests.get(tile);
    if (active) {
      active.restart();
      return active.promise;
    }
    const request = new TileLoadRequest(tile, this._options);
    this._requests.set(tile, request);
    const finish = () => {
      if (this._requests.get(tile) === request)
        this._requests.delete(tile);
    };
    void request.promise.then(finish, finish);
    return request.promise;
  }

  /** The channel the tile's active load sends to, if it has chosen one. */
  activeChannel(tile: Tile): WorkerChannel | undefined {
    return this._requests.get(tile)?.channel;
  }

  abort(tile: Tile): void {
    this._requests.get(tile)?.controller.abort();
  }

  abortAll(): void {
    for (const request of this._requests.values())
      request.controller.abort();
  }
}

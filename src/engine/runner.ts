// Time travel on top of the simulation: snapshots every N ticks, replay to any tick,
// a determinism check (state hash compared on replay), live chaos recorded as input,
// and the append-only telemetry/request-log stores.

import { hashString } from './prng';
import { compileScripts, type CompiledScript } from './scripts';
import { Sim, type SimState } from './sim';
import type { Bucket, ChaosAction, InputEvent, LogEntry, Scenario } from './types';

export const SNAPSHOT_EVERY = 500;
export const LOG_CAP_BYTES = 256 * 1024 * 1024;

interface Snap {
  state: SimState;
  hash: string;
}

export class Runner {
  readonly sc: Scenario;
  readonly inputs: InputEvent[];
  readonly sim: Sim;
  readonly series: Bucket[] = [];
  log: LogEntry[] = [];
  readonly maxTick: number;
  frontier = 0;
  nondeterministic: string | null = null;
  compileErrors: string[] = [];
  logBytes = 0;
  sampling = false;
  logCapBytes: number;
  private snaps = new Map<number, Snap>();
  private live = true;
  private scripts: CompiledScript[];

  constructor(sc: Scenario, inputs: InputEvent[] = [], opts: { logCapBytes?: number } = {}) {
    this.sc = sc;
    this.inputs = inputs.slice();
    this.logCapBytes = opts.logCapBytes ?? LOG_CAP_BYTES;
    const { scripts, errors } = compileScripts(sc.scripts);
    this.scripts = scripts;
    this.compileErrors = errors;
    this.sim = new Sim(
      sc,
      {
        onBucket: (b) => {
          if (b.index === this.series.length) this.series.push(b);
        },
        onLog: (e) => this.appendLog(e),
        series: () => this.series,
      },
      scripts,
    );
    this.sim.clearInputChaos(this.inputs);
    this.maxTick = Math.max(1, Math.floor(sc.durationMs / sc.tickMs));
  }

  /** Free the script sandboxes (WebAssembly memory is not garbage-collected). */
  dispose() {
    for (const s of this.scripts) s.dispose?.();
  }

  get tick(): number {
    return this.sim.s.tick;
  }

  get bucketCount(): number {
    return this.sim.s.bucketIndex;
  }

  private appendLog(e: LogEntry) {
    if (!this.live) return; // replaying ground we already logged
    const bytes = 220 + e.hops.length * 48 + e.path.length * 16;
    if (this.logBytes + bytes > this.logCapBytes) this.sampling = true;
    if (this.sampling && e.status < 400 && e.id % 100 !== 0) return; // keep every error + 1% of successes
    this.logBytes += bytes;
    this.log.push(e);
  }

  hash(): string {
    this.syncScripts();
    return hashString(JSON.stringify(this.sim.s));
  }

  /** Copy each script's ctx.state out of its sandbox, so snapshots, hashes and readers see it. */
  private syncScripts() {
    for (const s of this.scripts) s.sync?.(this.sim.s.scriptState[s.id]);
  }

  /** Advance exactly one tick. */
  private forward() {
    const t = this.sim.s.tick;
    if (t % SNAPSHOT_EVERY === 0) {
      this.syncScripts();
      const existing = this.snaps.get(t);
      if (!existing) {
        this.snaps.set(t, { state: structuredClone(this.sim.s), hash: this.hash() });
      } else if (t < this.frontier && !this.nondeterministic) {
        const h = this.hash();
        if (h !== existing.hash) {
          const names = this.sc.scripts.map((s) => s.name);
          this.nondeterministic = names.length
            ? `State at tick ${t} differs on replay. Likely cause: script ${names.map((n) => `"${n}"`).join(', ')} keeps state outside ctx.state or uses a hidden source of randomness.`
            : `State at tick ${t} differs on replay (engine bug).`;
        }
      }
    }
    this.live = t >= this.frontier;
    this.sim.step();
    if (this.sim.s.tick > this.frontier) this.frontier = this.sim.s.tick;
  }

  /** Move to `target` ticks. Going back restores the nearest snapshot and replays. */
  seek(target: number) {
    target = Math.max(0, Math.min(this.maxTick, Math.floor(target)));
    if (target < this.sim.s.tick) {
      let k = Math.floor(target / SNAPSHOT_EVERY) * SNAPSHOT_EVERY;
      while (k > 0 && !this.snaps.has(k)) k -= SNAPSHOT_EVERY;
      const snap = this.snaps.get(k)!;
      this.sim.s = structuredClone(snap.state);
    }
    while (this.sim.s.tick < target) this.forward();
    this.syncScripts();
  }

  stepBy(delta: number) {
    this.seek(this.sim.s.tick + delta);
  }

  /** Jump to the end of the tick that holds the next scheduled event. */
  nextEvent() {
    const t = this.sim.nextEventTime();
    if (t === null) return this.stepBy(1);
    const target = Math.max(this.sim.s.tick + 1, Math.floor(t / this.sc.tickMs) + 1);
    this.seek(target);
  }

  /** Run up to `n` ticks forward (used by play). Returns ticks actually run. */
  run(n: number): number {
    let i = 0;
    while (i < n && this.sim.s.tick < this.maxTick) { this.forward(); i++; }
    this.syncScripts();
    return i;
  }

  /**
   * Record a live chaos action at the current tick. Anything computed after this tick is
   * no longer valid, so the future is discarded and recomputed with the new input.
   */
  addInput(action: ChaosAction): InputEvent {
    const t = this.sim.s.tick;
    const ev: InputEvent = { tick: t, action: { ...action, atMs: t * this.sc.tickMs } };
    this.inputs.push(ev);
    this.truncateAfter(t);
    this.sim.clearInputChaos(this.inputs);
    return ev;
  }

  private truncateAfter(t: number) {
    this.frontier = t;
    for (const k of Array.from(this.snaps.keys())) if (k > t) this.snaps.delete(k);
    const keepBuckets = Math.floor(t / this.sim.ticksPerBucket);
    if (this.series.length > keepBuckets) this.series.length = keepBuckets;
    const tMs = t * this.sc.tickMs;
    this.log = this.log.filter((e) => e.endMs < tMs);
    this.logBytes = this.log.reduce((acc, e) => acc + 220 + e.hops.length * 48 + e.path.length * 16, 0);
    this.sampling = this.logBytes > this.logCapBytes;
  }

  /** Buckets visible at the current tick. */
  visibleSeries(): Bucket[] {
    return this.series.slice(0, Math.min(this.series.length, this.sim.s.bucketIndex));
  }

  visibleLog(): LogEntry[] {
    const tMs = this.sim.s.tick * this.sc.tickMs;
    // the log is sorted by end time, so binary search the cut
    let lo = 0, hi = this.log.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.log[mid].endMs < tMs) lo = mid + 1;
      else hi = mid;
    }
    return this.log.slice(0, lo);
  }

  scriptErrors(): string[] {
    return [...this.compileErrors, ...this.sim.s.scriptErrors];
  }
}

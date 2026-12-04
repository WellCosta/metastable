// Bridge between React and the engine worker. Holds the latest frame in a tiny external store.

import { useSyncExternalStore } from 'react';
import workerUrl from '../engine/worker.ts?worker&url';
import type { Cmd, LogFilter } from '../engine/worker';
import type { Bucket, ChaosAction, InputEvent, LogEntry, Scenario } from '../engine/types';

export interface NodeView {
  up: boolean;
  queue: number;
  slots: number;
  memMB: number;
  coresBusy: number;
}

export interface SimView {
  ready: boolean;
  tick: number;
  maxTick: number;
  frontier: number;
  tickMs: number;
  bucketCount: number;
  playing: boolean;
  series: Bucket[]; // every bucket computed so far (may run past the current tick)
  nodes: Record<string, NodeView | null>;
  logCount: number;
  sampling: boolean;
  nondeterministic: string | null;
  scriptErrors: string[];
  inputs: InputEvent[];
  scriptState: Record<string, any>;
  error: string | null;
}

const initial: SimView = {
  ready: false, tick: 0, maxTick: 1, frontier: 0, tickMs: 10, bucketCount: 0, playing: false, series: [], nodes: {},
  logCount: 0, sampling: false, nondeterministic: null, scriptErrors: [], inputs: [], scriptState: {}, error: null,
};

class SimClient {
  private worker: Worker;
  private view: SimView = initial;
  private listeners = new Set<() => void>();
  private pending = new Map<number, (v: any) => void>();
  private reqSeq = 1;
  private idleWaiters: Array<() => void> = [];

  constructor() {
    // Start the engine through a one-line blob: module that imports the real worker. A blob: worker
    // inherits the page's Content-Security-Policy; a worker loaded from a URL would not on GitHub Pages,
    // which cannot send CSP headers. So the engine also runs with connect-src 'none'.
    const entry = new URL(workerUrl, location.href).href;
    const boot = URL.createObjectURL(new Blob([`import ${JSON.stringify(entry)};`], { type: 'text/javascript' }));
    this.worker = new Worker(boot, { type: 'module' });
    this.worker.onmessage = (ev) => this.onMessage(ev.data);
  }

  private onMessage(m: any) {
    if (m.type === 'frame') {
      const series = m.reset ? m.buckets : this.view.series.slice(0, m.from).concat(m.buckets);
      this.view = {
        ready: true, tick: m.tick, maxTick: m.maxTick, frontier: m.frontier, tickMs: m.tickMs, bucketCount: m.bucketCount,
        playing: m.playing, series, nodes: m.nodes, logCount: m.logCount, sampling: m.sampling,
        nondeterministic: m.nondeterministic, scriptErrors: m.scriptErrors, inputs: m.inputs, scriptState: m.scriptState, error: null,
      };
      this.emit();
      if (!m.playing) {
        const w = this.idleWaiters;
        this.idleWaiters = [];
        w.forEach((f) => f());
      }
    } else if (m.type === 'log' || m.type === 'hash') {
      const f = this.pending.get(m.reqId);
      if (f) { this.pending.delete(m.reqId); f(m); }
    } else if (m.type === 'error') {
      this.view = { ...this.view, error: m.message };
      this.emit();
    }
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  get = () => this.view;

  send(c: Cmd) {
    this.worker.postMessage(c);
  }

  load(scenario: Scenario, inputs: InputEvent[] = []) {
    this.send({ type: 'load', scenario, inputs });
  }
  play(speed: number) { this.send({ type: 'play', speed }); }
  pause() { this.send({ type: 'pause' }); }
  seek(tick: number) { this.send({ type: 'seek', tick }); }
  step(delta: number) { this.send({ type: 'step', delta }); }
  nextEvent() { this.send({ type: 'nextEvent' }); }
  chaos(action: ChaosAction) { this.send({ type: 'chaos', action }); }

  log(filter: LogFilter, offset: number, limit: number): Promise<{ total: number; rows: LogEntry[] }> {
    const reqId = this.reqSeq++;
    return new Promise((res) => {
      this.pending.set(reqId, res);
      this.send({ type: 'log', reqId, filter, offset, limit });
    });
  }

  hash(): Promise<{ hash: string; tick: number }> {
    const reqId = this.reqSeq++;
    return new Promise((res) => {
      this.pending.set(reqId, res);
      this.send({ type: 'hash', reqId });
    });
  }

  /** Resolves on the next frame where the engine is not playing. */
  waitIdle(): Promise<void> {
    if (!this.view.playing && this.view.ready) return Promise.resolve();
    return new Promise((res) => this.idleWaiters.push(res));
  }
}

export const sim = new SimClient();

export function useSim(): SimView {
  return useSyncExternalStore(sim.subscribe, sim.get);
}

/** Buckets visible at the current tick. */
export function visible(v: SimView): Bucket[] {
  return v.series.slice(0, Math.min(v.series.length, v.bucketCount));
}

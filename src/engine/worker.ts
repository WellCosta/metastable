/// <reference lib="webworker" />
// Engine Web Worker: owns all simulation state. The UI sends commands and receives frames.

import { Runner } from './runner';
import { initScripting } from './scripts';
import type { ChaosAction, InputEvent, LogEntry, Scenario } from './types';

export type Cmd =
  | { type: 'load'; scenario: Scenario; inputs?: InputEvent[] }
  | { type: 'play'; speed: number }
  | { type: 'pause' }
  | { type: 'seek'; tick: number }
  | { type: 'step'; delta: number }
  | { type: 'nextEvent' }
  | { type: 'chaos'; action: ChaosAction }
  | { type: 'log'; reqId: number; filter: LogFilter; offset: number; limit: number }
  | { type: 'hash'; reqId: number };

export interface LogFilter {
  status: 'all' | '2xx' | '429' | '5xx' | 'errors';
  node: string;
  text: string;
}

let runner: Runner | null = null;
let playing = false;
let speed = 1;
let timer: ReturnType<typeof setTimeout> | null = null;
let sentLen = 0;
let resetSeries = true;
let carry = 0;

const post = (m: any) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

function frame() {
  if (!runner) return;
  const r = runner;
  const from = resetSeries ? 0 : sentLen;
  const buckets = r.series.slice(from);
  sentLen = r.series.length;
  const nodes: Record<string, any> = {};
  for (const n of r.sc.nodes) nodes[n.id] = r.sim.nodeView(n.id);
  post({
    type: 'frame',
    tick: r.tick,
    maxTick: r.maxTick,
    frontier: r.frontier,
    tickMs: r.sc.tickMs,
    bucketCount: r.bucketCount,
    playing,
    reset: resetSeries,
    from,
    buckets,
    nodes,
    logCount: r.visibleLog().length,
    sampling: r.sampling,
    nondeterministic: r.nondeterministic,
    scriptErrors: r.scriptErrors(),
    inputs: r.inputs,
    scriptState: r.sim.s.scriptState,
  });
  resetSeries = false;
}

function stop() {
  playing = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

function loop() {
  if (!runner || !playing) return;
  const start = performance.now();
  if (speed <= 0) {
    // max speed: run for ~30 ms of wall time per frame
    while (performance.now() - start < 30 && runner.tick < runner.maxTick) runner.run(10);
  } else {
    carry += (40 * speed) / runner.sc.tickMs;
    const n = Math.floor(carry);
    carry -= n;
    runner.run(n);
  }
  if (runner.tick >= runner.maxTick) stop();
  frame();
  if (playing) timer = setTimeout(loop, speed <= 0 ? 0 : 40);
}

function filterLog(entries: LogEntry[], f: LogFilter): LogEntry[] {
  return entries.filter((e) => {
    if (f.status === '2xx' && e.status >= 300) return false;
    if (f.status === '429' && e.status !== 429) return false;
    if (f.status === '5xx' && e.status < 500) return false;
    if (f.status === 'errors' && e.status < 400) return false;
    if (f.node && !e.path.includes(f.node)) return false;
    if (f.text && !e.type.toLowerCase().includes(f.text.toLowerCase())) return false;
    return true;
  });
}

// The script sandbox (QuickJS) loads in the background. Only loading a scenario that has scripts waits
// for it; commands still run in arrival order. If it fails to load, scripts report a compile error.
const scripting = initScripting().catch((e) => post({ type: 'error', message: `Script engine failed to load: ${e?.message ?? e}` }));
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = (ev: MessageEvent<Cmd>) => {
  const m = ev.data;
  queue = queue.then(async () => {
    if (m.type === 'load' && m.scenario.scripts?.length) await scripting;
    handle(m);
  });
};

function handle(m: Cmd) {
  try {
    switch (m.type) {
      case 'load':
        stop();
        runner?.dispose();
        runner = new Runner(m.scenario, m.inputs ?? []);
        sentLen = 0;
        resetSeries = true;
        frame();
        break;
      case 'play':
        if (!runner) return;
        speed = m.speed;
        if (!playing) {
          playing = true;
          carry = 0;
          if (runner.tick >= runner.maxTick) { playing = false; frame(); return; }
          loop();
        }
        break;
      case 'pause':
        stop();
        frame();
        break;
      case 'seek':
        stop();
        runner?.seek(m.tick);
        frame();
        break;
      case 'step':
        stop();
        runner?.stepBy(m.delta);
        frame();
        break;
      case 'nextEvent':
        stop();
        runner?.nextEvent();
        frame();
        break;
      case 'chaos':
        if (!runner) return;
        runner.addInput(m.action);
        resetSeries = true;
        frame();
        break;
      case 'log': {
        if (!runner) return;
        const all = filterLog(runner.visibleLog(), m.filter);
        const total = all.length;
        // newest first
        const rows = all.slice(Math.max(0, total - m.offset - m.limit), total - m.offset).reverse();
        post({ type: 'log', reqId: m.reqId, total, rows });
        break;
      }
      case 'hash':
        post({ type: 'hash', reqId: m.reqId, hash: runner ? runner.hash() : '', tick: runner?.tick ?? 0 });
        break;
    }
  } catch (e: any) {
    post({ type: 'error', message: e?.message ?? String(e) });
  }
}

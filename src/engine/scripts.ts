// Learner scripts.
//
// Scripts run behind the ScriptRuntime interface. The MVP implementation compiles code with
// `new Function` inside the engine worker and hides non-deterministic globals. It does NOT
// protect against infinite loops (agreed for the MVP); a QuickJS-WASM runtime with an
// instruction budget can implement the same interface later.
//
// Determinism contract (what makes ±1 tick stepping idempotent):
//  - time only from ctx.now, randomness only from ctx.random()
//  - state only in ctx.state (plain JSON, captured in snapshots)
//  - synchronous code only; delayed work via ctx.schedule(delayMs, 'handlerName', data)

import type { ScriptCfg } from './types';

export interface ScriptNodeHandle {
  id: string;
  up: boolean;
  queue: number;
  slotsUsed: number;
  memoryMB: number;
  set(opts: { cpuMultiplier?: number; leakKB?: number; gatewayRate?: number | null }): void;
}

export interface ScriptCtx {
  now: number;
  tick: number;
  state: any;
  random(): number;
  metrics: {
    window(name: string, ms: number, node?: string): number;
    rate(name: string, ms: number, node?: string): number;
  };
  node(id?: string): ScriptNodeHandle;
  emit(name: string, value: number): void;
  schedule(delayMs: number, handler: string, data?: any): void;
  log(msg: string): void;
}

export interface CompiledScript {
  id: string;
  name: string;
  nodeId: string | null;
  onRequest?: (ctx: ScriptCtx, req: any) => any;
  onTick?: (ctx: ScriptCtx) => void;
  handlers: Record<string, (...args: any[]) => any>;
}

export interface ScriptRuntime {
  load(cfg: ScriptCfg): CompiledScript;
}

const HIDDEN = [
  'Date', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'requestAnimationFrame',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'postMessage', 'self', 'globalThis', 'window', 'performance',
  'crypto', 'indexedDB', 'caches', 'navigator', 'location', 'Worker', 'Function',
];

const SAFE_MATH: Record<string, unknown> = {};
for (const k of Object.getOwnPropertyNames(Math)) {
  if (k === 'random') continue;
  SAFE_MATH[k] = (Math as any)[k];
}
SAFE_MATH.random = () => {
  throw new Error('Math.random is not allowed: use ctx.random()');
};
Object.freeze(SAFE_MATH);

export class FunctionScriptRuntime implements ScriptRuntime {
  load(cfg: ScriptCfg): CompiledScript {
    const names = cfg.code.match(/function\s+([A-Za-z_$][\w$]*)/g)?.map((m) => m.replace(/function\s+/, '')) ?? [];
    const exportsList = Array.from(new Set(names)).map((n) => `${JSON.stringify(n)}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ');
    const body = `"use strict";\n${cfg.code}\n;return { ${exportsList} };`;
    // eslint-disable-next-line no-new-func
    const factory = new Function(...HIDDEN, 'Math', body);
    const handlers = factory(...HIDDEN.map(() => undefined), SAFE_MATH) as Record<string, any>;
    const clean: Record<string, (...a: any[]) => any> = {};
    for (const k in handlers) if (typeof handlers[k] === 'function') clean[k] = handlers[k];
    return { id: cfg.id, name: cfg.name, nodeId: cfg.nodeId, onRequest: clean.onRequest, onTick: clean.onTick, handlers: clean };
  }
}

export function compileScripts(cfgs: ScriptCfg[], runtime: ScriptRuntime = new FunctionScriptRuntime()): { scripts: CompiledScript[]; errors: string[] } {
  const scripts: CompiledScript[] = [];
  const errors: string[] = [];
  for (const c of cfgs) {
    try {
      scripts.push(runtime.load(c));
    } catch (e: any) {
      errors.push(`[${c.name}] compile error: ${e?.message ?? String(e)}`);
    }
  }
  return { scripts, errors };
}

export const SCRIPT_TEMPLATE = `// Runs inside the simulation. Keep it deterministic:
// use ctx.now, ctx.random() and ctx.state only.
function onTick(ctx) {
  // every second, record the p99 trend of the last 5 s
  if (ctx.tick % 100 === 0) {
    ctx.state.samples = (ctx.state.samples || 0) + 1;
    ctx.emit('p99_trend', ctx.metrics.rate('p99', 5000));
  }
}

function onRequest(ctx, req) {
  // shed 10% of low-priority requests at random when the queue builds up
  if (req.priority === 'low' && ctx.node().queue > 50 && ctx.random() < 0.1) {
    ctx.state.shed = (ctx.state.shed || 0) + 1;
    return { reject: 429 };
  }
}
`;

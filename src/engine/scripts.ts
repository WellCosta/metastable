// Learner scripts.
//
// Scripts are untrusted code (they can arrive in a shared link), so they run in QuickJS compiled to
// WebAssembly: a separate JavaScript engine with its own heap. A script can only reach the `ctx`
// API bridged below: no network, storage, timers, page or host globals. A deterministic instruction
// budget stops runaway loops, and memory and stack are capped.
//
// Determinism contract (what makes ±1 tick stepping idempotent):
//  - time only from ctx.now, randomness only from ctx.random()
//  - state only in ctx.state (plain JSON, captured in snapshots)
//  - synchronous code only; delayed work via ctx.schedule(delayMs, 'handlerName', data)

import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant, type QuickJSHandle, type QuickJSWASMModule } from 'quickjs-emscripten-core';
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
  /** Copy ctx.state out of the sandbox into `state` (the host copy), if the script changed it. */
  sync?(state: any): void;
  dispose?(): void;
}

export interface ScriptRuntime {
  load(cfg: ScriptCfg): CompiledScript;
}

let qjs: QuickJSWASMModule | null = null;

/** Load the QuickJS WebAssembly module. Await it once before compiling scripts. */
export async function initScripting(): Promise<void> {
  if (!qjs) qjs = await newQuickJSWASMModuleFromVariant(variant);
}

// QuickJS calls the interrupt handler after a fixed number of bytecode operations (about 10k), so
// counting those calls is a deterministic instruction budget, unlike a wall-clock timeout.
const INTERRUPT_BUDGET = 500; // about 5 million operations per hook call
const MEMORY_LIMIT = 32 * 1024 * 1024;
const STACK_LIMIT = 512 * 1024;
const STOPPED = '__stopped'; // kept in ctx.state, so time travel restores it with the rest of the state

// Runs before the script: removes non-deterministic globals and defines `ctx` on top of host bridges.
const PRELUDE = `
delete globalThis.Date;
Math.random = function () { throw new Error('Math.random is not allowed: use ctx.random()'); };
var ctx = {
  now: 0, tick: 0, state: {},
  random: function () { return __random(); },
  metrics: {
    window: function (name, ms, node) { return __metric('window', name, ms, node); },
    rate: function (name, ms, node) { return __metric('rate', name, ms, node); },
  },
  node: function (id) { var n = __node(id); n.set = function (opts) { __nodeSet(n.id, opts); }; return n; },
  emit: function (name, value) { __emit(name, value); },
  schedule: function (delayMs, handler, data) { __schedule(delayMs, handler, data === undefined ? null : data); },
  log: function (msg) { __log(String(msg)); },
};
// One crossing per hook call: set the clock, unpack the JSON arguments and call the handler.
function __invoke(fn, now, tick, argsJson) {
  ctx.now = now;
  ctx.tick = tick;
  var args = argsJson === '' ? [] : JSON.parse(argsJson);
  args.unshift(ctx);
  return fn.apply(undefined, args);
}
`;

export class QuickJSScriptRuntime implements ScriptRuntime {
  load(cfg: ScriptCfg): CompiledScript {
    if (!qjs) throw new Error('the script engine is not loaded');
    const rt = qjs.newRuntime();
    rt.setMemoryLimit(MEMORY_LIMIT);
    rt.setMaxStackSize(STACK_LIMIT);
    let interrupts = 0;
    rt.setInterruptHandler(() => ++interrupts > INTERRUPT_BUDGET);
    const vm = rt.newContext();
    const owned: QuickJSHandle[] = [];
    const dispose = () => { for (const h of owned) if (h.alive) h.dispose(); vm.dispose(); rt.dispose(); };

    let host: ScriptCtx | null = null; // the host ctx of the hook call in progress
    const cur = (): ScriptCtx => { if (!host) throw new Error('ctx used outside a hook call'); return host; };
    const opt = (h: QuickJSHandle): string | undefined => { const v = vm.dump(h); return v == null ? undefined : String(v); };
    const message = (h: QuickJSHandle): string => { const e = vm.dump(h); h.dispose(); return e && typeof e === 'object' ? String(e.message ?? e) : String(e); };

    try {
      const bridges: Record<string, (...a: QuickJSHandle[]) => QuickJSHandle | void> = {
        __random: () => vm.newNumber(cur().random()),
        __metric: (kind, name, ms, node) => {
          const m = cur().metrics;
          const f = vm.getString(kind) === 'rate' ? m.rate : m.window;
          return vm.newNumber(f(vm.getString(name), vm.getNumber(ms), opt(node)));
        },
        __node: (id) => { const n = cur().node(opt(id)); return toVm({ id: n.id, up: n.up, queue: n.queue, slotsUsed: n.slotsUsed, memoryMB: n.memoryMB }); },
        __nodeSet: (id, opts) => { cur().node(opt(id)).set(vm.dump(opts) ?? {}); },
        __emit: (name, value) => { cur().emit(vm.getString(name), vm.getNumber(value)); },
        __schedule: (delay, handler, data) => { cur().schedule(vm.getNumber(delay), vm.getString(handler), vm.dump(data)); },
        __log: (msg) => { cur().log(vm.getString(msg)); },
      };
      for (const [name, fn] of Object.entries(bridges)) {
        const h = vm.newFunction(name, fn);
        vm.setProp(vm.global, name, h);
        h.dispose();
      }
      vm.unwrapResult(vm.evalCode(PRELUDE, 'prelude.js')).dispose();
      const jsonParse = vm.unwrapResult(vm.evalCode('JSON.parse'));
      owned.push(jsonParse);
      // Plain JSON values cross into the sandbox as JSON text: no host object is ever shared with it.
      function toVm(v: unknown): QuickJSHandle {
        const s = vm.newString(JSON.stringify(v ?? null));
        const r = vm.callFunction(jsonParse, vm.undefined, s);
        s.dispose();
        return vm.unwrapResult(r);
      }

      interrupts = 0;
      const loaded = vm.evalCode(cfg.code, `${cfg.name || 'script'}.js`);
      if (loaded.error) throw new Error(message(loaded.error));
      loaded.value.dispose();

      const ctxH = vm.getProp(vm.global, 'ctx');
      const invoke = vm.getProp(vm.global, '__invoke');
      owned.push(ctxH, invoke);
      // The sandbox holds the live ctx.state. The host copy (what snapshots, hashes and replay use) is
      // pushed in when the host object changes (first call, snapshot restore) and copied back by sync().
      let lastState: unknown;
      let dirty = false;
      let stopped = false;

      const wrap = (fn: QuickJSHandle) => (ctx: ScriptCtx, ...args: unknown[]) => {
        if (ctx.state !== lastState) {
          const s = toVm(ctx.state);
          vm.setProp(ctxH, 'state', s);
          s.dispose();
          lastState = ctx.state;
          stopped = !!ctx.state?.[STOPPED];
        }
        if (stopped) return undefined;
        host = ctx;
        const nowH = vm.newNumber(ctx.now), tickH = vm.newNumber(ctx.tick), argsH = vm.newString(args.length ? JSON.stringify(args) : '');
        interrupts = 0;
        const res = vm.callFunction(invoke, vm.undefined, fn, nowH, tickH, argsH);
        nowH.dispose(); tickH.dispose(); argsH.dispose();
        host = null;
        dirty = true;
        if (res.error) {
          const msg = message(res.error);
          if (interrupts > INTERRUPT_BUDGET) {
            stopped = true;
            const sH = vm.getProp(ctxH, 'state');
            if (vm.typeof(sH) === 'object') vm.setProp(sH, STOPPED, vm.true);
            sH.dispose();
            throw new Error('stopped: it ran past its budget of about 5 million operations in one call');
          }
          throw new Error(msg);
        }
        const out = vm.dump(res.value);
        res.value.dispose();
        return out;
      };

      const sync = (state: any) => {
        if (!dirty || state !== lastState || !state) return; // after a restore the host copy is the truth
        const sH = vm.getProp(ctxH, 'state');
        const next = vm.dump(sH);
        sH.dispose();
        for (const k of Object.keys(state)) delete state[k];
        if (next && typeof next === 'object' && !Array.isArray(next)) Object.assign(state, next);
        dirty = false;
      };

      const handlers: Record<string, (...a: any[]) => any> = {};
      const names = new Set(cfg.code.match(/function\s+([A-Za-z_$][\w$]*)/g)?.map((m) => m.replace(/function\s+/, '')) ?? []);
      for (const name of names) {
        const h = vm.getProp(vm.global, name);
        if (vm.typeof(h) === 'function') { owned.push(h); handlers[name] = wrap(h); } else h.dispose();
      }
      return { id: cfg.id, name: cfg.name, nodeId: cfg.nodeId, onRequest: handlers.onRequest, onTick: handlers.onTick, handlers, sync, dispose };
    } catch (e) {
      dispose();
      throw e;
    }
  }
}

export function compileScripts(cfgs: ScriptCfg[], runtime: ScriptRuntime = new QuickJSScriptRuntime()): { scripts: CompiledScript[]; errors: string[] } {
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

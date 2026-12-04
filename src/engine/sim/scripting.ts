// Script host: runs user script hooks and builds the `ctx` they see. The surface of `ctx` and the
// hooks is a frozen contract (docs/adr/0001-script-contract.md): keep it identical.

import type { CompiledScript, ScriptCtx } from '../scripts';
import type { Kernel } from './kernel';
import { memoryUsedMB, scriptQueueDepth } from './nodes';
import { round3 } from './state';
import { metricWindow } from './telemetry';

const MAX_SCRIPT_ERRORS = 50;

/** Run one hook (onRequest, onTick or a named handler). A throwing hook is logged and returns undefined. */
export function runHook(k: Kernel, sc: CompiledScript, hook: string, args: any[]): any {
  const fn = (sc as any)[hook] ?? sc.handlers[hook];
  if (typeof fn !== 'function') return undefined;
  try {
    return fn(scriptContext(k, sc), ...args);
  } catch (e: any) {
    recordScriptError(k, sc, `${hook}: ${e?.message ?? String(e)}`);
    return undefined;
  }
}

/** Every script's onTick, in scenario order. */
export function runTickHooks(k: Kernel) {
  for (const sc of k.scripts) if (sc.onTick) runHook(k, sc, 'onTick', []);
}

/** Event 'sched': a handler a script scheduled with ctx.schedule is due. */
export function runScheduledHandler(k: Kernel, d: { script: string; handler: string; data: any }) {
  const sc = k.scripts.find((x) => x.id === d.script);
  if (sc) runHook(k, sc, d.handler, [d.data]);
}

function scriptContext(k: Kernel, sc: CompiledScript): ScriptCtx {
  return {
    now: k.s.t,
    tick: k.s.tick,
    state: k.s.scriptState[sc.id],
    random: () => k.rnd('s:' + sc.id),
    metrics: {
      window: (name: string, ms: number, node?: string) => metricWindow(k, name, ms, node ?? sc.nodeId ?? undefined).avg,
      rate: (name: string, ms: number, node?: string) => metricWindow(k, name, ms, node ?? sc.nodeId ?? undefined).slope,
    },
    node: (id?: string) => {
      const nid = id ?? sc.nodeId ?? '';
      const rt = k.s.nodes[nid];
      const cfg = k.nodeCfg[nid];
      return {
        id: nid,
        up: rt ? rt.up : false,
        queue: rt ? scriptQueueDepth(rt) : 0,
        slotsUsed: rt ? rt.slotsUsed : 0,
        memoryMB: rt && cfg ? round3(memoryUsedMB(cfg, rt)) : 0,
        set(opts: { cpuMultiplier?: number; leakKB?: number; gatewayRate?: number | null }) {
          if (!rt) return;
          if (typeof opts.cpuMultiplier === 'number') rt.cpuMult = opts.cpuMultiplier;
          if (typeof opts.leakKB === 'number') rt.leakKB = opts.leakKB;
          if (opts.gatewayRate !== undefined) rt.rateOverride = opts.gatewayRate;
        },
      };
    },
    emit: (name: string, value: number) => { k.s.acc.custom[name] = value; },
    schedule: (delayMs: number, handler: string, data?: any) => {
      k.push(k.s.t + Math.max(0, delayMs), 'sched', 0, 0, '', { script: sc.id, handler, data: data === undefined ? null : JSON.parse(JSON.stringify(data)) });
    },
    log: (msg: string) => { recordScriptError(k, sc, 'log: ' + msg); },
  };
}

function recordScriptError(k: Kernel, sc: CompiledScript, msg: string) {
  const errs = k.s.scriptErrors;
  const line = `[${sc.name} @ ${round3(k.s.t)} ms] ${msg}`;
  if (errs.length < MAX_SCRIPT_ERRORS) errs.push(line);
}

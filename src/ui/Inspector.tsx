import { Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { hardware, KIND_LABEL, SIZES } from '../engine/defaults';
import type { CallPolicy, ChaosType, NodeCfg, Scenario, Size } from '../engine/types';
import { t } from './i18n';
import type { Selection } from './Canvas';

export type Mode = 'beginner' | 'advanced';

interface Props {
  scenario: Scenario;
  selection: Selection;
  mode: Mode;
  locked: boolean;
  onChange(f: (s: Scenario) => void): void;
  onSelect(s: Selection): void;
}

// ---------- small form controls ----------

export function Num(p: { label: string; value: number; onChange(v: number): void; testId: string; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <label className="field">
      <span>{p.label}</span>
      <span className="field-input">
        <input
          type="number"
          data-testid={p.testId}
          value={Number.isFinite(p.value) ? p.value : 0}
          step={p.step ?? 1}
          min={p.min}
          max={p.max}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            if (!Number.isNaN(v)) p.onChange(v);
          }}
        />
        {p.suffix && <em>{p.suffix}</em>}
      </span>
    </label>
  );
}

export function Sel<T extends string>(p: { label: string; value: T; options: Array<[T, string]>; onChange(v: T): void; testId: string }) {
  return (
    <label className="field">
      <span>{p.label}</span>
      <select data-testid={p.testId} value={p.value} onChange={(e) => p.onChange(e.target.value as T)}>
        {p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function Check(p: { label: string; checked: boolean; onChange(v: boolean): void; testId: string }) {
  return (
    <label className="field check">
      <input type="checkbox" data-testid={p.testId} checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      <span>{p.label}</span>
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="section">
      <div className="section-title">{title}</div>
      {children}
    </div>
  );
}

const PAYLOADS: Record<string, [number, number]> = { small: [1, 8], medium: [16, 128], large: [256, 2048] };

function payloadClass(p50: number): string {
  if (p50 <= 4) return 'small';
  if (p50 <= 64) return 'medium';
  return 'large';
}

// ---------- policy (timeout / retry / breaker) ----------

function PolicyFields({ policy, set, mode, tid }: { policy: CallPolicy; set(f: (p: CallPolicy) => void): void; mode: Mode; tid: string }) {
  const adv = mode === 'advanced';
  return (
    <Section title="Resilience">
      <Check label="Timeout" checked={policy.timeoutMs !== null} testId={`${tid}-timeout-on`} onChange={(v) => set((p) => { p.timeoutMs = v ? 1000 : null; })} />
      {policy.timeoutMs !== null && <Num label="Timeout" suffix="ms" value={policy.timeoutMs} testId={`${tid}-timeout`} min={1} onChange={(v) => set((p) => { p.timeoutMs = Math.max(1, v); })} />}
      <Num label="Max retries" value={policy.retry.maxRetries} min={0} max={10} testId={`${tid}-retries`} onChange={(v) => set((p) => { p.retry.maxRetries = Math.max(0, Math.round(v)); })} />
      {adv && (
        <>
          <Sel label="Backoff" value={policy.retry.backoff} options={[['none', 'Immediate'], ['exponential', 'Exponential']]} testId={`${tid}-backoff`} onChange={(v) => set((p) => { p.retry.backoff = v; })} />
          {policy.retry.backoff === 'exponential' && (
            <>
              <Num label="Backoff base" suffix="ms" value={policy.retry.baseMs} testId={`${tid}-backoff-base`} onChange={(v) => set((p) => { p.retry.baseMs = Math.max(0, v); })} />
              <Num label="Backoff max" suffix="ms" value={policy.retry.maxMs} testId={`${tid}-backoff-max`} onChange={(v) => set((p) => { p.retry.maxMs = Math.max(0, v); })} />
            </>
          )}
          <Sel label="Jitter" value={policy.retry.jitter} options={[['none', 'None'], ['full', 'Full jitter']]} testId={`${tid}-jitter`} onChange={(v) => set((p) => { p.retry.jitter = v; })} />
          <Num label="Retry budget" suffix="% of requests" value={policy.retry.budgetPct} min={0} testId={`${tid}-budget`} onChange={(v) => set((p) => { p.retry.budgetPct = Math.max(0, v); })} />
          <Check label="Circuit breaker" checked={policy.breaker.enabled} testId={`${tid}-breaker`} onChange={(v) => set((p) => { p.breaker.enabled = v; })} />
          {policy.breaker.enabled && (
            <>
              <Num label="Error threshold" suffix="%" value={Math.round(policy.breaker.errorThreshold * 100)} testId={`${tid}-breaker-threshold`} onChange={(v) => set((p) => { p.breaker.errorThreshold = Math.min(1, Math.max(0, v / 100)); })} />
              <Num label="Open for" suffix="ms" value={policy.breaker.openMs} testId={`${tid}-breaker-open`} onChange={(v) => set((p) => { p.breaker.openMs = Math.max(0, v); })} />
            </>
          )}
        </>
      )}
    </Section>
  );
}

// ---------- node inspector ----------

function HardwareFields({ n, set, mode }: { n: NodeCfg; set(f: (n: NodeCfg) => void): void; mode: Mode }) {
  const hw = n.hw!;
  return (
    <Section title="Hardware">
      <Sel<Size>
        label="Size"
        value={hw.size}
        testId="f-size"
        options={[['S', `S · ${SIZES.S.cores} cores · ${SIZES.S.memoryMB / 1024} GB`], ['M', `M · ${SIZES.M.cores} cores · ${SIZES.M.memoryMB / 1024} GB`], ['L', `L · ${SIZES.L.cores} cores · ${SIZES.L.memoryMB / 1024} GB`], ['custom', 'Custom']]}
        onChange={(v) => set((x) => { x.hw = v === 'custom' ? { ...x.hw!, size: 'custom' } : hardware(v); })}
      />
      {(mode === 'advanced' || hw.size === 'custom') && (
        <>
          <Num label="Cores" value={hw.cores} min={1} testId="f-cores" onChange={(v) => set((x) => { x.hw = { ...x.hw!, size: 'custom', cores: Math.max(1, Math.round(v)) }; })} />
          <Num label="Memory" suffix="MB" value={hw.memoryMB} min={64} step={256} testId="f-memory" onChange={(v) => set((x) => { x.hw = { ...x.hw!, size: 'custom', memoryMB: Math.max(64, v) }; })} />
          {n.kind === 'service' && <Num label="Worker slots" value={hw.workerSlots} min={1} testId="f-slots" onChange={(v) => set((x) => { x.hw = { ...x.hw!, size: 'custom', workerSlots: Math.max(1, Math.round(v)) }; })} />}
        </>
      )}
    </Section>
  );
}

function NodeInspector({ n, set, mode, scenario }: { n: NodeCfg; set(f: (n: NodeCfg) => void): void; mode: Mode; scenario: Scenario }) {
  const adv = mode === 'advanced';
  return (
    <>
      <label className="field">
        <span>Name</span>
        <input data-testid="f-label" value={n.label} onChange={(e) => set((x) => { x.label = e.target.value; })} />
      </label>
      {n.client && (() => {
        const c = n.client;
        const w = c.wave;
        return (
          <>
            <Section title="Traffic">
              <Sel label="Wave" value={w.shape} testId="f-wave" options={[['steady', 'Steady'], ['ramp', 'Ramp'], ['step', 'Step'], ['spike', 'Spike'], ['daily', 'Daily cycle'], ...(adv ? [['custom', 'Custom curve'] as ['custom', string]] : [])]} onChange={(v) => set((x) => { x.client!.wave.shape = v; })} />
              <Num label={w.shape === 'steady' ? 'Rate' : 'Base rate'} suffix="req/s" value={w.rps} min={0} testId="f-rps" onChange={(v) => set((x) => { x.client!.wave.rps = Math.max(0, v); })} />
              {w.shape !== 'steady' && w.shape !== 'custom' && (
                <>
                  <Num label="Peak rate" suffix="req/s" value={w.peakRps} min={0} testId="f-peak" onChange={(v) => set((x) => { x.client!.wave.peakRps = Math.max(0, v); })} />
                  {w.shape !== 'daily' && <Num label="Starts at" suffix="s" value={w.startMs / 1000} min={0} testId="f-wave-start" onChange={(v) => set((x) => { x.client!.wave.startMs = Math.max(0, v * 1000); })} />}
                  {w.shape !== 'step' && <Num label={w.shape === 'daily' ? 'Period' : 'Duration'} suffix="s" value={w.durationMs / 1000} min={1} testId="f-wave-duration" onChange={(v) => set((x) => { x.client!.wave.durationMs = Math.max(1000, v * 1000); })} />}
                </>
              )}
              {adv && w.shape === 'custom' && (
                <label className="field">
                  <span>Curve (second:rps, …)</span>
                  <input
                    data-testid="f-curve"
                    defaultValue={w.points.map(([tm, r]) => `${tm / 1000}:${r}`).join(', ')}
                    onBlur={(e) => set((x) => {
                      x.client!.wave.points = e.target.value.split(',').map((p) => p.trim().split(':').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)).map(([s, r]) => [s * 1000, r] as [number, number]).sort((a, b) => a[0] - b[0]);
                    })}
                  />
                </label>
              )}
              {!adv && (
                <Sel label="Payload size" value={payloadClass(c.mix[0]?.payloadP50KB ?? 4)} testId="f-payload" options={[['small', 'Small (~1 KB)'], ['medium', 'Medium (~16 KB)'], ['large', 'Large (~256 KB)']]} onChange={(v) => set((x) => { for (const m of x.client!.mix) { m.payloadP50KB = PAYLOADS[v][0]; m.payloadP99KB = PAYLOADS[v][1]; } })} />
              )}
            </Section>
            {adv && (
              <Section title="Clients and requests">
                <Sel label="Load model" value={c.loop} testId="f-loop" options={[['open', 'Open loop (arrival rate)'], ['closed', 'Closed loop (fixed users)']]} onChange={(v) => set((x) => { x.client!.loop = v; })} />
                {c.loop === 'closed' && (
                  <>
                    <Num label="Users" value={c.users} min={1} testId="f-users" onChange={(v) => set((x) => { x.client!.users = Math.max(1, Math.round(v)); })} />
                    <Num label="Think time" suffix="ms" value={c.thinkMs} min={0} testId="f-think" onChange={(v) => set((x) => { x.client!.thinkMs = Math.max(0, v); })} />
                  </>
                )}
                <Num label="Distinct keys" value={c.keys.count} min={1} testId="f-keys" onChange={(v) => set((x) => { x.client!.keys.count = Math.max(1, Math.round(v)); })} />
                <Num label="Key skew (Zipf s)" value={c.keys.zipfS} step={0.1} min={0} testId="f-zipf" onChange={(v) => set((x) => { x.client!.keys.zipfS = Math.max(0, v); })} />
                <div className="mix">
                  <div className="mix-head"><span>Request type</span><span>Weight</span><span>Priority</span><span>p50 KB</span><span>p99 KB</span><span /></div>
                  {c.mix.map((m, i) => (
                    <div className="mix-row" key={i}>
                      <input data-testid={`f-mix-${i}-name`} value={m.name} onChange={(e) => set((x) => { x.client!.mix[i].name = e.target.value; })} />
                      <input type="number" step={0.1} value={m.weight} onChange={(e) => set((x) => { x.client!.mix[i].weight = Math.max(0, parseFloat(e.target.value) || 0); })} />
                      <select value={m.priority} onChange={(e) => set((x) => { x.client!.mix[i].priority = e.target.value as 'high' | 'low'; })}><option value="high">high</option><option value="low">low</option></select>
                      <input type="number" value={m.payloadP50KB} onChange={(e) => set((x) => { x.client!.mix[i].payloadP50KB = Math.max(0, parseFloat(e.target.value) || 0); })} />
                      <input type="number" value={m.payloadP99KB} onChange={(e) => set((x) => { x.client!.mix[i].payloadP99KB = Math.max(0, parseFloat(e.target.value) || 0); })} />
                      <button className="icon" title="Remove" disabled={c.mix.length < 2} onClick={() => set((x) => { x.client!.mix.splice(i, 1); })}>×</button>
                    </div>
                  ))}
                  <button className="link" onClick={() => set((x) => { x.client!.mix.push({ name: 'POST /new', weight: 0.2, priority: 'low', payloadP50KB: 8, payloadP99KB: 64 }); })}>+ request type</button>
                </div>
              </Section>
            )}
            <PolicyFields policy={c.policy} mode={mode} tid="f-client" set={(f) => set((x) => f(x.client!.policy))} />
          </>
        );
      })()}
      {n.gateway && (
        <Section title="Rate limiter">
          <Check label="Limiter on" checked={n.gateway.enabled} testId="f-gw-enabled" onChange={(v) => set((x) => { x.gateway!.enabled = v; })} />
          <Num label="Rate" suffix="req/s" value={n.gateway.ratePerSec} min={1} testId="f-gw-rate" onChange={(v) => set((x) => { x.gateway!.ratePerSec = Math.max(1, v); })} />
          {adv && (
            <>
              <Sel label="Algorithm" value={n.gateway.algo} testId="f-gw-algo" options={[['token', 'Token bucket'], ['leaky', 'Leaky bucket']]} onChange={(v) => set((x) => { x.gateway!.algo = v; })} />
              <Num label="Burst" value={n.gateway.burst} min={1} testId="f-gw-burst" onChange={(v) => set((x) => { x.gateway!.burst = Math.max(1, Math.round(v)); })} />
              <Num label="429 response size" suffix="bytes" value={n.gateway.respBytes} testId="f-gw-resp" onChange={(v) => set((x) => { x.gateway!.respBytes = Math.max(0, v); })} />
            </>
          )}
        </Section>
      )}
      {n.lb && (
        <Section title="Load balancing">
          <Sel label="Algorithm" value={n.lb.algo} testId="f-lb-algo" options={[['rr', 'Round robin'], ['least', 'Least connections'], ['p2c', 'Power of two choices']]} onChange={(v) => set((x) => { x.lb!.algo = v; })} />
          {adv && <Num label="Health check delay" suffix="ms" value={n.lb.healthCheckMs} testId="f-lb-hc" onChange={(v) => set((x) => { x.lb!.healthCheckMs = Math.max(0, v); })} />}
        </Section>
      )}
      {n.hw && <HardwareFields n={n} set={set} mode={mode} />}
      {n.service && (
        <Section title="Work">
          <Num label="CPU per request" suffix="ms" value={n.service.cpuCostMs} step={0.5} min={0} testId="f-cpu" onChange={(v) => set((x) => { x.service!.cpuCostMs = Math.max(0, v); })} />
          <Num label="Queue limit" value={n.service.maxQueue} min={0} testId="f-queue" onChange={(v) => set((x) => { x.service!.maxQueue = Math.max(0, Math.round(v)); })} />
          {adv && (
            <>
              <Sel label="CPU vs payload" value={n.service.cpuModel} testId="f-cpu-model" options={[['constant', 'Constant'], ['linear', 'Linear in KB'], ['quadratic', 'Quadratic in KB']]} onChange={(v) => set((x) => { x.service!.cpuModel = v; })} />
              {n.service.cpuModel !== 'constant' && <Num label="Extra CPU per KB" suffix="ms" step={0.01} value={n.service.cpuPerKB} testId="f-cpu-kb" onChange={(v) => set((x) => { x.service!.cpuPerKB = Math.max(0, v); })} />}
              <Num label="Slowdown above 80% (k)" value={n.service.slowK} step={0.5} min={0} testId="f-slowk" onChange={(v) => set((x) => { x.service!.slowK = Math.max(0, v); })} />
              <Num label="Base memory" suffix="MB" value={n.service.baseMemMB} testId="f-basemem" onChange={(v) => set((x) => { x.service!.baseMemMB = Math.max(0, v); })} />
              <Num label="Restart after crash" suffix="ms" value={n.service.restartMs} testId="f-restart" onChange={(v) => set((x) => { x.service!.restartMs = Math.max(0, v); })} />
              <Num label="Bulkhead (low-priority slots)" value={n.service.bulkhead} min={0} testId="f-bulkhead" onChange={(v) => set((x) => { x.service!.bulkhead = Math.max(0, Math.round(v)); })} />
            </>
          )}
        </Section>
      )}
      {n.database && (
        <Section title="Database">
          <Num label="Connection pool" value={n.database.pool} min={1} testId="f-pool" onChange={(v) => set((x) => { x.database!.pool = Math.max(1, Math.round(v)); })} />
          <Num label="Query time (p50)" suffix="ms" value={n.database.readMs} min={0.1} step={1} testId="f-read" onChange={(v) => set((x) => { x.database!.readMs = Math.max(0.1, v); })} />
          {adv && (
            <>
              <Num label="Queue limit" value={n.database.maxQueue} min={0} testId="f-db-queue" onChange={(v) => set((x) => { x.database!.maxQueue = Math.max(0, Math.round(v)); })} />
              <Num label="Slowdown above 80% (k)" value={n.database.slowK} step={0.5} testId="f-db-slowk" onChange={(v) => set((x) => { x.database!.slowK = Math.max(0, v); })} />
            </>
          )}
        </Section>
      )}
      {n.cache && (
        <Section title="Cache">
          <Num label="Capacity" suffix="keys" value={n.cache.capacity} min={1} testId="f-cache-cap" onChange={(v) => set((x) => { x.cache!.capacity = Math.max(1, Math.round(v)); })} />
          <Num label="TTL" suffix="s" value={n.cache.ttlMs / 1000} min={0.1} step={1} testId="f-ttl" onChange={(v) => set((x) => { x.cache!.ttlMs = Math.max(100, v * 1000); })} />
          <Num label="TTL jitter" suffix="%" value={n.cache.ttlJitterPct} min={0} max={100} testId="f-ttl-jitter" onChange={(v) => set((x) => { x.cache!.ttlJitterPct = Math.min(100, Math.max(0, v)); })} />
          <Check label="Request coalescing (singleflight)" checked={n.cache.coalesce} testId="f-coalesce" onChange={(v) => set((x) => { x.cache!.coalesce = v; })} />
          {adv && <Sel label="Eviction" value={n.cache.policy} testId="f-evict" options={[['lru', 'LRU'], ['lfu', 'LFU']]} onChange={(v) => set((x) => { x.cache!.policy = v; })} />}
        </Section>
      )}
      {n.queue && (
        <Section title="Queue">
          <Num label="Capacity" suffix="messages" value={n.queue.capacity} min={1} testId="f-q-cap" onChange={(v) => set((x) => { x.queue!.capacity = Math.max(1, Math.round(v)); })} />
          <Num label="Consumer rate" suffix="msg/s" value={n.queue.consumerRate} min={0} testId="f-q-rate" onChange={(v) => set((x) => { x.queue!.consumerRate = Math.max(0, v); })} />
          {adv && <Num label="Partitions" value={n.queue.partitions} min={1} testId="f-q-parts" onChange={(v) => set((x) => { x.queue!.partitions = Math.max(1, Math.round(v)); })} />}
        </Section>
      )}
      <div className="hint">{scenario.edges.filter((e) => e.source === n.id).length === 0 && n.kind !== 'database' && n.kind !== 'queue' && n.kind !== 'cache' ? 'Tip: connect this node to a downstream node (drag from its right handle).' : ''}</div>
    </>
  );
}

// ---------- scenario inspector ----------

function ScenarioInspector({ s, onChange, mode }: { s: Scenario; onChange: Props['onChange']; mode: Mode }) {
  const adv = mode === 'advanced';
  const targets = [...s.nodes.map((n) => n.id), ...s.edges.map((e) => e.id), '*'];
  return (
    <>
      <label className="field">
        <span>Name</span>
        <input data-testid="f-scenario-name" value={s.name} onChange={(e) => onChange((x) => { x.name = e.target.value; })} />
      </label>
      <Num label="Run length" suffix="s" value={s.durationMs / 1000} min={1} testId="f-duration" onChange={(v) => onChange((x) => { x.durationMs = Math.max(1000, v * 1000); })} />
      {adv && (
        <>
          <label className="field">
            <span>Seed</span>
            <input data-testid="f-seed" value={s.seed} onChange={(e) => onChange((x) => { x.seed = e.target.value; })} />
          </label>
          <Num label="Tick size" suffix="ms" value={s.tickMs} min={1} max={1000} testId="f-tick" onChange={(v) => onChange((x) => { x.tickMs = Math.min(1000, Math.max(1, Math.round(v))); })} />
          <Section title="Scheduled chaos">
            {s.chaos.map((c, i) => (
              <div className="chaos-row" key={i} data-testid={`chaos-row-${i}`}>
                <input type="number" title="At (s)" value={c.atMs / 1000} onChange={(e) => onChange((x) => { x.chaos[i].atMs = Math.max(0, (parseFloat(e.target.value) || 0) * 1000); })} />
                <select value={c.type} onChange={(e) => onChange((x) => { x.chaos[i].type = e.target.value as ChaosType; })}>
                  {(['kill', 'restart', 'slow', 'spike', 'leak', 'drop'] as ChaosType[]).map((k) => <option key={k}>{k}</option>)}
                </select>
                <select value={c.target} onChange={(e) => onChange((x) => { x.chaos[i].target = e.target.value; })}>
                  {targets.map((k) => <option key={k}>{k}</option>)}
                </select>
                <input type="number" title="Value" value={c.value} onChange={(e) => onChange((x) => { x.chaos[i].value = parseFloat(e.target.value) || 0; })} />
                <input type="number" title="Duration (s, 0 = until changed)" value={(c.durationMs ?? 0) / 1000} onChange={(e) => onChange((x) => { x.chaos[i].durationMs = Math.max(0, (parseFloat(e.target.value) || 0) * 1000); })} />
                <button className="icon" onClick={() => onChange((x) => { x.chaos.splice(i, 1); })}>×</button>
              </div>
            ))}
            <div className="hint">at (s) · type · target · value · duration (s)</div>
            <button className="link" data-testid="add-chaos" onClick={() => onChange((x) => { x.chaos.push({ atMs: 10000, type: 'slow', target: x.nodes[0]?.id ?? '*', value: 5, fraction: 1, durationMs: 10000 }); })}>+ scheduled action</button>
          </Section>
        </>
      )}
    </>
  );
}

// ---------- main ----------

export function Inspector({ scenario, selection, mode, locked, onChange, onSelect }: Props) {
  const node = selection?.kind === 'node' ? scenario.nodes.find((n) => n.id === selection.id) : undefined;
  const edge = selection?.kind === 'edge' ? scenario.edges.find((e) => e.id === selection.id) : undefined;
  const setNode = (f: (n: NodeCfg) => void) => onChange((s) => { const n = s.nodes.find((x) => x.id === node!.id); if (n) f(n); });
  return (
    <div className="inspector" data-testid="inspector">
      <fieldset disabled={locked}>
        {node && (
          <>
            <div className="inspector-head">
              <strong>{KIND_LABEL[node.kind]}</strong>
              <code>{node.id}</code>
              <button className="danger small with-icon" data-testid="delete-selected" onClick={() => { onChange((s) => { s.nodes = s.nodes.filter((n) => n.id !== node.id); s.edges = s.edges.filter((e) => e.source !== node.id && e.target !== node.id); }); onSelect(null); }}><Trash2 size={13} />{t('delete')}</button>
            </div>
            <NodeInspector n={node} set={setNode} mode={mode} scenario={scenario} />
          </>
        )}
        {edge && (() => {
          const src = scenario.nodes.find((n) => n.id === edge.source);
          const dst = scenario.nodes.find((n) => n.id === edge.target);
          const setEdge = (f: (e: NonNullable<typeof edge>) => void) => onChange((s) => { const e = s.edges.find((x) => x.id === edge.id); if (e) f(e); });
          return (
            <>
              <div className="inspector-head">
                <strong>{src?.label} → {dst?.label}</strong>
                <code>{edge.id}</code>
                <button className="danger small with-icon" data-testid="delete-selected" onClick={() => { onChange((s) => { s.edges = s.edges.filter((e) => e.id !== edge.id); }); onSelect(null); }}><Trash2 size={13} />{t('delete')}</button>
              </div>
              {src?.kind === 'client'
                ? <div className="hint">Timeouts and retries for client calls are set on the client node.</div>
                : <PolicyFields policy={edge.policy} mode={mode} tid="f-edge" set={(f) => setEdge((e) => f(e.policy))} />}
              {mode === 'advanced' && (
                <Section title="Network">
                  <Num label="Latency p50" suffix="ms" value={edge.latencyMs} step={0.5} min={0} testId="f-lat" onChange={(v) => setEdge((e) => { e.latencyMs = Math.max(0, v); })} />
                  <Num label="Latency p99" suffix="ms" value={edge.latencyP99Ms} step={0.5} min={0} testId="f-lat99" onChange={(v) => setEdge((e) => { e.latencyP99Ms = Math.max(0, v); })} />
                  <Num label="Bandwidth" suffix="MB/s" value={edge.bandwidthMBps} min={0.001} testId="f-bw" onChange={(v) => setEdge((e) => { e.bandwidthMBps = Math.max(0.001, v); })} />
                  <Num label="Packet loss" suffix="%" value={edge.lossPct} step={0.1} min={0} max={100} testId="f-loss" onChange={(v) => setEdge((e) => { e.lossPct = Math.min(100, Math.max(0, v)); })} />
                </Section>
              )}
            </>
          );
        })()}
        {!node && !edge && (
          <>
            <div className="inspector-head"><strong>{t('scenarioSettings')}</strong></div>
            <ScenarioInspector s={scenario} onChange={onChange} mode={mode} />
            <div className="hint">{t('noSelection')}</div>
          </>
        )}
      </fieldset>
    </div>
  );
}

/** True when settings that beginner mode hides differ from their defaults. */
export function advancedActive(s: Scenario): boolean {
  if (s.scripts.length) return true;
  if (s.chaos.length) return true;
  for (const n of s.nodes) {
    const c = n.client;
    if (c) {
      if (c.loop !== 'open' || c.mix.length > 1 || c.wave.shape === 'custom') return true;
      const r = c.policy.retry;
      if (r.backoff !== 'none' || r.jitter !== 'none' || r.budgetPct > 0 || c.policy.breaker.enabled) return true;
    }
    if (n.service && (n.service.cpuModel !== 'constant' || n.service.bulkhead > 0)) return true;
  }
  for (const e of s.edges) {
    const r = e.policy.retry;
    if (e.lossPct > 0 || r.backoff !== 'none' || r.jitter !== 'none' || r.budgetPct > 0 || e.policy.breaker.enabled) return true;
  }
  return false;
}

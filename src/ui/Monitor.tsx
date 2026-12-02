import { useEffect, useMemo, useState } from 'react';
import { summarize, diffScenarios } from '../engine/summary';
import type { Bucket, LogEntry, Scenario } from '../engine/types';
import type { LogFilter } from '../engine/worker';
import { Chart, fmt, PALETTE, type Line } from './Chart';
import { t } from './i18n';
import { sim, visible, type SimView } from './simClient';
import type { Mode } from './Inspector';

export interface Baseline {
  scenario: Scenario;
  series: Bucket[];
  label: string;
}

interface Props {
  view: SimView;
  scenario: Scenario;
  baseline: Baseline | null;
  mode: Mode;
  onPin(): void;
  onClearBaseline(): void;
  active: boolean;
}

export function Monitor({ view, scenario, baseline, mode, onPin, onClearBaseline, active }: Props) {
  const series = visible(view);
  const n = series.length;
  const last = series[n - 1];
  const nodes = scenario.nodes.filter((x) => x.kind !== 'client');
  const sum = useMemo(() => summarize(series), [series]);
  const base = baseline ? baseline.series.slice(0, Math.max(n, 1)) : null;
  const baseSum = useMemo(() => (baseline ? summarize(baseline.series, Math.max(n, 1)) : null), [baseline, n]);

  const pick = (s: Bucket[] | null, f: (b: Bucket) => number) => (s ? s.map(f) : []);
  const withBase = (lines: Line[], f: Array<[string, (b: Bucket) => number, string]>): Line[] =>
    base ? [...lines, ...f.map(([label, g, color]) => ({ label: `${label} (baseline)`, values: pick(base, g), color, dash: true }))] : lines;

  const statusLines = withBase(
    [
      { label: '2xx', values: pick(series, (b) => b.s2xx), color: '#4cc38a' },
      { label: '429', values: pick(series, (b) => b.s429), color: '#f5a524' },
      { label: '5xx', values: pick(series, (b) => b.s5xx), color: '#e5484d' },
      { label: '504', values: pick(series, (b) => b.s504), color: '#e879f9' },
    ],
    [['2xx', (b) => b.s2xx, '#4cc38a'], ['5xx+504', (b) => b.s5xx + b.s504, '#e5484d']],
  );
  const latLines = withBase(
    [
      { label: 'p50', values: pick(series, (b) => b.p50), color: '#3e9bff' },
      { label: 'p95', values: pick(series, (b) => b.p95), color: '#f5a524' },
      { label: 'p99', values: pick(series, (b) => b.p99), color: '#e5484d' },
    ],
    [['p99', (b) => b.p99, '#e5484d']],
  );
  const loadLines = withBase(
    [
      { label: 'sent', values: pick(series, (b) => b.sent), color: '#9aa4b2' },
      { label: 'attempts', values: pick(series, (b) => b.attempts), color: '#7c66dc' },
      { label: 'retries', values: pick(series, (b) => b.retries), color: '#f5a524' },
    ],
    [['attempts', (b) => b.attempts, '#7c66dc']],
  );
  const perNode = (f: (b: Bucket, id: string) => number, kinds?: string[]) =>
    withBase(
      nodes.filter((x) => !kinds || kinds.includes(x.kind)).map((x, i) => ({ label: x.label, values: series.map((b) => f(b, x.id)), color: PALETTE[i % PALETTE.length] })),
      [],
    );
  const customKeys = Array.from(new Set(series.flatMap((b) => Object.keys(b.custom))));

  const crashedNow = last ? Object.values(last.nodes).filter((x) => x.status === 'crashed').length : 0;
  const curQueue = last ? Math.max(0, ...Object.values(last.nodes).map((x) => x.queue)) : 0;
  const seedMismatch = baseline && baseline.scenario.seed !== scenario.seed;
  const diff = useMemo(() => (baseline ? diffScenarios(baseline.scenario, scenario) : []), [baseline, scenario]);

  return (
    <div className="monitor" data-testid="monitor">
      {view.sampling && <div className="banner warn" data-testid="sampling">{t('sampling')}</div>}
      {view.scriptErrors.length > 0 && <div className="banner warn" data-testid="script-errors">{view.scriptErrors.slice(-3).join(' · ')}</div>}

      <div className="tiles">
        <Tile label="Requests sent" value={sum.sent} testId="stat-sent" />
        <Tile label="2xx" value={sum.goodput} testId="stat-2xx" tone="good" />
        <Tile label="429" value={sum.s429} testId="stat-429" tone="warn" />
        <Tile label="5xx (incl. 504)" value={sum.s5xx} testId="stat-5xx" tone="bad" />
        <Tile label="Retries" value={sum.retries} testId="stat-retries" />
        <Tile label="p99 now" value={last ? last.p99 : 0} unit=" ms" testId="stat-p99" />
        <Tile label="Queue depth now" value={curQueue} testId="stat-queue" />
        <Tile label="Peak queue" value={sum.peakQueue} testId="stat-peak-queue" />
        <Tile label="Crashed nodes now" value={crashedNow} testId="stat-crashed" tone={crashedNow ? 'bad' : undefined} />
      </div>

      <div className="compare-bar">
        <button data-testid="pin-baseline" onClick={onPin} disabled={n === 0}>{t('pinBaseline')}</button>
        {baseline && <button data-testid="clear-baseline" onClick={onClearBaseline}>{t('clearBaseline')}</button>}
        {baseline && <span className="muted">Baseline: {baseline.label}. Dashed lines show the baseline.</span>}
      </div>

      {baseline && baseSum && (
        <div className="compare" data-testid="compare">
          {seedMismatch && <div className="banner warn">The baseline used seed "{baseline.scenario.seed}" but this run uses "{scenario.seed}". Results are not directly comparable.</div>}
          <table className="delta" data-testid="delta-table">
            <thead><tr><th>Metric (first {n} s)</th><th>Baseline</th><th>Current</th><th>Change</th></tr></thead>
            <tbody>
              <DeltaRow id="goodput" label="Goodput (2xx total)" a={baseSum.goodput} b={sum.goodput} higherIsBetter />
              <DeltaRow id="5xx" label="5xx incl. 504" a={baseSum.s5xx} b={sum.s5xx} />
              <DeltaRow id="429" label="429" a={baseSum.s429} b={sum.s429} />
              <DeltaRow id="p99" label="p99 (average)" a={baseSum.p99Avg} b={sum.p99Avg} unit=" ms" />
              <DeltaRow id="retries" label="Retries" a={baseSum.retries} b={sum.retries} />
              <DeltaRow id="crashed" label="Crashed-node seconds" a={baseSum.crashedNodeSeconds} b={sum.crashedNodeSeconds} />
              <DeltaRow id="queue" label="Peak queue depth" a={baseSum.peakQueue} b={sum.peakQueue} />
            </tbody>
          </table>
          <div className="diff" data-testid="diff">
            <div className="section-title">Settings that differ from the baseline</div>
            {diff.length === 0 ? <div className="muted">No differences.</div> : <ul>{diff.map((d) => <li key={d}><code>{d}</code></li>)}</ul>}
          </div>
        </div>
      )}

      {active && (
        <div className="charts">
          <Chart title="Responses per second by status" lines={statusLines} length={n} cursor={n - 1} testId="chart-status" />
          <Chart title="Latency (client-observed)" lines={latLines} length={n} cursor={n - 1} unit=" ms" testId="chart-latency" />
          <Chart title="Load: sent vs attempts vs retries" lines={loadLines} length={n} cursor={n - 1} testId="chart-load" />
          <Chart title="CPU / pool utilisation" lines={perNode((b, id) => b.nodes[id]?.cpu * 100 || 0, ['service', 'database'])} length={n} cursor={n - 1} unit="%" testId="chart-cpu" />
          <Chart title="Memory (services)" lines={perNode((b, id) => b.nodes[id]?.memMB ?? 0, ['service'])} length={n} cursor={n - 1} unit=" MB" testId="chart-memory" />
          <Chart title="Queue depth" lines={perNode((b, id) => b.nodes[id]?.queue ?? 0)} length={n} cursor={n - 1} testId="chart-queue" />
          <Chart title="Worker slots / connections in use" lines={perNode((b, id) => b.nodes[id]?.slots ?? 0, ['service', 'database'])} length={n} cursor={n - 1} testId="chart-slots" />
          <Chart title="Cache hit rate" lines={perNode((b, id) => { const x = b.nodes[id]; return x && x.hits + x.misses ? (100 * x.hits) / (x.hits + x.misses) : 0; }, ['cache'])} length={n} cursor={n - 1} unit="%" testId="chart-cache" />
          {mode === 'advanced' && customKeys.length > 0 && (
            <Chart title="Script metrics" lines={customKeys.map((k, i) => ({ label: k, values: series.map((b) => b.custom[k] ?? null), color: PALETTE[(i + 3) % PALETTE.length] }))} length={n} cursor={n - 1} testId="chart-custom" />
          )}
        </div>
      )}

      <NodeTable series={series} scenario={scenario} />
      <RequestLog view={view} scenario={scenario} active={active} mode={mode} />
    </div>
  );
}

function Tile({ label, value, unit, testId, tone }: { label: string; value: number; unit?: string; testId: string; tone?: 'good' | 'warn' | 'bad' }) {
  return (
    <div className={`tile ${tone ?? ''}`}>
      <div className="tile-label">{label}</div>
      <div className="tile-value" data-testid={testId} data-value={value}>{fmt(value)}{unit ?? ''}</div>
    </div>
  );
}

function DeltaRow({ id, label, a, b, unit, higherIsBetter }: { id: string; label: string; a: number; b: number; unit?: string; higherIsBetter?: boolean }) {
  const pct = a === 0 ? (b === 0 ? 0 : 100) : ((b - a) / a) * 100;
  const better = b === a ? null : higherIsBetter ? b > a : b < a;
  return (
    <tr data-testid={`delta-${id}`} data-baseline={a} data-current={b}>
      <td>{label}</td>
      <td>{fmt(a)}{unit ?? ''}</td>
      <td>{fmt(b)}{unit ?? ''}</td>
      <td className={better === null ? '' : better ? 'good' : 'bad'}>{pct > 0 ? '+' : ''}{pct.toFixed(0)}%</td>
    </tr>
  );
}

function NodeTable({ series, scenario }: { series: Bucket[]; scenario: Scenario }) {
  const last = series[series.length - 1];
  return (
    <div className="panel">
      <div className="section-title">Node status</div>
      <table className="grid" data-testid="node-table">
        <thead><tr><th>Node</th><th>Status</th><th>Arrivals/s</th><th>CPU/pool</th><th>Memory</th><th>Slots</th><th>Queue</th><th>Rejected/s</th><th>Crashes</th></tr></thead>
        <tbody>
          {scenario.nodes.filter((n) => n.kind !== 'client').map((n) => {
            const b = last?.nodes[n.id];
            const crashes = series.reduce((acc, x) => acc + (x.nodes[n.id]?.crashed ?? 0), 0);
            return (
              <tr key={n.id} data-testid={`node-row-${n.id}`} data-status={b?.status ?? 'healthy'}>
                <td>{n.label}</td>
                <td><span className={`status-pill st-${b?.status ?? 'healthy'}`}>{b?.status ?? '—'}</span></td>
                <td>{b ? b.arrivals : '—'}</td>
                <td>{b && (n.kind === 'service' || n.kind === 'database') ? `${Math.round(b.cpu * 100)}%` : '—'}</td>
                <td>{b && n.kind === 'service' ? `${Math.round(b.memMB)} MB` : '—'}</td>
                <td>{b && (n.kind === 'service' || n.kind === 'database') ? b.slots : '—'}</td>
                <td>{b ? b.queue : '—'}</td>
                <td>{b ? b.rejected : '—'}</td>
                <td data-testid={`crashes-${n.id}`}>{crashes}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RequestLog({ view, scenario, active, mode }: { view: SimView; scenario: Scenario; active: boolean; mode: Mode }) {
  const [filter, setFilter] = useState<LogFilter>({ status: 'all', node: '', text: '' });
  const [rows, setRows] = useState<LogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<LogEntry | null>(null);
  const label = (id: string) => scenario.nodes.find((n) => n.id === id)?.label ?? id;

  useEffect(() => {
    if (!active) return;
    let stale = false;
    const h = setTimeout(() => {
      sim.log(filter, 0, 100).then((r) => {
        if (stale) return;
        setRows(r.rows);
        setTotal(r.total);
      });
    }, view.playing ? 400 : 0);
    return () => { stale = true; clearTimeout(h); };
  }, [filter, view.tick, view.logCount, active, view.playing]);

  return (
    <div className="panel" data-testid="request-log">
      <div className="section-title">Request log <span className="muted">({total.toLocaleString()} matching · newest first{view.sampling ? ' · sampled' : ''})</span></div>
      <div className="log-filters">
        <select data-testid="log-status" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value as LogFilter['status'] })}>
          <option value="all">All statuses</option><option value="2xx">2xx</option><option value="429">429</option><option value="5xx">5xx</option><option value="errors">All errors</option>
        </select>
        <select data-testid="log-node" value={filter.node} onChange={(e) => setFilter({ ...filter, node: e.target.value })}>
          <option value="">Any node</option>
          {scenario.nodes.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
        </select>
        <input placeholder="Request type" value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
      </div>
      <div className="log-body">
        <table className="grid log" data-testid="log-table">
          <thead><tr><th>#</th><th>Start (s)</th><th>Type</th><th>Status</th><th>Latency</th><th>Retries</th><th>KB</th><th>Path</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={open?.id === r.id ? 'sel' : ''} onClick={() => setOpen(r)} data-testid="log-row">
                <td>{r.id}</td>
                <td>{(r.startMs / 1000).toFixed(3)}</td>
                <td>{r.type}{mode === 'advanced' ? ` (${r.priority})` : ''}</td>
                <td className={r.status >= 500 ? 'bad' : r.status >= 400 ? 'warn' : 'good'}>{r.status}</td>
                <td>{fmt(r.latencyMs)} ms</td>
                <td>{r.retries}</td>
                <td>{fmt(r.payloadKB)}</td>
                <td>{r.path.map(label).join(' → ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {open && (
          <div className="hops" data-testid="hop-timeline">
            <div className="section-title">Request #{open.id}: {open.status} in {fmt(open.latencyMs)} ms <button className="icon" onClick={() => setOpen(null)}>×</button></div>
            <HopTimeline entry={open} label={label} />
          </div>
        )}
      </div>
    </div>
  );
}

function HopTimeline({ entry, label }: { entry: LogEntry; label: (id: string) => string }) {
  const t0 = entry.startMs;
  const span = Math.max(0.001, entry.endMs - t0);
  return (
    <ol className="hop-list">
      {entry.hops.map((h, i) => {
        const next = entry.hops[i + 1];
        const dur = next ? next.t - h.t : 0;
        return (
          <li key={i} data-testid="hop">
            <span className="hop-t">+{fmt(h.t - t0)} ms</span>
            <span className={`hop-ev ev-${h.ev}`}>{h.ev}</span>
            <span className="hop-node">{label(h.node)}</span>
            <span className="hop-info">{h.info ?? ''}</span>
            <span className="hop-bar"><span style={{ left: `${((h.t - t0) / span) * 100}%`, width: `${Math.max(0.5, (dur / span) * 100)}%` }} /></span>
          </li>
        );
      })}
    </ol>
  );
}

import LZString from 'lz-string';
import { dump as dumpYaml, JSON_SCHEMA, load as loadYaml } from 'js-yaml';
import { describeErrors, LIMITS, parseInputs, parseScenario } from '../engine/codec';
import type { Bucket, InputEvent, Scenario } from '../engine/types';

export const MAX_LINK = 8000;

export function encodeShare(scenario: Scenario, inputs: InputEvent[]): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify({ scenario, inputs }));
}

export type Shared = { scenario: Scenario; inputs: InputEvent[] };

/** Decode a scenario received as untrusted data: a size check first, then the strict decoder. */
export function decodeScenarioData(v: unknown): { ok: true; value: Shared } | { ok: false; error: string } {
  const o = v && typeof v === 'object' && !Array.isArray(v) && 'scenario' in v ? (v as { scenario: unknown; inputs?: unknown }) : { scenario: v, inputs: undefined };
  const sc = parseScenario(o.scenario);
  if (!sc.ok) return { ok: false, error: describeErrors(sc.errors) };
  const inputs = parseInputs(o.inputs, sc.scenario);
  if (!inputs.ok) return { ok: false, error: describeErrors(inputs.errors) };
  return { ok: true, value: { scenario: sc.scenario, inputs: inputs.inputs } };
}

/** null when the hash holds no share link; otherwise the scenario, or why it was refused. */
export function readShare(hash: string): { ok: true; value: Shared } | { ok: false; error: string } | null {
  const m = hash.match(/[#&]s=([^&]+)/);
  if (!m) return null;
  if (m[1].length > LIMITS.linkChars) return { ok: false, error: 'the link is too long to be a Metastable scenario' };
  try {
    const json = LZString.decompressFromEncodedURIComponent(m[1]);
    if (!json) return { ok: false, error: 'the link is damaged' };
    if (json.length > LIMITS.decodedChars) return { ok: false, error: 'the link expands to more data than a scenario can hold' };
    return decodeScenarioData(JSON.parse(json));
  } catch {
    return { ok: false, error: 'the link is damaged' };
  }
}

export function decodeShare(hash: string): Shared | null {
  const r = readShare(hash);
  return r && r.ok ? r.value : null;
}

export function download(name: string, text: string, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function toYaml(s: Scenario): string {
  return dumpYaml(s, { noRefs: true, lineWidth: 120 });
}

// Aliases let a few bytes of YAML stand for a huge structure (an alias bomb). Scenarios never need them,
// and the loader shares one object per anchor, so a repeated object is enough to spot one without expanding it.
function rejectAliases(v: unknown, seen = new Set<object>()) {
  if (v === null || typeof v !== 'object') return;
  if (seen.has(v)) throw new Error('YAML anchors and aliases are not supported');
  seen.add(v);
  for (const x of Object.values(v)) rejectAliases(x, seen);
}

export function fromYaml(text: string): Scenario {
  if (text.length > LIMITS.fileChars) throw new Error('The file is too large to be a scenario');
  const raw = loadYaml(text, { schema: JSON_SCHEMA });
  rejectAliases(raw);
  const r = parseScenario(raw);
  if (!r.ok) throw new Error(describeErrors(r.errors));
  return r.scenario;
}

export function toCsv(series: Bucket[]): string {
  const nodeIds = series.length ? Object.keys(series[0].nodes) : [];
  const head = ['second', 'sent', 'attempts', 'retries', 'done', 's2xx', 's429', 's4xx', 's5xx', 's504', 'p50', 'p95', 'p99',
    ...nodeIds.flatMap((id) => [`${id}.cpu`, `${id}.memMB`, `${id}.queue`, `${id}.slots`, `${id}.status`])];
  const rows = series.map((b) => [b.index, b.sent, b.attempts, b.retries, b.done, b.s2xx, b.s429, b.s4xx, b.s5xx, b.s504, b.p50, b.p95, b.p99,
    ...nodeIds.flatMap((id): Array<string | number> => { const n = b.nodes[id]; return n ? [n.cpu, n.memMB, n.queue, n.slots, n.status] : ['', '', '', '', '']; })].join(','));
  return [head.join(','), ...rows].join('\n');
}

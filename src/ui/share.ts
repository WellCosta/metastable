import LZString from 'lz-string';
import yaml from 'js-yaml';
import type { Bucket, InputEvent, Scenario } from '../engine/types';

export const MAX_LINK = 8000;

export function encodeShare(scenario: Scenario, inputs: InputEvent[]): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify({ scenario, inputs }));
}

export function decodeShare(hash: string): { scenario: Scenario; inputs: InputEvent[] } | null {
  const m = hash.match(/[#&]s=([^&]+)/);
  if (!m) return null;
  try {
    const json = LZString.decompressFromEncodedURIComponent(m[1]);
    if (!json) return null;
    const v = JSON.parse(json);
    if (!v.scenario || !Array.isArray(v.scenario.nodes)) return null;
    return { scenario: v.scenario, inputs: v.inputs ?? [] };
  } catch {
    return null;
  }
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
  return yaml.dump(s, { noRefs: true, lineWidth: 120 });
}

export function fromYaml(text: string): Scenario {
  const v = yaml.load(text) as Scenario;
  if (!v || !Array.isArray(v.nodes) || !Array.isArray(v.edges)) throw new Error('Not a scenario: nodes and edges are required');
  v.chaos = v.chaos ?? [];
  v.scripts = v.scripts ?? [];
  return v;
}

export function toCsv(series: Bucket[]): string {
  const nodeIds = series.length ? Object.keys(series[0].nodes) : [];
  const head = ['second', 'sent', 'attempts', 'retries', 'done', 's2xx', 's429', 's4xx', 's5xx', 's504', 'p50', 'p95', 'p99',
    ...nodeIds.flatMap((id) => [`${id}.cpu`, `${id}.memMB`, `${id}.queue`, `${id}.slots`, `${id}.status`])];
  const rows = series.map((b) => [b.index, b.sent, b.attempts, b.retries, b.done, b.s2xx, b.s429, b.s4xx, b.s5xx, b.s504, b.p50, b.p95, b.p99,
    ...nodeIds.flatMap((id): Array<string | number> => { const n = b.nodes[id]; return n ? [n.cpu, n.memMB, n.queue, n.slots, n.status] : ['', '', '', '', '']; })].join(','));
  return [head.join(','), ...rows].join('\n');
}

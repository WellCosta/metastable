import { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { SCRIPT_TEMPLATE } from '../engine/scripts';
import type { Scenario } from '../engine/types';

interface Props {
  scenario: Scenario;
  locked: boolean;
  onChange(f: (s: Scenario) => void): void;
  scriptState: Record<string, any>;
  errors: string[];
}

function Editor({ value, onChange, readOnly }: { value: string; onChange(v: string): void; readOnly: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    view.current = new EditorView({
      doc: value,
      parent: host.current!,
      extensions: [
        basicSetup,
        javascript(),
        EditorView.theme({ '&': { height: '100%', fontSize: '12.5px' } }, { dark: true }),
        EditorView.editable.of(!readOnly),
        EditorView.updateListener.of((u) => { if (u.docChanged) cb.current(u.state.doc.toString()); }),
      ],
    });
    return () => view.current?.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);
  return <div className="code" data-testid="script-editor" ref={host} />;
}

export function ScriptsPanel({ scenario, locked, onChange, scriptState, errors }: Props) {
  const [sel, setSel] = useState<string | null>(scenario.scripts[0]?.id ?? null);
  const cur = scenario.scripts.find((s) => s.id === sel) ?? scenario.scripts[0];
  const set = (f: (x: Scenario['scripts'][number]) => void) => onChange((s) => { const x = s.scripts.find((y) => y.id === cur!.id); if (x) f(x); });
  return (
    <div className="scripts" data-testid="scripts-panel">
      <div className="script-tabs">
        {scenario.scripts.map((s) => (
          <button key={s.id} className={cur?.id === s.id ? 'active' : ''} onClick={() => setSel(s.id)} data-testid={`script-tab-${s.id}`}>{s.name}</button>
        ))}
        <button
          data-testid="add-script"
          disabled={locked}
          onClick={() => {
            let i = 1;
            while (scenario.scripts.some((s) => s.id === `script-${i}`)) i++;
            const id = `script-${i}`;
            const target = scenario.nodes.find((n) => n.kind === 'service' || n.kind === 'gateway')?.id ?? null;
            onChange((s) => { s.scripts.push({ id, name: `Script ${i}`, nodeId: target, code: SCRIPT_TEMPLATE }); });
            setSel(id);
          }}
        >+ script</button>
      </div>
      {cur ? (
        <>
          <fieldset disabled={locked} className="script-meta">
            <label className="field"><span>Name</span><input data-testid="script-name" value={cur.name} onChange={(e) => set((x) => { x.name = e.target.value; })} /></label>
            <label className="field">
              <span>onRequest runs at</span>
              <select data-testid="script-node" value={cur.nodeId ?? ''} onChange={(e) => set((x) => { x.nodeId = e.target.value || null; })}>
                <option value="">No node (onTick only)</option>
                {scenario.nodes.filter((n) => n.kind !== 'client').map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
              </select>
            </label>
            <button className="danger small" data-testid="delete-script" onClick={() => onChange((s) => { s.scripts = s.scripts.filter((x) => x.id !== cur.id); })}>Delete</button>
          </fieldset>
          <Editor key={cur.id} value={cur.code} readOnly={locked} onChange={(v) => set((x) => { x.code = v; })} />
          <div className="script-help">
            Hooks: <code>onRequest(ctx, req)</code> → return <code>{'{ reject: 429 }'}</code> or <code>{'{ cpuMultiplier: 2 }'}</code>; <code>onTick(ctx)</code>; custom handlers via <code>ctx.schedule(ms, 'name', data)</code>.
            ctx: <code>now</code>, <code>tick</code>, <code>state</code>, <code>random()</code>, <code>metrics.window(name, ms)</code>, <code>metrics.rate(name, ms)</code>, <code>node(id).set({'{…}'})</code>, <code>emit(name, v)</code>.
            Metrics: p50, p99, throughput, goodput, errorRate, retries, cpu, queue, memory.
          </div>
          <div className="script-state" data-testid="script-state"><b>ctx.state</b> <code>{JSON.stringify(scriptState[cur.id] ?? {}).slice(0, 300)}</code></div>
        </>
      ) : (
        <div className="hint">No scripts yet. Scripts let you add behavior: inject bugs, shed load, or adapt limits from live metrics.</div>
      )}
      {errors.length > 0 && <pre className="script-errors">{errors.slice(-6).join('\n')}</pre>}
    </div>
  );
}

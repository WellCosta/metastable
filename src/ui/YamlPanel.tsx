import { useEffect, useState } from 'react';
import type { Scenario } from '../engine/types';
import { fromYaml, toYaml } from './share';

export function YamlPanel({ scenario, locked, onReplace }: { scenario: Scenario; locked: boolean; onReplace(s: Scenario): void }) {
  const [text, setText] = useState(() => toYaml(scenario));
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (!dirty) setText(toYaml(scenario)); }, [scenario, dirty]);
  return (
    <div className="yaml" data-testid="yaml-panel">
      <textarea data-testid="yaml-text" spellCheck={false} value={text} readOnly={locked} onChange={(e) => { setText(e.target.value); setDirty(true); }} />
      <div className="row">
        <button data-testid="yaml-apply" disabled={locked || !dirty} onClick={() => {
          try { onReplace(fromYaml(text)); setErr(null); setDirty(false); } catch (e: any) { setErr(e.message); }
        }}>Apply</button>
        <button disabled={!dirty} onClick={() => { setText(toYaml(scenario)); setDirty(false); setErr(null); }}>Revert</button>
        {err && <span className="bad">{err}</span>}
      </div>
    </div>
  );
}

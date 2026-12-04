import {
  Activity, Braces, Bug, CircleHelp, Code2, Copy, Download, Droplets, FileCode, FileDown, FilePlus, FileText, Flag, FlaskConical, FolderOpen,
  Github, Hammer, Hourglass, Info, LineChart, Link, MessageSquare, Power, RotateCcw, Save, ScrollText, Settings, Share2, Sheet, ShieldCheck, Skull, Sprout, TrendingUp, Unplug, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emptyScenario, KIND_LABEL } from '../engine/defaults';
import { PRESETS, presetById } from '../engine/presets';
import type { ChaosAction, NodeKind, Scenario, ScriptCfg } from '../engine/types';
import { AboutDialog } from './About';
import { addNode, Canvas, type Selection } from './Canvas';
import { db, safe } from './db';
import { t } from './i18n';
import { KindIcon } from './icons';
import { advancedActive, Inspector, type Mode } from './Inspector';
import { LINKS } from './links';
import { Logo } from './Logo';
import { type Menu, MenuBar } from './MenuBar';
import { Monitor, type Baseline } from './Monitor';
import { ScriptsPanel } from './ScriptsPanel';
import { decodeScenarioData, download, encodeShare, fromYaml, MAX_LINK, readShare, toCsv, toYaml, type Shared } from './share';
import { LIMITS, parseScenario } from '../engine/codec';
import { sim, useSim, visible } from './simClient';
import { summarize } from '../engine/summary';
import { playState, Timeline, togglePlay } from './Timeline';
import { YamlPanel } from './YamlPanel';

const KINDS: NodeKind[] = ['client', 'gateway', 'lb', 'service', 'cache', 'database', 'queue'];

function engineKey(s: Scenario): string {
  return JSON.stringify({ ...s, nodes: s.nodes.map(({ x, y, ...n }) => n) });
}

// Scripts that arrive in a link or a file are someone else's code: hold them back until the user enables them.
function holdScripts(s: Scenario): { scenario: Scenario; held: ScriptCfg[] | null } {
  const scripts = Array.isArray(s.scripts) ? s.scripts : [];
  return scripts.length ? { scenario: { ...s, scripts: [] }, held: scripts } : { scenario: s, held: null };
}

// Saved scenarios are data from disk, so they go through the same strict decoder as links and files.
type Saved = { id?: number; name: string; scenario: Scenario };
const cleanSaved = (rows: Saved[]): Saved[] => rows.flatMap((r) => { const p = parseScenario(r.scenario); return p.ok ? [{ ...r, scenario: p.scenario }] : []; });

function initial(): { scenario: Scenario; inputs: any[]; preset: string | null; held: ScriptCfg[] | null; error: string | null } {
  const shared = readShare(window.location.hash);
  if (shared?.ok) return { ...holdScripts(shared.value.scenario), inputs: shared.value.inputs, preset: null, error: null };
  return { scenario: presetById('retry-storm')!.build(), inputs: [], preset: 'retry-storm', held: null, error: shared ? `Could not open the link: ${shared.error}` : null };
}

export function App() {
  const init = useRef(initial());
  const [scenario, setScenario] = useState<Scenario>(init.current.scenario);
  const [heldScripts, setHeldScripts] = useState<ScriptCfg[] | null>(init.current.held);
  const [presetId, setPresetId] = useState<string | null>(init.current.preset);
  const [mode, setMode] = useState<Mode>(() => { try { return (localStorage.getItem('mode') as Mode) || 'beginner'; } catch { return 'beginner'; } });
  const [tab, setTab] = useState<'build' | 'monitor'>('build');
  const [side, setSide] = useState<'inspector' | 'scripts' | 'yaml'>('inspector');
  const [selection, setSelection] = useState<Selection>(null);
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [toast, setToast] = useState<string | null>(init.current.error);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [speed, setSpeed] = useState(20);
  const [dismissed, setDismissed] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const view = useSim();
  const locked = view.tick > 0 || view.playing;
  const series = visible(view);
  const last = series[series.length - 1] ?? null;
  const preset = presetId ? presetById(presetId) : undefined;
  const key = useMemo(() => engineKey(scenario), [scenario]);
  const loadedKey = useRef<string>('');

  useEffect(() => { try { localStorage.setItem('mode', mode); } catch { /* ignore */ } }, [mode]);
  useEffect(() => { if (mode === 'beginner' && side !== 'inspector') setSide('inspector'); }, [mode, side]);
  useEffect(() => { safe(() => db.scenarios.orderBy('savedAt').reverse().limit(20).toArray(), []).then((r) => setSaved(cleanSaved(r))); }, []);

  // Load into the engine whenever engine-relevant settings change (only possible while unlocked).
  useEffect(() => {
    if (loadedKey.current === key) return;
    if (loadedKey.current && locked) return;
    const first = !loadedKey.current;
    loadedKey.current = key;
    sim.load(scenario, first ? init.current.inputs : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // The run-complete overlay comes back for every new finish; leaving the end of the run re-arms it.
  const complete = view.ready && playState(view) === 'ended' && view.maxTick > 1;
  useEffect(() => { if (!complete) setDismissed(false); }, [complete]);

  // Space toggles play/pause, like a media player (ignored while typing or on a focused control).
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || aboutOpen) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY|A)$/.test(el.tagName) || el.closest('.cm-editor'))) return;
      e.preventDefault();
      togglePlay(viewRef.current, speed);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [speed, aboutOpen]);

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(h);
  }, [toast]);

  const onChange = useCallback((f: (s: Scenario) => void) => {
    setScenario((prev) => {
      const next = structuredClone(prev);
      f(next);
      return next;
    });
  }, []);

  const newRun = () => {
    loadedKey.current = key;
    sim.load(scenario, []);
  };

  const loadScenario = (s: Scenario, pid: string | null) => {
    setScenario(s);
    setPresetId(pid);
    setSelection(null);
    setHeldScripts(null);
    loadedKey.current = engineKey(s);
    sim.load(s, []);
  };

  // The user reviewed the held-back scripts and chose to run them: restart with them, keeping live chaos.
  const enableScripts = () => {
    if (!heldScripts) return;
    const next = { ...scenario, scripts: heldScripts };
    setHeldScripts(null);
    setScenario(next);
    loadedKey.current = engineKey(next);
    sim.load(next, view.inputs);
  };

  const fire = (a: Omit<ChaosAction, 'atMs'>) => {
    sim.chaos({ ...a, atMs: 0 });
    setToast(`Chaos: ${a.type} ${a.target} recorded at tick ${view.tick}`);
  };

  const selNode = selection?.kind === 'node' ? scenario.nodes.find((n) => n.id === selection.id) : undefined;
  const selEdge = selection?.kind === 'edge' ? scenario.edges.find((e) => e.id === selection.id) : undefined;

  const share = () => {
    const code = encodeShare(scenario, view.inputs);
    const url = `${location.origin}${location.pathname}#s=${code}`;
    if (url.length > MAX_LINK) {
      download(`${slug(scenario.name)}.sim.json`, JSON.stringify({ scenario, inputs: view.inputs }, null, 2));
      setToast('Scenario too large for a link: downloaded a .sim.json file instead.');
      return;
    }
    history.replaceState(null, '', `#s=${code}`);
    navigator.clipboard?.writeText(url).catch(() => undefined);
    setToast('Share link copied (also in the address bar).');
  };

  const copyYaml = () => {
    navigator.clipboard?.writeText(toYaml(scenario)).then(() => setToast('Scenario copied as YAML.'), () => setToast('Could not access the clipboard.'));
  };

  const saveLocal = () =>
    safe(() => db.scenarios.add({ name: scenario.name, savedAt: Date.now(), scenario }), 0)
      .then(() => safe(() => db.scenarios.orderBy('savedAt').reverse().limit(20).toArray(), []).then((r) => setSaved(cleanSaved(r))))
      .then(() => setToast('Saved in this browser.'));

  const menus: Menu[] = [
    {
      id: 'file', label: t('menuFile'), icon: FileText,
      items: [
        { kind: 'action', label: t('newCanvas'), icon: FilePlus, testid: 'file-new', onSelect: () => loadScenario(emptyScenario('My system'), null) },
        { kind: 'file', label: t('importFile'), icon: FolderOpen, testid: 'file-open', accept: '.json,.yaml,.yml', onFile: importFile, hint: '.yaml · .json' },
        { kind: 'separator' },
        { kind: 'action', label: t('save'), icon: Save, testid: 'save', onSelect: saveLocal },
        { kind: 'separator' },
        { kind: 'action', label: t('exportYaml'), icon: FileDown, testid: 'export-yaml', onSelect: () => download(`${slug(scenario.name)}.yaml`, toYaml(scenario), 'text/yaml') },
        { kind: 'action', label: t('exportJson'), icon: Braces, testid: 'export-json', onSelect: () => download(`${slug(scenario.name)}.sim.json`, JSON.stringify({ scenario, inputs: view.inputs }, null, 2)) },
        { kind: 'action', label: t('exportCsv'), icon: Sheet, testid: 'export-csv', disabled: series.length === 0, onSelect: () => download(`${slug(scenario.name)}-telemetry.csv`, toCsv(series), 'text/csv') },
      ],
    },
    {
      id: 'share', label: t('menuShare'), icon: Share2,
      items: [
        { kind: 'action', label: t('share'), icon: Link, testid: 'share', onSelect: share, hint: 'with live chaos' },
        { kind: 'action', label: t('copyYaml'), icon: Copy, testid: 'share-yaml', onSelect: copyYaml },
        { kind: 'action', label: t('downloadShare'), icon: Download, testid: 'share-file', onSelect: () => download(`${slug(scenario.name)}.sim.json`, JSON.stringify({ scenario, inputs: view.inputs }, null, 2)), hint: '.sim.json' },
      ],
    },
    {
      id: 'help', label: t('menuHelp'), icon: CircleHelp,
      items: [
        { kind: 'action', label: t('aboutItem'), icon: Info, testid: 'help-about', onSelect: () => setAboutOpen(true) },
        { kind: 'separator' },
        { kind: 'link', label: t('sourceOnGithub'), icon: Github, testid: 'help-source', href: LINKS.repo },
        { kind: 'link', label: t('reportIssue'), icon: Bug, testid: 'help-issues', href: LINKS.issues },
        { kind: 'link', label: t('discussions'), icon: MessageSquare, testid: 'help-discussions', href: LINKS.discussions },
        { kind: 'separator' },
        { kind: 'link', label: t('releaseNotes'), icon: ScrollText, testid: 'help-releases', href: LINKS.releases },
        { kind: 'link', label: t('securityPolicy'), icon: ShieldCheck, testid: 'help-security', href: LINKS.security },
      ],
    },
  ];

  const summary = complete ? summarize(series) : null;
  const okPct = summary ? (100 * summary.goodput) / Math.max(1, summary.goodput + summary.s5xx + summary.s429) : 0;

  function importFile(f: File) {
    f.text().then((txt) => {
      try {
        if (txt.length > LIMITS.fileChars) throw new Error('The file is too large to be a scenario');
        let v: Shared;
        if (f.name.endsWith('.yaml') || f.name.endsWith('.yml')) v = { scenario: fromYaml(txt), inputs: [] };
        else { const r = decodeScenarioData(JSON.parse(txt)); if (!r.ok) throw new Error(r.error); v = r.value; }
        const { scenario: s, held } = holdScripts(v.scenario);
        setHeldScripts(held);
        setScenario(s);
        setPresetId(null);
        loadedKey.current = engineKey(s);
        sim.load(s, v.inputs);
        setToast(`Imported ${f.name}`);
      } catch (e: any) {
        setToast(`Import failed: ${e.message}`);
      }
    });
  }

  const pin = () => {
    const b: Baseline = { scenario: structuredClone(scenario), series: series.slice(), label: `${scenario.name} · seed ${scenario.seed} · ${series.length} s` };
    setBaseline(b);
    safe(() => db.baselines.add({ name: b.label, savedAt: Date.now(), scenario: b.scenario, inputs: view.inputs, series: b.series }), 0);
    setToast('Pinned as baseline. Start a new run with the same seed to compare.');
  };

  return (
    <div className="app">
      <header className="top">
        <div className="brand" data-testid="brand">
          <Logo />
          <div className="brand-text">
            <span className="brand-name">{t('appName')}</span>
            <span className="brand-tag">{t('tagline')}</span>
          </div>
        </div>
        <MenuBar menus={menus} />
        <div className="vsep" />
        <nav className="seg" role="tablist" aria-label="View">
          <button role="tab" aria-selected={tab === 'build'} data-testid="tab-build" className={tab === 'build' ? 'active' : ''} onClick={() => setTab('build')}><Hammer size={14} />{t('tabBuild')}</button>
          <button role="tab" aria-selected={tab === 'monitor'} data-testid="tab-monitor" className={tab === 'monitor' ? 'active' : ''} onClick={() => setTab('monitor')}><Activity size={14} />{t('tabMonitor')}</button>
        </nav>
        <div className="spacer" />
        <div className="scenario-chip" title={`${scenario.name} · seed ${scenario.seed}`}>
          <span className="scenario-name">{scenario.name}</span>
          <span className="muted">seed {scenario.seed}</span>
        </div>
        {mode === 'beginner' && advancedActive(scenario) && <span className="badge" data-testid="advanced-badge" title="Some settings only visible in advanced mode are affecting this run">{t('advancedActive')}</span>}
        <button
          type="button"
          role="switch"
          aria-checked={mode === 'advanced'}
          aria-label="Advanced mode"
          data-testid="mode-toggle"
          data-mode={mode}
          className={`mode-switch m-${mode}`}
          onClick={() => setMode(mode === 'advanced' ? 'beginner' : 'advanced')}
          title={mode === 'advanced' ? 'Switch to Beginner mode' : 'Switch to Advanced mode'}
        >
          <span className="mode-knob" aria-hidden="true" />
          <span className="mode-opt opt-beginner"><Sprout size={13} />{t('beginner')}</span>
          <span className="mode-opt opt-advanced"><FlaskConical size={13} />{t('advanced')}</span>
        </button>
        <a className="icon-link" data-testid="github-link" href={LINKS.repo} target="_blank" rel="noopener noreferrer" aria-label={t('githubLink')} title={t('githubLink')}>
          <Github size={17} />
        </a>
      </header>
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}

      {/* Always rendered (empty when there is nothing to say) so the page grid keeps its 4 rows. */}
      <div className="banners">
        {heldScripts && (
          <div className="banner warn held-scripts" data-testid="untrusted-scripts">
            <span>{t('heldScripts').replace('{n}', String(heldScripts.length))}</span>
            <button className="small" data-testid="enable-scripts" onClick={enableScripts}>{t('enableScripts')}</button>
            <button className="small" data-testid="discard-scripts" onClick={() => setHeldScripts(null)}>{t('discardScripts')}</button>
            <details>
              <summary>{t('reviewScripts')}</summary>
              {heldScripts.map((s) => <div key={s.id}><b>{s.name}</b><pre>{s.code}</pre></div>)}
            </details>
          </div>
        )}
        {locked && <div className="banner info" data-testid="locked-banner">{t('locked')}</div>}
        {view.error && <div className="banner danger">Engine error: {view.error}</div>}
        {view.nondeterministic && <div className="banner danger" data-testid="nondeterministic">{t('nondeterministic')}: {view.nondeterministic}</div>}
      </div>

      <main className={`body tab-${tab}`}>
        <section className="build" style={{ display: tab === 'build' ? undefined : 'none' }}>
          <aside className="left">
            <div className="section-title">{t('palette')}</div>
            <div className="hint">{t('paletteHint')}</div>
            <div className="palette">
              {KINDS.map((k) => (
                <div
                  key={k}
                  className={`palette-item kind-${k}${locked ? ' disabled' : ''}`}
                  data-testid={`palette-${k}`}
                  draggable={!locked}
                  onDragStart={(e) => { e.dataTransfer.setData('application/ds-node', k); e.dataTransfer.effectAllowed = 'move'; }}
                  onClick={() => { if (locked) return; let id = ''; onChange((s) => { id = addNode(s, k, 80 + (s.nodes.length % 5) * 200, 80 + Math.floor(s.nodes.length / 5) * 140); }); setTimeout(() => id && setSelection({ kind: 'node', id }), 0); }}
                >
                  <KindIcon kind={k} size={15} />
                  <span>{KIND_LABEL[k]}</span>
                </div>
              ))}
            </div>
            <div className="section-title">{t('scenarios')}</div>
            <div className="library" data-testid="library">
              {PRESETS.map((p) => (
                <button key={p.id} data-testid={`preset-${p.id}`} className={presetId === p.id ? 'active' : ''} onClick={() => loadScenario(p.build(), p.id)}>{p.title}</button>
              ))}
              <button data-testid="preset-empty" onClick={() => loadScenario(emptyScenario('My system'), null)}>Empty canvas</button>
              {saved.length > 0 && <div className="muted small">Saved in this browser</div>}
              {saved.map((s) => <button key={s.id} onClick={() => loadScenario(structuredClone(s.scenario), null)}>{s.name}</button>)}
            </div>
            {preset && (
              <div className="brief" data-testid="brief">
                <div className="section-title">About: {preset.title}</div>
                <p>{preset.brief}</p>
                <div className="muted small">Watch in Monitor</div>
                <ul>{preset.watch.map((w) => <li key={w}>{w}</li>)}</ul>
                <details>
                  <summary>Try this</summary>
                  <ul>{preset.hints.map((h) => <li key={h}>{h}</li>)}</ul>
                </details>
                <div className="muted small">{preset.refs}</div>
              </div>
            )}
          </aside>

          <div className="center">
            <div className="chaos-bar" data-testid="chaos-bar">
              <span className="bar-title">{t('chaos')}</span>
              <div className="btn-group" role="group" aria-label="Node chaos">
                <span className="group-label">Node</span>
                <button className="with-icon" data-testid="chaos-kill" disabled={!selNode || selNode.kind === 'client'} onClick={() => fire({ type: 'kill', target: selNode!.id, value: 0 })}><Skull size={13} />Kill</button>
                <button className="with-icon" data-testid="chaos-restart" disabled={!selNode} onClick={() => fire({ type: 'restart', target: selNode!.id, value: 0 })}><Power size={13} />Restart node</button>
                <button className="with-icon" data-testid="chaos-slow" disabled={!selNode || !(selNode.kind === 'service' || selNode.kind === 'database')} onClick={() => fire({ type: 'slow', target: selNode!.id, value: 20, fraction: 1, durationMs: 0 })}><Hourglass size={13} />Slow ×20</button>
                <button className="with-icon" data-testid="chaos-leak" disabled={!selNode || selNode.kind !== 'service'} onClick={() => fire({ type: 'leak', target: selNode!.id, value: 2048, durationMs: 0 })}><Droplets size={13} />Memory leak</button>
              </div>
              <div className="btn-group" role="group" aria-label="Edge chaos">
                <span className="group-label">Edge</span>
                <button className="with-icon" data-testid="chaos-drop" disabled={!selEdge} onClick={() => fire({ type: 'drop', target: selEdge!.id, value: 20, durationMs: 0 })}><Unplug size={13} />Drop 20%</button>
              </div>
              <div className="btn-group" role="group" aria-label="Traffic chaos">
                <span className="group-label">Traffic</span>
                <button className="with-icon" data-testid="chaos-spike" onClick={() => fire({ type: 'spike', target: '*', value: 3, durationMs: 20000 })}><TrendingUp size={13} />Spike ×3 (20 s)</button>
              </div>
              {view.inputs.length > 0 && <span className="muted small" data-testid="input-count">{view.inputs.length} live action(s) recorded</span>}
            </div>
            <Canvas scenario={scenario} locked={locked} last={last} live={view.nodes} selection={selection} onSelect={setSelection} onChange={onChange} />
          </div>

          <aside className="right">
            <div className="side-tabs">
              <button data-testid="side-settings" className={`with-icon${side === 'inspector' ? ' active' : ''}`} onClick={() => setSide('inspector')}><Settings size={13} />{t('inspector')}</button>
              {mode === 'advanced' && <button data-testid="side-scripts" className={`with-icon${side === 'scripts' ? ' active' : ''}`} onClick={() => setSide('scripts')}><Code2 size={13} />{t('scripts')}{scenario.scripts.length ? ` (${scenario.scripts.length})` : ''}</button>}
              {mode === 'advanced' && <button data-testid="side-yaml" className={`with-icon${side === 'yaml' ? ' active' : ''}`} onClick={() => setSide('yaml')}><FileCode size={13} />{t('yaml')}</button>}
            </div>
            {side === 'inspector' && <Inspector scenario={scenario} selection={selection} mode={mode} locked={locked} onChange={onChange} onSelect={setSelection} />}
            {side === 'scripts' && <ScriptsPanel scenario={scenario} locked={locked} onChange={onChange} scriptState={view.scriptState} errors={view.scriptErrors} />}
            {side === 'yaml' && <YamlPanel scenario={scenario} locked={locked} onReplace={(s) => { setScenario(s); setPresetId(null); }} />}
          </aside>
        </section>

        <section className="monitor-wrap" style={{ display: tab === 'monitor' ? undefined : 'none' }}>
          <Monitor view={view} scenario={scenario} baseline={baseline} mode={mode} onPin={pin} onClearBaseline={() => setBaseline(null)} active={tab === 'monitor'} />
        </section>

        {/* Run-complete overlay: covers whichever tab is open when the run ends. */}
        {complete && !dismissed && summary && (
          <div className="done-overlay" data-testid="run-complete">
            <div className="done-card" role="dialog" aria-labelledby="done-title">
              <button className="done-close" aria-label={t('dismiss')} title={t('dismiss')} onClick={() => setDismissed(true)}><X size={16} /></button>
              <div className="done-icon"><Flag size={22} /></div>
              <h2 id="done-title">{t('runComplete')}</h2>
              <p className="muted">{scenario.name} · {series.length} s simulated · seed {scenario.seed}</p>
              <div className="done-stats">
                <div><span className={okPct >= 99 ? 'good' : okPct >= 90 ? 'warn' : 'bad'}>{okPct.toFixed(1)}%</span><label>success</label></div>
                <div><span>{fmtK(summary.s5xx)}</span><label>5xx + timeouts</label></div>
                <div><span>{Math.round(summary.p99Max).toLocaleString()} ms</span><label>worst p99</label></div>
              </div>
              <div className="done-actions">
                <button className="primary with-icon" data-testid="overlay-restart" autoFocus onClick={() => { setDismissed(true); newRun(); }}><RotateCcw size={15} />{t('newRun')}</button>
                <button className="with-icon" data-testid="overlay-metrics" onClick={() => { setDismissed(true); setTab('monitor'); }}><LineChart size={15} />{t('checkMetrics')}</button>
              </div>
              <button className="link small" data-testid="overlay-dismiss" onClick={() => setDismissed(true)}>{t('dismiss')}</button>
            </div>
          </div>
        )}
      </main>

      <Timeline view={view} speed={speed} onSpeed={setSpeed} onNewRun={newRun} />
      {toast && <div className="toast" data-testid="toast">{toast}</div>}
    </div>
  );
}

function fmtK(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString();
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scenario';
}

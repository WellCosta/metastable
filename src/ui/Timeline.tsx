import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Gauge, Pause, Play, Repeat, RotateCcw, SkipForward } from 'lucide-react';
import { useState } from 'react';
import { t } from './i18n';
import { sim, type SimView } from './simClient';

const SPEEDS: Array<[number, string]> = [[1, '1×'], [5, '5×'], [20, '20×'], [100, '100×'], [0, 'Max']];

export type PlayState = 'playing' | 'paused' | 'ended';

export function playState(view: SimView): PlayState {
  if (view.playing) return 'playing';
  return view.tick >= view.maxTick ? 'ended' : 'paused';
}

/** One button that adapts to the run: play, pause, or replay from the start once the run has ended. */
export function togglePlay(view: SimView, speed: number) {
  const st = playState(view);
  if (st === 'playing') sim.pause();
  else if (st === 'ended') { sim.seek(0); sim.play(speed); }
  else sim.play(speed);
}

export function Timeline({ view, speed, onSpeed, onNewRun }: { view: SimView; speed: number; onSpeed(v: number): void; onNewRun(): void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const tick = drag ?? view.tick;
  const seconds = (view.tick * view.tickMs) / 1000;
  const st = playState(view);
  const atStart = view.tick === 0;
  const atEnd = view.tick >= view.maxTick;
  const PlayIcon = st === 'playing' ? Pause : st === 'ended' ? Repeat : Play;
  const playLabel = st === 'playing' ? t('pause') : st === 'ended' ? t('replay') : t('play');
  return (
    <div className="timeline" data-testid="timeline">
      <div className="transport" role="group" aria-label="Playback">
        <button className="tbtn" data-testid="step-back-10" onClick={() => sim.step(-10)} disabled={atStart} title={t('stepBack10')} aria-label={t('stepBack10')}><ChevronsLeft size={16} /><span className="tlabel">10</span></button>
        <button className="tbtn" data-testid="step-back" onClick={() => sim.step(-1)} disabled={atStart} title={t('stepBack')} aria-label={t('stepBack')}><ChevronLeft size={16} /><span className="tlabel">1</span></button>
        <button
          className={`play-btn st-${st}`}
          data-testid="play-pause"
          data-state={st}
          onClick={() => togglePlay(view, speed)}
          title={`${playLabel} (Space)`}
          aria-label={playLabel}
        >
          <PlayIcon size={18} fill={st === 'ended' ? 'none' : 'currentColor'} />
        </button>
        <button className="tbtn" data-testid="step-fwd" onClick={() => sim.step(1)} disabled={atEnd} title={t('stepFwd')} aria-label={t('stepFwd')}><span className="tlabel">1</span><ChevronRight size={16} /></button>
        <button className="tbtn" data-testid="step-fwd-10" onClick={() => sim.step(10)} disabled={atEnd} title={t('stepFwd10')} aria-label={t('stepFwd10')}><span className="tlabel">10</span><ChevronsRight size={16} /></button>
        <button className="tbtn" data-testid="next-event" onClick={() => sim.nextEvent()} disabled={atEnd} title="Jump to the next tick with an event" aria-label={t('nextEvent')}><SkipForward size={15} /></button>
      </div>

      <div className="track">
        <input
          className="scrubber"
          data-testid="scrubber"
          type="range"
          aria-label="Timeline position"
          min={0}
          max={view.maxTick}
          value={tick}
          onChange={(e) => { const v = Number(e.target.value); setDrag(v); sim.seek(v); }}
          onMouseUp={() => setDrag(null)}
          onKeyUp={() => setDrag(null)}
          onBlur={() => setDrag(null)}
          style={{ ['--frontier' as any]: `${(100 * view.frontier) / Math.max(1, view.maxTick)}%` }}
        />
        <span className="clock" data-testid="clock">
          tick <b data-testid="tick">{view.tick}</b> / {view.maxTick} · {seconds.toFixed(2)} s
        </span>
      </div>

      <div className="tl-right">
        <label className="speed" title={t('speed')}>
          <Gauge size={14} aria-hidden="true" />
          <select data-testid="speed" aria-label={t('speed')} value={speed} onChange={(e) => { const v = Number(e.target.value); onSpeed(v); if (view.playing) { sim.pause(); sim.play(v); } }}>
            {SPEEDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <button className="with-icon" data-testid="new-run" onClick={onNewRun} title={t('newRunTitle')}><RotateCcw size={14} />{t('newRun')}</button>
      </div>
    </div>
  );
}

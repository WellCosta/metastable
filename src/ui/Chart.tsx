import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface Line {
  label: string;
  values: (number | null)[];
  color: string;
  dash?: boolean;
}

interface Props {
  title: string;
  lines: Line[];
  length: number; // number of x points (seconds)
  cursor?: number; // current second
  unit?: string;
  testId?: string;
  height?: number;
}

/** Time-series chart (x = virtual seconds). Recreated when the set of lines changes. */
export function Chart({ title, lines, length, cursor, unit, testId, height = 180 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const shape = lines.map((l) => l.label + (l.dash ? '~' : '')).join('|');

  useEffect(() => {
    if (!host.current) return;
    const el = host.current;
    const opts: uPlot.Options = {
      width: Math.max(200, el.clientWidth),
      height,
      legend: { show: true },
      scales: { x: { time: false } },
      axes: [
        { stroke: '#9aa4b2', grid: { stroke: '#2a2f3a' }, ticks: { stroke: '#2a2f3a' }, label: 's' },
        { stroke: '#9aa4b2', grid: { stroke: '#2a2f3a' }, ticks: { stroke: '#2a2f3a' }, size: 56, values: (_u, vals) => vals.map((v) => fmt(v) + (unit ?? '')) },
      ],
      series: [{ label: 's' }, ...lines.map((l) => ({ label: l.label, stroke: l.color, width: l.dash ? 1.25 : 1.75, dash: l.dash ? [5, 4] : undefined, points: { show: false } }))],
      hooks: {
        draw: [
          (u) => {
            const c = (u as any).__cursor as number | undefined;
            if (c === undefined) return;
            const x = u.valToPos(c, 'x', true);
            const ctx = u.ctx;
            ctx.save();
            ctx.strokeStyle = '#f5c542';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, u.bbox.top);
            ctx.lineTo(x, u.bbox.top + u.bbox.height);
            ctx.stroke();
            ctx.restore();
          },
        ],
      },
    };
    plot.current = new uPlot(opts, toData(lines, length), el);
    const ro = new ResizeObserver(() => plot.current?.setSize({ width: Math.max(200, el.clientWidth), height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      plot.current?.destroy();
      plot.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, height]);

  useEffect(() => {
    const p = plot.current;
    if (!p) return;
    (p as any).__cursor = cursor;
    p.setData(toData(lines, length));
  });

  return (
    <div className="chart" data-testid={testId}>
      <div className="chart-title">{title}</div>
      <div ref={host} />
    </div>
  );
}

function toData(lines: Line[], length: number): uPlot.AlignedData {
  const n = Math.max(length, ...lines.map((l) => l.values.length), 1);
  const xs = Array.from({ length: n }, (_, i) => i);
  return [xs, ...lines.map((l) => Array.from({ length: n }, (_, i) => (i < l.values.length ? l.values[i] : null)))] as uPlot.AlignedData;
}

export function fmt(v: number): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '';
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  if (a >= 10 || v === Math.round(v)) return String(Math.round(v));
  return v.toFixed(2);
}

export const PALETTE = ['#4cc38a', '#f5a524', '#e5484d', '#7c66dc', '#3e9bff', '#e879f9', '#2dd4bf', '#facc15', '#fb7185', '#a3e635'];

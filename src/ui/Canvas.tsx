import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { capacityRps, KIND_LABEL, makeEdge, makeNode } from '../engine/defaults';
import type { Bucket, NodeKind, NodeStatus, Scenario } from '../engine/types';
import { KindIcon } from './icons';
import type { NodeView } from './simClient';

export type Selection = { kind: 'node' | 'edge'; id: string } | null;

interface Props {
  scenario: Scenario;
  locked: boolean;
  last: Bucket | null;
  live: Record<string, NodeView | null>;
  selection: Selection;
  onSelect(s: Selection): void;
  onChange(f: (s: Scenario) => void): void;
}

interface SimNodeData extends Record<string, unknown> {
  label: string;
  kind: NodeKind;
  load: number;
  cap: number | null;
  status: NodeStatus;
  detail: string;
}

function SimNode({ id, data, selected }: NodeProps<Node<SimNodeData>>) {
  const pct = data.cap ? Math.min(100, (100 * data.load) / data.cap) : 0;
  return (
    <div className={`sim-node kind-${data.kind} st-${data.status}${selected ? ' selected' : ''}`} data-testid={`node-${id}`} data-status={data.status}>
      {data.kind !== 'client' && <Handle type="target" position={Position.Left} data-testid={`handle-in-${id}`} />}
      <div className="sim-node-title"><span className="sim-node-ico"><KindIcon kind={data.kind} size={14} /></span>{data.label}</div>
      <div className="sim-node-load">
        {data.kind === 'client' ? `${Math.round(data.load)} req/s` : data.cap ? `${Math.round(data.load)} / ${Math.round(data.cap)} req/s` : `${Math.round(data.load)} req/s`}
      </div>
      {data.cap ? <div className="bar"><div style={{ width: `${pct}%` }} /></div> : null}
      <div className="sim-node-meta">
        <span>{KIND_LABEL[data.kind]}</span>
        <span className="status-pill">{data.status}</span>
      </div>
      {data.detail && <div className="sim-node-detail">{data.detail}</div>}
      <Handle type="source" position={Position.Right} data-testid={`handle-out-${id}`} />
    </div>
  );
}

const nodeTypes = { sim: SimNode };

function Inner({ scenario, locked, last, live, selection, onSelect, onChange }: Props) {
  const rf = useReactFlow();
  // Sizes React Flow measured for each node. They must be passed back on every node object:
  // without `measured`, React Flow hides a node (visibility: hidden) until it re-measures it.
  // The node objects are rebuilt on every simulation frame, so while a run played every node
  // blinked out of existence each frame; a press landing in that gap hit the background and
  // panned the whole topology out of view.
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});

  const nodes: Node<SimNodeData>[] = useMemo(
    () =>
      scenario.nodes.map((n) => {
        const b = last?.nodes[n.id];
        const lv = live[n.id];
        const status: NodeStatus = lv && !lv.up ? 'crashed' : b?.status ?? 'healthy';
        let detail = '';
        if (lv && (n.kind === 'service' || n.kind === 'database')) detail = `${n.kind === 'database' ? 'conns' : 'slots'} ${lv.slots} · queue ${lv.queue}`;
        else if (lv && n.kind === 'queue') detail = `backlog ${lv.queue}`;
        else if (b && n.kind === 'cache' && b.hits + b.misses > 0) detail = `hit rate ${Math.round((100 * b.hits) / (b.hits + b.misses))}%`;
        return {
          id: n.id,
          type: 'sim',
          position: { x: n.x, y: n.y },
          measured: sizes[n.id],
          selected: selection?.kind === 'node' && selection.id === n.id,
          draggable: true,
          connectable: !locked,
          deletable: !locked,
          data: { label: n.label, kind: n.kind, load: n.kind === 'client' ? (last ? last.sent : 0) : b?.arrivals ?? 0, cap: capacityRps(n), status, detail },
        };
      }),
    [scenario.nodes, last, live, selection, locked, sizes],
  );

  const edges: Edge[] = useMemo(
    () =>
      scenario.edges.map((e) => {
        const flow = last?.edges[e.id] ?? 0;
        const active = flow > 0;
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          animated: active,
          selected: selection?.kind === 'edge' && selection.id === e.id,
          deletable: !locked,
          label: active ? `${flow}/s` : undefined,
          markerEnd: { type: MarkerType.ArrowClosed, color: active ? '#4cc38a' : '#5b6170' },
          style: { stroke: active ? '#4cc38a' : '#5b6170', strokeWidth: 1.75, strokeDasharray: '6 4' },
          labelStyle: { fill: '#c9d1d9', fontSize: 11 },
          labelBgStyle: { fill: '#16181d' },
          data: {},
          className: `edge-${e.id}`,
        };
      }),
    [scenario.edges, last, selection, locked],
  );

  const wrapRef = useRef<HTMLDivElement>(null);

  /** The part of the flow that is visible on screen, in flow coordinates. */
  const visibleRect = useCallback(() => {
    const el = wrapRef.current;
    if (!el || !el.clientWidth || !el.clientHeight) return null;
    const { x, y, zoom } = rf.getViewport();
    return { left: -x / zoom, top: -y / zoom, right: (el.clientWidth - x) / zoom, bottom: (el.clientHeight - y) / zoom };
  }, [rf]);

  const nodeSize = useCallback((id: string) => {
    const m = rf.getInternalNode(id)?.measured;
    return { w: m?.width ?? 176, h: m?.height ?? 80 };
  }, [rf]);

  // Keep a dragged node fully inside the visible canvas: dropped past the edge, it used to end up
  // hidden behind a side panel, the header or the timeline, where it could not be grabbed again.
  const clampToView = useCallback((id: string, p: { x: number; y: number }) => {
    const v = visibleRect();
    if (!v) return p;
    const { w, h } = nodeSize(id);
    return {
      x: Math.min(Math.max(p.x, v.left), Math.max(v.left, v.right - w)),
      y: Math.min(Math.max(p.y, v.top), Math.max(v.top, v.bottom - h)),
    };
  }, [visibleRect, nodeSize]);

  // A pan of the background has no bounds; if it leaves no node in view, bring the topology back.
  const onMoveEnd = useCallback((ev: unknown) => {
    if (!ev || !scenario.nodes.length) return; // ignore programmatic moves (fitView itself)
    const v = visibleRect();
    if (!v) return;
    const anyVisible = scenario.nodes.some((n) => {
      const { w, h } = nodeSize(n.id);
      return n.x + w > v.left && n.x < v.right && n.y + h > v.top && n.y < v.bottom;
    });
    if (!anyVisible) rf.fitView({ padding: 0.2, maxZoom: 1, duration: 250 });
  }, [rf, scenario.nodes, visibleRect, nodeSize]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const dims = changes.filter((c) => c.type === 'dimensions' && c.dimensions) as Array<{ id: string; dimensions: { width: number; height: number } }>;
      if (dims.length) {
        setSizes((prev) => {
          let next = prev;
          for (const d of dims) {
            const p = prev[d.id];
            if (p && p.width === d.dimensions.width && p.height === d.dimensions.height) continue;
            if (next === prev) next = { ...prev };
            next[d.id] = { width: d.dimensions.width, height: d.dimensions.height };
          }
          return next;
        });
      }
      const moves = changes.filter((c) => c.type === 'position' && c.position) as Array<{ id: string; position: { x: number; y: number } }>;
      const removes = changes.filter((c) => c.type === 'remove').map((c) => (c as any).id as string);
      if (moves.length || (removes.length && !locked)) {
        const clamped = moves.map((m) => ({ id: m.id, position: clampToView(m.id, m.position) }));
        onChange((s) => {
          for (const m of clamped) {
            const n = s.nodes.find((x) => x.id === m.id);
            if (n) { n.x = Math.round(m.position.x); n.y = Math.round(m.position.y); }
          }
          if (removes.length && !locked) {
            s.nodes = s.nodes.filter((n) => !removes.includes(n.id));
            s.edges = s.edges.filter((e) => !removes.includes(e.source) && !removes.includes(e.target));
            s.scripts = s.scripts.map((sc) => (sc.nodeId && removes.includes(sc.nodeId) ? { ...sc, nodeId: null } : sc));
          }
        });
      }
    },
    [onChange, locked, clampToView],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removes = changes.filter((c) => c.type === 'remove').map((c) => (c as any).id as string);
      if (removes.length && !locked) onChange((s) => { s.edges = s.edges.filter((e) => !removes.includes(e.id)); });
    },
    [onChange, locked],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (locked || !c.source || !c.target || c.source === c.target) return;
      onChange((s) => {
        const tgt = s.nodes.find((n) => n.id === c.target);
        if (!tgt || tgt.kind === 'client') return;
        if (s.edges.some((e) => e.source === c.source && e.target === c.target)) return;
        let i = s.edges.length + 1;
        while (s.edges.some((e) => e.id === `e${i}`)) i++;
        s.edges.push(makeEdge(`e${i}`, c.source!, c.target!));
      });
    },
    [onChange, locked],
  );

  const onDrop = useCallback(
    (ev: React.DragEvent) => {
      ev.preventDefault();
      const kind = ev.dataTransfer.getData('application/ds-node') as NodeKind;
      if (!kind || locked) return;
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      onChange((s) => addNode(s, kind, p.x - 80, p.y - 30));
    },
    [rf, onChange, locked],
  );

  return (
    <div className="canvas" data-testid="canvas" ref={wrapRef} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={onDrop}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_, n) => onSelect({ kind: 'node', id: n.id })}
        onEdgeClick={(_, e) => onSelect({ kind: 'edge', id: e.id })}
        onPaneClick={() => onSelect(null)}
        onMoveEnd={onMoveEnd}
        // No auto-pan while dragging: holding a node or a new connection near the edge kept scrolling
        // the view and pushed the whole topology out of sight ("the canvas got cleared").
        autoPanOnNodeDrag={false}
        autoPanOnConnect={false}
        nodesConnectable={!locked}
        deleteKeyCode={locked ? null : ['Delete', 'Backspace']}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.2}
        proOptions={{ hideAttribution: false }}
        colorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color="#3a3f4b" />
        <Controls showInteractive />
      </ReactFlow>
    </div>
  );
}

export function addNode(s: Scenario, kind: NodeKind, x: number, y: number): string {
  let i = 1;
  while (s.nodes.some((n) => n.id === `${kind}-${i}`)) i++;
  const id = `${kind}-${i}`;
  const count = s.nodes.filter((n) => n.kind === kind).length;
  s.nodes.push(makeNode(kind, id, Math.round(x), Math.round(y), count ? `${KIND_LABEL[kind]} ${count + 1}` : KIND_LABEL[kind]));
  return id;
}

export function Canvas(p: Props) {
  return (
    <ReactFlowProvider>
      <Inner {...p} />
    </ReactFlowProvider>
  );
}

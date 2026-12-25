import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Background, BaseEdge, Controls, EdgeLabelRenderer, getSmoothStepPath, getViewportForBounds, Handle, MarkerType, MiniMap, Position, ReactFlow, useStore } from '@xyflow/react';
import { Bot, CheckCircle2, ClipboardList, Database, Diamond, FileText, GitFork, Mail, Play, Plug, Settings2, TriangleAlert, UserRound } from 'lucide-react';
import ELK from 'elkjs/lib/elk-api.js';
import ElkWorker from 'elkjs/lib/elk-worker.min.js?worker';
import { arrangeProcessLanes, laneMinimumZoom, laneViewportPadding, layoutProcess, LLM_REVIEW_ACTOR, roundedProcessPath } from './process-layout.js';
import { ProcessNodePreview } from './process-node-preview.jsx';
import '@xyflow/react/dist/style.css';

let elk;
const actors = { API: 'integration', 'База данных': 'database', Документ: 'document', Сообщение: 'message' };
const icons = { start: Play, end: CheckCircle2, decision: Diamond, parallel: GitFork, ai: Bot, automation: Settings2,
  manual: UserRound, integration: Plug, database: Database, document: FileText, message: Mail, neutral: ClipboardList };

function operationType(node) {
  if (node.kind && node.kind !== 'task') return node.kind;
  if (node.actor === LLM_REVIEW_ACTOR) return 'ai';
  if (node.automated || node.actor === 'Автоматизация (проект)') return 'automation';
  return Object.hasOwn(actors, node.actor) ? actors[node.actor] : node.actor && node.actor !== 'Участник не указан' ? 'manual' : 'neutral';
}

const OperationNode = memo(function OperationNode({ dragging, data: { node, flowchart, detailed, active, muted, editing, allowPreview, onSelect, preview } }) {
  const type = operationType(node);
  const Icon = icons[type] || icons.neutral;
  const warning = node.changes.some((change) => change.kind === 'bottleneck');
  const level = useRef(null);
  const density = useStore((state) => {
    const zoom = state.transform[2];
    if (level.current == null) level.current = zoom < .45 ? 0 : zoom > .85 ? 2 : 1;
    else if (zoom < .42) level.current = 0;
    else if (zoom > .88) level.current = 2;
    else if ((level.current === 0 && zoom > .48) || (level.current === 2 && zoom < .82)) level.current = 1;
    return level.current;
  });
  return <>
    <Handle type="target" position={flowchart ? Position.Top : Position.Left} isConnectable={editing} />
    <button type="button" className={`process-task flow-${node.kind || 'task'} operation-${type} ${node.actor === LLM_REVIEW_ACTOR ? 'flow-llm-review' : ''} ${warning ? 'process-node-warning' : ''} ${muted ? 'process-node-muted' : ''} ${dragging ? 'process-node-dragging' : ''} ${active ? 'selected-task' : ''}`}
      aria-label={`${node.label}. ${node.actor}. Открыть подробности`} aria-pressed={active}
      onPointerEnter={(event) => { if (allowPreview && !active && !dragging && event.pointerType !== 'touch') preview.current?.show(node, event.currentTarget); }}
      onPointerLeave={() => preview.current?.dismiss()}
      onFocus={(event) => { if (allowPreview && !active && !dragging && event.currentTarget.matches(':focus-visible')) preview.current?.show(node, event.currentTarget); }}
      onBlur={() => preview.current?.dismiss()}
      onClick={(event) => { event.stopPropagation(); preview.current?.close(); onSelect(node.id, event.currentTarget); }}>
      <span className="process-task-meta"><Icon size={detailed ? 19 : 30} strokeWidth={1.8} aria-hidden="true" />
        {warning && <span className="process-warning-icon" aria-label="Узкое место"><TriangleAlert size={12} aria-hidden="true" /></span>}
        {detailed && <span className="process-task-actor">{node.actor}</span>}</span>
      <span className={`process-task-label ${density === 0 && !active ? 'process-overview-label' : ''}`}>{node.label}</span>
      {detailed && node.excerpt && (density === 2 || active) && <span className="process-task-description">{node.excerpt}</span>}
    </button>
    <Handle type="source" position={flowchart ? Position.Bottom : Position.Right} isConnectable={editing} />
  </>;
});

function LaneNode({ data }) {
  return <div className={`process-lane ${data.alternate ? 'alternate-lane' : ''} ${data.actor === LLM_REVIEW_ACTOR ? 'llm-review-lane' : ''} ${data.actor === 'Автоматизация (проект)' ? 'proposed-lane' : ''}`}>
    <div className="process-lane-label">{data.actor}</div>
  </div>;
}

const ProcessEdge = memo(function ProcessEdge({ id, data, markerEnd, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }) {
  const { edge, active, muted, moved } = data;
  const [path, labelX, labelY] = moved || edge.points.length < 2
    ? getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 })
    : [roundedProcessPath(edge.points), edge.x, edge.y];
  return <>
    <g className={`process-route ${edge.returning ? 'process-return-edge' : ''} ${active ? 'process-route-active' : ''} ${muted ? 'process-route-muted' : ''}`}
      >
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={0}
        style={{ stroke: edge.returning ? 'var(--flow-return)' : active ? 'var(--flow-active)' : muted ? 'var(--flow-muted)' : 'var(--flow-line)',
          strokeWidth: active ? 2.5 : 1.75, strokeDasharray: edge.returning ? '5 4' : undefined }} />
    </g>
    {edge.label && !muted && <EdgeLabelRenderer>
      <span className="process-edge-label" title={edge.label} style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}>{edge.label}</span>
    </EdgeLabelRenderer>}
  </>;
});

const nodeTypes = { operation: OperationNode, lane: LaneNode };
const edgeTypes = { process: ProcessEdge };
const minimapColor = (node) => {
  if (node.type === 'lane') return 'transparent';
  return node.data.node.kind === 'decision' ? '#9c98fa' : node.data.node.actor === LLM_REVIEW_ACTOR ? '#a48df5' : '#6897e2';
};

const controlLabels = { 'controls.zoomIn.ariaLabel': 'Приблизить', 'controls.zoomOut.ariaLabel': 'Отдалить',
  'controls.fitView.ariaLabel': 'Вписать всю схему' };

function readableLaneViewport(layout, size, selected) {
  if (!layout?.lanes.length) return undefined;
  const { width, height } = size;
  const { edge, bottom } = laneViewportPadding;
  const graphWidth = layout.lanes[0].width;
  const lastLane = layout.lanes.at(-1);
  const graphHeight = lastLane.top + lastLane.height;
  const zoom = Math.max(laneMinimumZoom, Math.min(1, (width - 2 * edge) / graphWidth, (height - bottom) / graphHeight));
  const item = layout.positions.find((node) => node.id === selected);
  const x = item ? Math.min(edge, width - edge - (item.x + item.width) * zoom) : edge;
  const y = item ? Math.min(edge, height - edge - (item.y + item.height) * zoom) : edge;
  return { x, y, zoom };
}

export default function ProcessCanvas({ nodes, edges, kind, flowchart, detailed, editing, allowPreview, claimPreview, focusBranch, selected, onSelect, onConnect }) {
  const [arranged, setArranged] = useState(null);
  const [size, setSize] = useState(null);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [overrides, setOverrides] = useState({});
  const noMoves = useRef({});
  const viewport = useRef(null), preview = useRef(null);
  const instance = useRef(null), adjusted = useRef(false);
  const moveStart = useRef(null);
  const geometry = JSON.stringify({ nodes: nodes.map(({ id, actor, excerpt }) => ({ id, actor, hasDescription: Boolean(excerpt) })), edges });
  const key = `${flowchart}:${detailed}`;
  const moves = overrides[key] || noMoves.current;
  const layout = useMemo(() => {
    if (arranged?.geometry !== geometry || arranged.key !== key || !size) return null;
    return flowchart ? arranged : arrangeProcessLanes(arranged, size, detailed);
  }, [arranged, geometry, key, size, flowchart, detailed]);
  const laneView = useMemo(() => flowchart ? undefined : readableLaneViewport(layout, size, selected), [flowchart, layout, size, selected]);
  useEffect(() => {
    let active = true;
    preview.current?.close();
    setError(false);
    setArranged(null);
    elk ||= new ELK({ workerFactory: () => new ElkWorker() });
    const graph = JSON.parse(geometry);
    layoutProcess(elk, graph.nodes, graph.edges, flowchart, detailed).then((value) => {
      if (active) setArranged({ ...value, geometry, key });
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [geometry, flowchart, detailed, key, refresh]);
  useEffect(() => {
    let frame;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { clientWidth: width, clientHeight: height } = viewport.current;
        if (width && height) setSize((previous) => previous?.width === width && previous.height === height ? previous : { width, height });
      });
    });
    observer.observe(viewport.current);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => {
    if (!layout || !size || adjusted.current) return;
    const frame = requestAnimationFrame(() => {
      const flow = instance.current;
      if (!flow?.viewportInitialized || adjusted.current) return;
      if (laneView) { flow.setViewport(laneView); return; }
      const bounds = flow.getNodesBounds(flow.getNodes());
      if (bounds.width && bounds.height) flow.setViewport(getViewportForBounds(bounds, size.width, size.height, .02, 2.5, .12));
    });
    return () => cancelAnimationFrame(frame);
  }, [layout, size, laneView]);
  useEffect(() => { if (!allowPreview) preview.current?.close(); }, [allowPreview]);

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const related = new Set([selected]);
  if (focusBranch) {
    const pending = [selected];
    for (let index = 0; index < pending.length; index += 1) {
      for (const edge of layout?.routed || []) {
        if (edge.source === pending[index] && !edge.returning && !related.has(edge.target)) {
          related.add(edge.target);
          pending.push(edge.target);
        }
      }
    }
  }
  const flowNodes = layout ? [
    ...layout.lanes.map((lane, index) => ({ id: `lane:${index}`, type: 'lane', zIndex: -1,
      selectable: false, focusable: false, draggable: false, connectable: false,
      position: { x: 0, y: lane.top }, width: lane.width, height: lane.height,
      data: { actor: lane.actor, alternate: index % 2 !== 0 } })),
    ...layout.positions.map((position) => ({ id: position.id, type: 'operation', focusable: false,
      position: moves[position.id] || { x: position.x, y: position.y }, width: position.width, height: position.height,
      data: { node: byId.get(position.id), flowchart, detailed, editing, allowPreview, active: selected === position.id,
        muted: focusBranch && !related.has(position.id), onSelect, preview } })),
  ] : [];
  const flowEdges = useMemo(() => (layout?.routed || []).map((edge) => {
    const active = selected === edge.source || selected === edge.target;
    const muted = Boolean(selected && !active && !edge.returning);
    return { id: `${edge.source}:${edge.target}`, source: edge.source, target: edge.target, type: 'process',
      data: { edge, active, muted, moved: Boolean(moves[edge.source] || moves[edge.target]) }, zIndex: active ? 2 : 0, focusable: false,
      markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: edge.returning ? 'var(--flow-return)'
        : active ? 'var(--flow-active)' : muted ? 'var(--flow-muted)' : 'var(--flow-line)' } };
  }), [layout, selected, moves]);
  const title = kind === 'as-is' ? 'AS-IS' : 'TO-BE';
  return <div className="process-diagram-pane">
    <div className="process-pane-heading"><strong>{title} · {kind === 'as-is' ? 'Текущий процесс' : 'Предлагаемый процесс'}</strong>
      {layout?.routed.some((edge) => edge.returning) && <span className="process-return-caption"><i aria-hidden="true" /> Возврат к предыдущему шагу</span>}
      <button type="button" className="process-arrange" onClick={() => {
        preview.current?.close();
        adjusted.current = false;
        setOverrides((previous) => ({ ...previous, [key]: {} }));
        setRefresh((value) => value + 1);
      }}>Авторазложить</button>
    </div>
    <div ref={viewport} className={`process-viewport ${flowchart ? '' : 'process-lanes'} ${detailed ? 'process-detailed' : 'process-compact'} ${editing ? 'process-editable' : ''} ${selected ? 'process-edges-focused' : ''}`}
      role="region" aria-label={`${title}: интерактивная схема`}
      onPointerDownCapture={(event) => {
        if (event.target.closest('.react-flow__minimap')) adjusted.current = true;
      }}
      onKeyDown={(event) => { if (event.key === 'Escape') preview.current?.close(); }}>
      {error ? <p className="process-layout-status" role="alert">Не удалось расположить блоки. Схему можно открыть в редакторе или скачать в BPMN.</p>
        : !layout ? <p className="process-layout-status" role="status">Располагаем блоки…</p>
        : <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          defaultViewport={laneView} fitView={flowchart} fitViewOptions={{ padding: .12 }} minZoom={.02} maxZoom={2.5} colorMode="dark" ariaLabelConfig={controlLabels}
          onInit={(flow) => { instance.current = flow; adjusted.current = false; }}
          nodesDraggable={editing} nodesConnectable={editing} elementsSelectable={false} deleteKeyCode={null}
          isValidConnection={({ source, target }) => source !== target && byId.get(source)?.kind !== 'end'
            && byId.get(target)?.kind !== 'start' && !(edges || []).some((edge) => edge.source === source && edge.target === target)}
          onConnect={onConnect} onConnectStart={() => preview.current?.close()}
          onNodesChange={(changes) => {
            if (!editing) return;
            const moved = changes.filter((change) => change.type === 'position' && change.position);
            if (moved.length) setOverrides((previous) => ({
              ...previous, [key]: { ...previous[key], ...Object.fromEntries(moved.map((change) => [change.id, change.position])) },
            }));
          }}
          onMoveStart={(_, position) => {
            moveStart.current = position;
            preview.current?.close();
          }}
          onMove={(event, position) => {
            const start = moveStart.current;
            if (event && start && (Math.abs(position.x - start.x) > .5 || Math.abs(position.y - start.y) > .5
              || Math.abs(position.zoom - start.zoom) > .001)) adjusted.current = true;
          }}
          onNodeDragStart={() => preview.current?.close()}
          zoomOnScroll={false} zoomOnDoubleClick={false} zoomActivationKeyCode="Control"
          onPaneClick={() => onSelect(null)} proOptions={{ hideAttribution: true }}>
          <Background bgColor="var(--diagram-canvas)" color="var(--diagram-grid)" gap={20} size={1} />
          <Controls showInteractive={false} position="bottom-left" aria-label="Масштаб схемы"
            onZoomIn={() => { adjusted.current = true; }} onZoomOut={() => { adjusted.current = true; }}
            onFitView={() => { adjusted.current = true; }} />
          {nodes.length > 3 && <MiniMap nodeColor={minimapColor} style={{ width: 130, height: flowchart ? 84 : 60 }} pannable zoomable ariaLabel="Мини-карта схемы" />}
        </ReactFlow>}
      <ProcessNodePreview ref={preview} viewport={viewport} onStart={() => claimPreview(preview)} />
    </div>
  </div>;
}

import React, { useEffect, useId, useRef, useState } from 'react';
import { Bot, CheckCircle2, ClipboardList, Diamond, Download, GitCompareArrows, GitFork, LoaderCircle, Maximize2, Minimize2, Pencil, Play, Settings2, X } from 'lucide-react';
import { processLayout } from './process-layout.js';
import { ProcessEditor, flowKinds } from './process-editor.jsx';

const LLM_REVIEW_ACTOR = 'LLM (проект)';
const nodeIcons = { start: Play, end: CheckCircle2, decision: Diamond, parallel: GitFork };

function isLlmReview(node) {
  return node.kind === 'task' && node.actor === LLM_REVIEW_ACTOR;
}

function NodeIcon({ node, size }) {
  const Icon = nodeIcons[node.kind] || (isLlmReview(node) ? Bot : node.automated ? Settings2 : ClipboardList);
  return <Icon size={size} aria-hidden="true" />;
}

function actionLabel(node) {
  const label = node.label.toLocaleLowerCase('ru').startsWith(node.actor.toLocaleLowerCase('ru') + ' ')
    ? node.label.slice(node.actor.length).trim() : node.label;
  return label ? label[0].toLocaleUpperCase('ru') + label.slice(1) : node.label;
}

function DiagramCanvas({ nodes, edges, kind, selected, onSelect }) {
  const viewport = useRef(null);
  const [size, setSize] = useState({ width: 1000, height: 370 });
  const arrowId = useId().replace(/:/g, '');
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  const layout = processLayout(nodes, size.width, size.height, edges);
  const narrowPadding = layout.nodeHeight < 72 || layout.fontSize < 11;
  const labelSpace = layout.nodeHeight - (narrowPadding ? 26 : 32);
  const visibleLines = Math.max(1, Math.min(4, Math.floor(labelSpace / (layout.fontSize * 1.25))));
  const isConnected = (edge) => edge.source === selected || edge.target === selected;
  const connections = [...layout.routed].sort((a, b) => Number(isConnected(a)) - Number(isConnected(b)));
  return <div className="process-diagram-pane">
    <div className="process-pane-heading">
      <strong>{kind === 'as-is' ? 'AS-IS · Текущий процесс' : 'TO-BE · Предлагаемый процесс'}</strong>
      {layout.routed.some((edge) => edge.returning) && <span className="process-return-caption"><i aria-hidden="true" /> Возврат к предыдущему шагу</span>}
      <span>Участников: {layout.actors.length} · действий: {nodes.length}</span>
    </div>
    <div ref={viewport} className="process-viewport" role="region" aria-label={`${kind === 'as-is' ? 'AS-IS' : 'TO-BE'}: вся схема в окне без прокрутки`}>
      <div className="process-scaled-surface" style={{ width: layout.width, height: layout.height }}>
        <div className="process-canvas" style={{ width: layout.width, height: layout.height }}>
          {layout.lanes.map((lane) => <div className={`process-lane ${lane.actor === LLM_REVIEW_ACTOR ? 'llm-review-lane' : ''} ${lane.actor === 'Автоматизация (проект)' ? 'proposed-lane' : ''}`} key={lane.actor}
            style={{ top: lane.top, height: lane.height, width: layout.width }}>
            <div className="process-lane-label" style={{ width: layout.labelWidth }}>{lane.actor}</div>
          </div>)}
          <svg className={`process-edges ${selected ? 'process-edges-focused' : ''}`} width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              {[['', 'var(--flow-line)'], ['-active', 'var(--flow-active)'], ['-return', 'var(--flow-return)']].map(([suffix, color]) =>
                <marker key={suffix} id={arrowId + suffix} markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" refX="11" refY="6" orient="auto">
                  <path d="M 0 0 L 12 6 L 0 12 z" fill={color} />
                </marker>)}
            </defs>
            {layout.links.map((path, index) => <path key={index} d={path} fill="none" stroke="var(--flow-line, #687b91)" strokeWidth="1.7" strokeLinejoin="round" markerEnd={`url(#${arrowId})`} />)}
            {connections.map((edge) => {
              const active = isConnected(edge);
              const color = edge.returning ? 'return' : active ? 'active' : 'line';
              const marker = color === 'line' ? arrowId : `${arrowId}-${color}`;
              return <g key={`${edge.source}:${edge.target}`} className={`process-route ${edge.returning ? 'process-return-edge' : ''} ${active ? 'process-route-active' : ''}`}>
                <path d={edge.d} fill="none" stroke={`var(--flow-${color})`} strokeWidth={active ? 2.8 : 2.2}
                  strokeLinejoin="round" strokeDasharray={edge.returning ? '5 4' : undefined} markerEnd={`url(#${marker})`} />
              </g>;
            })}
            {connections.filter((edge) => edge.label && (!selected || isConnected(edge))).map((edge) =>
              <text key={`${edge.source}:${edge.target}`} x={edge.x} y={Math.max(11, edge.y)} textAnchor="middle" className="process-edge-label">
                {edge.label.length > 27 ? edge.label.slice(0, 26) + '…' : edge.label}
              </text>)}
            {layout.start && <circle cx={layout.start.x} cy={layout.start.y} r="8" fill="var(--flow-event-fill, white)" stroke="var(--flow-event-stroke, #57718c)" strokeWidth="2" />}
            {layout.end && <circle cx={layout.end.x} cy={layout.end.y} r="8" fill="var(--flow-event-fill, white)" stroke="var(--flow-event-stroke, #57718c)" strokeWidth="3.5" />}
          </svg>
          {layout.positions.map((node, index) => <button key={node.id}
            className={`process-task flow-${node.kind || 'task'} ${layout.dense ? 'dense-task' : ''} ${node.automated ? 'automated-task' : node.changes.length ? 'changing-task' : ''} ${isLlmReview(node) ? 'flow-llm-review' : ''} ${selected === node.id ? 'selected-task' : ''}`}
            style={{ left: node.x, top: node.y, width: node.width, height: node.height, fontSize: layout.fontSize, padding: layout.dense ? 0 : narrowPadding ? '5px 6px' : '8px 10px' }}
            title={node.label} aria-label={`${index + 1}. ${node.label}. ${node.actor}. Открыть подробности`} aria-pressed={selected === node.id} onClick={() => onSelect(node.id)}>
            {layout.dense ? (node.width > 14 && node.height > 11 ? <span aria-hidden="true">{index + 1}</span> : null) : <>
              <span className="process-task-meta" style={{ fontSize: Math.min(10, layout.fontSize) }}>
                <NodeIcon node={node} size={Math.min(14, layout.fontSize + 1)} />
                {layout.compact && <span className="process-task-actor">{node.actor}</span>}
                {node.changes.length > 0 && !node.automated && <span className="process-change-dot" />}
              </span>
              <span className="process-task-label" style={{ WebkitLineClamp: visibleLines }}>{actionLabel(node)}</span>
            </>}
          </button>)}
        </div>
      </div>
    </div>
  </div>;
}

function sequentialGraph(nodes) {
  const steps = [{ id: 'start', title: 'Начало', actor: nodes[0]?.actor || 'Процесс', kind: 'start' },
    ...nodes.map((node) => ({ id: node.id, title: node.label.slice(0, 450), actor: node.actor, kind: 'task', base_id: node.id })),
    { id: 'end', title: 'Завершение', actor: nodes.at(-1)?.actor || 'Процесс', kind: 'end' }];
  return { nodes: steps, edges: steps.slice(1).map((step, index) => ({ source: steps[index].id, target: step.id, label: '' })) };
}

export function ProcessDiagrams({ documentId, report, model, api, refresh, disabled, onFinding, onBusyChange }) {
  const draft = report.process_diagrams;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState([]);
  const [view, setView] = useState('as-is');
  const [expanded, setExpanded] = useState(false);
  const frameId = useId();
  const [selected, setSelected] = useState(null);
  const [selectedVariant, setSelectedVariant] = useState('as-is');
  const [editing, setEditing] = useState(false);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  useEffect(() => { setExcluded([]); setError(''); setSelected(null); }, [documentId, draft]);
  const findings = report.findings;
  const enabled = (node) => findings.filter((item) => node.finding_ids.includes(item.id) && !excluded.includes(item.id));
  const currentNodes = (draft?.nodes || []).map((node) => ({ ...node, changes: enabled(node), label: node.title, actor: node.actor || 'Участник не указан' }));
  const proposedNodes = currentNodes.map((node) => node.changes.length ? {
    ...node, actor: 'Автоматизация (проект)', label: node.changes.map((item) => item.proposal).join(' '), automated: true,
  } : node);
  const route = `/documents/${documentId}/process-diagrams`;
  const activeFlow = draft?.flows?.[view];
  const graphNodes = (variant, legacy) => draft?.flows?.[variant]?.nodes.map((node) => {
    const source = currentNodes.find((item) => item.id === node.base_id);
    const automated = variant === 'to-be' && source?.changes.length > 0 && node.actor !== source.actor;
    return { ...source, ...node, changes: source?.changes || [], label: node.title, automated };
  }) || legacy;
  const asIsNodes = graphNodes('as-is', currentNodes);
  const toBeNodes = graphNodes('to-be', proposedNodes);
  const changed = currentNodes.filter((node) => node.changes.length).length;
  const chosenNodes = selectedVariant === 'as-is' ? asIsNodes : toBeNodes;
  const chosen = chosenNodes.find((node) => node.id === selected);
  const connections = draft?.flows?.[selectedVariant]?.edges.filter((edge) => edge.source === selected) || [];
  const select = (id, variant) => { setSelected(id); setSelectedVariant(variant); };
  async function generate() {
    setBusy(true); onBusyChange(true); setError('');
    try { refresh(await api(route + (confirmRebuild ? '?replace_edited=true' : ''), { method: 'POST' })); setConfirmRebuild(false); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); onBusyChange(false); }
  }
  async function saveFlow(graph) {
    setBusy(true); onBusyChange(true); setError('');
    try {
      refresh(await api(`${route}/${view}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: draft.revision || null, graph }) }));
      setEditing(false);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); onBusyChange(false); }
  }
  return <section className="surface process-section" aria-labelledby="process-heading" aria-busy={busy}>
    <div className="process-header"><div><h2 id="process-heading"><GitCompareArrows size={20} /> Схемы AS-IS и TO-BE</h2>
      <p className="muted small">Действия слева направо, участники — по дорожкам.</p></div>
      <button className="button secondary" onClick={() => draft?.edited_variants?.length && !confirmRebuild ? setConfirmRebuild(true) : generate()} disabled={busy || disabled || editing}>
        {busy && <LoaderCircle size={17} className="spin" />}{busy ? 'Построение схем…' : draft ? 'Перестроить схемы' : 'Построить схемы'}
      </button></div>
    {confirmRebuild && <div className="note process-editor-actions"><p>Перестроение заменит сохранённые ручные правки схем.</p>
      <button className="button primary" disabled={busy || disabled} onClick={generate}>Заменить схемы</button><button className="button secondary" disabled={busy} onClick={() => setConfirmRebuild(false)}>Отмена</button></div>}
    {!draft && <p className="note">{model ? 'ИИ выделит операции из регламента и свяжет их со сценариями автоматизации.' : 'Сейчас доступен черновик по правилам. Для ИИ выберите модель на вкладке «ИИ и расходы».'}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {draft && <>
      <div className="process-summary" role="status"><span className="pill">{draft.mode === 'model' ? 'Построено ИИ' : 'Черновик по правилам'}</span>
        <span>Действий: {draft.nodes.length}</span><span>Изменятся: {changed}</span><span>Без изменений: {draft.nodes.length - changed}</span></div>
      {draft.note && <p className="note">{draft.note}</p>}
      {draft.nodes.length || draft.flows ? <>
        <div className="process-toolbar">
          <div className="process-view-switch" role="group" aria-label="Вариант схемы">
            {[['as-is', 'AS-IS'], ['to-be', 'TO-BE'], ['compare', 'Рядом']].map(([value, label]) => <button key={value} aria-pressed={view === value} disabled={editing} onClick={() => { setView(value); setSelected(null); }}>{label}</button>)}
          </div>
          <div className="process-editor-actions">
            <button type="button" className="button secondary" aria-expanded={expanded} aria-controls={frameId} onClick={() => setExpanded(!expanded)}>
              {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
              {expanded ? 'Свернуть схему' : 'Развернуть схему'}
            </button>
            {view !== 'compare' && <>
              <button className="button secondary" disabled={busy || disabled || editing} onClick={() => setEditing(true)}><Pencil size={15} aria-hidden="true" />Редактировать</button>
              <a className="button secondary" href={`/api${route}/${view}/bpmn`}><Download size={15} aria-hidden="true" />Скачать BPMN</a>
            </>}
          </div>
        </div>
        {editing && <ProcessEditor key={view} graph={activeFlow || sequentialGraph(view === 'as-is' ? currentNodes : proposedNodes)} variant={view} onSave={saveFlow} onClose={() => setEditing(false)} busy={busy || disabled} />}
        <div id={frameId} className={`process-diagram-frame ${view === 'compare' ? 'compare-diagrams' : ''} ${expanded ? 'expanded-diagrams' : ''}`}>
          {view !== 'to-be' && <DiagramCanvas nodes={asIsNodes} edges={draft.flows?.['as-is']?.edges} kind="as-is" selected={selectedVariant === 'as-is' ? selected : null} onSelect={(id) => select(id, 'as-is')} />}
          {view !== 'as-is' && <DiagramCanvas nodes={toBeNodes} edges={draft.flows?.['to-be']?.edges} kind="to-be" selected={selectedVariant === 'to-be' ? selected : null} onSelect={(id) => select(id, 'to-be')} />}
        </div>
        <div className="process-legend"><span><i className="legend-current" /> Текущее действие</span><span><i className="legend-change" /> Есть предложение</span><span><i className="legend-automation" /> Предлагается автоматизация</span>
          {view !== 'as-is' && toBeNodes.some(isLlmReview) && <span><i className="legend-llm-review" /> Проверка LLM (проект)</span>}</div>
        <p className="muted small process-hint">Вся схема помещается в окне. При плотной раскладке блоки пронумерованы. Названия доступны при выборе блока и в списке действий.</p>
        <details className="process-action-index"><summary>Список действий на схеме</summary>
          {(view === 'compare' ? ['as-is', 'to-be'] : [view]).map((variant) => <section key={variant} aria-label={`Действия ${variant.toUpperCase()}`}>
            {view === 'compare' && <strong>{variant.toUpperCase()}</strong>}
            <ol>{(variant === 'as-is' ? asIsNodes : toBeNodes).map((node) => <li key={node.id}>
              <button type="button" className="text-button" onClick={() => select(node.id, variant)}>{node.label}</button>
            </li>)}</ol>
          </section>)}
        </details>
        {chosen && <aside className="process-step-detail" aria-label="Подробности действия">
          <div className="process-detail-heading"><h3>{chosen.title}</h3><button className="icon-btn" aria-label="Закрыть подробности действия" onClick={() => setSelected(null)}><X size={18} /></button></div>
          <p className="muted small">{flowKinds[chosen.kind] || 'Операция'} · {chosen.actor}</p>
          {chosen.source_kind === 'image' && <p className="muted small">Распознано по изображению: <a href={`/api/documents/${documentId}/visuals/${chosen.visual_id}`} target="_blank" rel="noreferrer">{chosen.visual_label}</a>. Требуется визуальная проверка.</p>}
          {chosen.excerpt && <blockquote>{chosen.excerpt}</blockquote>}
          {connections.length > 0 && <>{chosen.kind === 'decision' && connections.length > 1 && <h4>Исходы условия</h4>}
            <ul>{connections.map((edge) => <li key={edge.target}>{edge.label && `${edge.label} → `}
              <button type="button" className="text-button" onClick={() => select(edge.target, selectedVariant)}>{chosenNodes.find((node) => node.id === edge.target)?.title}</button>
            </li>)}</ul></>}
          {chosen.changes.length > 0 ? <><h4>Предлагаемые изменения</h4>{chosen.changes.map((item) => <div className="process-detail-proposal" key={item.id}><p>{item.proposal}</p><button className="text-button" onClick={() => onFinding(item.id)}>Открыть сценарий</button></div>)}
            <p className="muted small">Дорожка автоматизации показывает предложение. Участие человека и обработку исключений нужно согласовать.</p></> : isLlmReview(chosen) ? <p className="muted small">Предлагаемая проверка после операции сотрудника.</p> : null}
        </aside>}
        {findings.length > 0 && !draft.flows?.['to-be'] && <details className="process-options"><summary>Выбрать сценарии для сравнения</summary>
          <p className="muted small">Выбор действует в текущем просмотре. Сохранённые расчёты и поручения не меняются.</p>
          {findings.map((item) => <label key={item.id}><input type="checkbox" checked={!excluded.includes(item.id)}
            onChange={(event) => setExcluded((previous) => event.target.checked ? previous.filter((id) => id !== item.id) : [...previous, item.id])} />{item.title}</label>)}
        </details>}
      </> : <p className="note">Операции не найдены. Проверьте описание действий или выберите модель и перестройте схемы.</p>}
      <details className="process-limitations"><summary>О схеме и полноте данных</summary><p className="muted small">{draft.assumption}</p>
        {draft.truncated && <p className="note">Схема может быть неполной. Модель обработала {draft.examined.toLocaleString('ru-RU')} из {draft.total.toLocaleString('ru-RU')} символов. Сверьте операции и связи с исходным документом.</p>}
        {draft.unmapped_finding_ids.length > 0 && <p className="note">Не удалось связать со схемой {draft.unmapped_finding_ids.length} сценария(-ев). Их изменения в TO-BE не показаны.</p>}
      </details>
    </>}
  </section>;
}

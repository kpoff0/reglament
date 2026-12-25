import React, { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Download, GitCompareArrows, LoaderCircle, Maximize2, Minimize2, Pencil, X } from 'lucide-react';
import { LLM_REVIEW_ACTOR } from './process-layout.js';
import { ProcessEditor, flowKinds } from './process-editor.jsx';
const ProcessCanvas = lazy(() => import('./process-canvas.jsx'));

function isLlmReview(node) {
  return node.kind === 'task' && node.actor === LLM_REVIEW_ACTOR;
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
  const [expansion, setExpansion] = useState(null);
  const [flowchart, setFlowchart] = useState(false);
  const [detailed, setDetailed] = useState(() => {
    try { return localStorage.getItem('reglatrix-diagram-density') === 'detailed'; }
    catch { return false; }
  });
  const frameId = useId();
  const selectionSource = useRef(null);
  const closeTimer = useRef(null);
  const previewOwner = useRef(null);
  const [selected, setSelected] = useState(null);
  const [focusBranch, setFocusBranch] = useState(false);
  const [closingDetails, setClosingDetails] = useState(false);
  const [saveNotice, setSaveNotice] = useState(false);
  const [selectedVariant, setSelectedVariant] = useState('as-is');
  const [editGraph, setEditGraph] = useState(null);
  const editing = editGraph != null;
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  useEffect(() => { setExcluded([]); setError(''); setSelected(null); setFocusBranch(false); }, [documentId, draft]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const findings = report.findings;
  const enabled = (node) => findings.filter((item) => node.finding_ids.includes(item.id) && !excluded.includes(item.id));
  const currentNodes = (draft?.nodes || []).map((node) => ({ ...node, changes: enabled(node), label: node.title, actor: node.actor || 'Участник не указан' }));
  const proposedNodes = currentNodes.map((node) => node.changes.length ? {
    ...node, actor: 'Автоматизация (проект)', label: node.changes.map((item) => item.proposal).join(' '), automated: true,
  } : node);
  const route = `/documents/${documentId}/process-diagrams`;
  const variantGraph = (variant) => editing && view === variant ? editGraph : draft?.flows?.[variant];
  const graphNodes = (variant, legacy) => variantGraph(variant)?.nodes.map((node) => {
    const source = currentNodes.find((item) => item.id === node.base_id);
    const automated = variant === 'to-be' && source?.changes.length > 0 && node.actor !== source.actor;
    return { ...source, ...node, changes: source?.changes || [], label: node.title, automated };
  }) || legacy;
  const asIsNodes = graphNodes('as-is', currentNodes);
  const toBeNodes = graphNodes('to-be', proposedNodes);
  const displayedNodes = view === 'as-is' ? asIsNodes : toBeNodes;
  const expanded = expansion ?? (view !== 'compare' && new Set(displayedNodes.map((node) => node.actor)).size >= 5);
  const changed = currentNodes.filter((node) => node.changes.length).length;
  const chosenNodes = selectedVariant === 'as-is' ? asIsNodes : toBeNodes;
  const chosen = chosenNodes.find((node) => node.id === selected);
  const chosenEdges = variantGraph(selectedVariant)?.edges || [];
  const connections = chosenEdges.filter((edge) => edge.source === selected);
  const inputs = chosenEdges.filter((edge) => edge.target === selected);
  const select = useCallback((id, variant, trigger) => {
    previewOwner.current?.current?.close();
    clearTimeout(closeTimer.current);
    setClosingDetails(false);
    if (trigger) selectionSource.current = trigger;
    setSelected(id);
    setSelectedVariant(variant);
    if (!id) setFocusBranch(false);
  }, []);
  const claimPreview = useCallback((ref) => {
    if (previewOwner.current !== ref) previewOwner.current?.current?.close();
    previewOwner.current = ref;
  }, []);
  const pickAsIs = useCallback((id, trigger) => select(id, 'as-is', trigger), [select]);
  const pickToBe = useCallback((id, trigger) => select(id, 'to-be', trigger), [select]);
  const addConnection = useCallback(({ source, target }) => {
    setEditGraph((graph) => {
      if (!graph || source === target || graph.edges.length >= 300 || graph.edges.some((edge) => edge.source === source && edge.target === target)) return graph;
      return { ...graph, edges: [...graph.edges, { source, target, label: '' }] };
    });
  }, []);
  function closeDetails() {
    setFocusBranch(false);
    const finish = () => {
      setSelected(null);
      setClosingDetails(false);
      selectionSource.current?.focus();
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else {
      setClosingDetails(true);
      clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(finish, 180);
    }
  }
  function changeDensity(next) {
    setDetailed(next);
    try { localStorage.setItem('reglatrix-diagram-density', next ? 'detailed' : 'compact'); } catch { /* Storage is optional. */ }
  }
  function beginEdit() {
    const graph = variantGraph(view) || sequentialGraph(view === 'as-is' ? currentNodes : proposedNodes);
    setEditGraph(graph);
    setSaveNotice(false);
    select(chosen?.id || graph.nodes[0]?.id, view);
  }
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
      setEditGraph(null);
      setSaveNotice(true);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); onBusyChange(false); }
  }
  return <section className="surface process-section" aria-labelledby="process-heading" aria-busy={busy}
    onKeyDown={(event) => { if (event.key === 'Escape' && selected && !editing) closeDetails(); }}>
    <div className="process-header"><div><h2 id="process-heading"><GitCompareArrows size={20} /> Схемы AS-IS и TO-BE</h2>
      <p className="muted small">{flowchart ? 'Процесс идёт сверху вниз. Ромбы обозначают условия.' : 'Действия слева направо, участники — по дорожкам.'}</p></div>
      <button className="button secondary" onClick={() => draft?.edited_variants?.length && !confirmRebuild ? setConfirmRebuild(true) : generate()} disabled={busy || disabled || editing}>
        {busy && <LoaderCircle size={17} className="spin" />}{busy ? 'Построение схем…' : draft ? 'Перестроить схемы' : 'Построить схемы'}
      </button></div>
    {confirmRebuild && <div className="note process-editor-actions"><p>Перестроение заменит сохранённые ручные правки схем.</p>
      <button className="button primary" disabled={busy || disabled} onClick={generate}>Заменить схемы</button><button className="button secondary" disabled={busy} onClick={() => setConfirmRebuild(false)}>Отмена</button></div>}
    {!draft && <p className="note">{model ? 'ИИ выделит операции из регламента и свяжет их со сценариями автоматизации.' : 'Сейчас доступен черновик по правилам. Для ИИ выберите модель на вкладке «ИИ и расходы».'}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {saveNotice && <p className="small saved" role="status">Схема сохранена.</p>}
    {draft && <>
      <div className="process-summary" role="status"><span className="pill">{draft.mode === 'model' ? 'Построено ИИ' : 'Черновик по правилам'}</span>
        <span>Действий: {draft.nodes.length}</span><span>Изменятся: {changed}</span><span>Без изменений: {draft.nodes.length - changed}</span></div>
      {draft.note && <p className="note">{draft.note}</p>}
      {draft.nodes.length || draft.flows ? <>
        <div className="process-toolbar">
          <div className="process-editor-actions">
            <div className="process-view-switch" role="group" aria-label="Вариант схемы">
              {[['as-is', 'AS-IS'], ['to-be', 'TO-BE'], ['compare', 'Рядом']].map(([value, label]) => <button key={value} aria-pressed={view === value} disabled={editing} onClick={() => { setView(value); select(null, value); }}>{label}</button>)}
            </div>
            <div className="process-view-switch" role="group" aria-label="Раскладка схемы">
              <button type="button" aria-pressed={!flowchart} onClick={() => setFlowchart(false)}>Дорожки</button>
              <button type="button" aria-pressed={flowchart} onClick={() => { setFlowchart(true); setExpansion(true); }}>Блок-схема</button>
            </div>
            <div className="process-view-switch" role="group" aria-label="Детализация схемы">
              <button type="button" aria-pressed={!detailed} onClick={() => changeDensity(false)}>Компактная</button>
              <button type="button" aria-pressed={detailed} onClick={() => changeDensity(true)}>Подробная</button>
            </div>
          </div>
          <div className="process-editor-actions">
            <button type="button" className="button secondary" aria-expanded={expanded} aria-controls={frameId} onClick={() => setExpansion(!expanded)}>
              {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
              {expanded ? 'Свернуть схему' : 'Развернуть схему'}
            </button>
            {view !== 'compare' && <>
              <button className="button secondary" disabled={busy || disabled || editing} onClick={beginEdit}><Pencil size={15} aria-hidden="true" />Редактировать</button>
              <a className="button secondary" href={`/api${route}/${view}/bpmn`}><Download size={15} aria-hidden="true" />Скачать BPMN</a>
            </>}
          </div>
        </div>
        {editing && <ProcessEditor key={view} graph={editGraph} chosen={selected} onChoose={(id) => select(id, view)}
          onChange={setEditGraph} variant={view} onSave={saveFlow} onClose={() => setEditGraph(null)} busy={busy || disabled} />}
        <div className="process-inspection-layout">
        <div id={frameId} className={`process-diagram-frame ${view === 'compare' ? 'compare-diagrams' : ''} ${expanded ? 'expanded-diagrams' : ''} ${flowchart ? 'flowchart-view' : 'lanes-view'}`}>
          <Suspense fallback={<p className="process-layout-status" role="status">Загружаем схему…</p>}>
          {view !== 'to-be' && <ProcessCanvas nodes={asIsNodes} edges={variantGraph('as-is')?.edges} kind="as-is" flowchart={flowchart}
            detailed={detailed} editing={editing && !busy} allowPreview={!editing && !confirmRebuild} claimPreview={claimPreview} focusBranch={focusBranch && selectedVariant === 'as-is'}
            onConnect={addConnection} selected={selectedVariant === 'as-is' ? selected : null} onSelect={pickAsIs} />}
          {view !== 'as-is' && <ProcessCanvas nodes={toBeNodes} edges={variantGraph('to-be')?.edges} kind="to-be" flowchart={flowchart}
            detailed={detailed} editing={editing && !busy} allowPreview={!editing && !confirmRebuild} claimPreview={claimPreview} focusBranch={focusBranch && selectedVariant === 'to-be'}
            onConnect={addConnection} selected={selectedVariant === 'to-be' ? selected : null} onSelect={pickToBe} />}
          </Suspense>
        </div>
        {chosen && <aside className={`process-step-detail ${closingDetails ? 'process-inspector-closing' : ''}`} aria-label="Подробности действия">
          <div className="process-detail-heading"><h3>{chosen.label}</h3><button className="icon-btn" aria-label="Закрыть подробности действия" onClick={closeDetails}><X size={18} /></button></div>
          <p className="muted small">{flowKinds[chosen.kind] || 'Операция'} · {chosen.actor}</p>
          <button type="button" className="button secondary process-focus" aria-pressed={focusBranch} onClick={() => setFocusBranch(!focusBranch)}>
            {focusBranch ? 'Показать весь процесс' : 'Выделить ветку'}
          </button>
          {chosen.source_kind === 'image' && <p className="muted small">Распознано по изображению: <a href={`/api/documents/${documentId}/visuals/${chosen.visual_id}`} target="_blank" rel="noreferrer">{chosen.visual_label}</a>. Требуется визуальная проверка.</p>}
          {chosen.excerpt && <blockquote>{chosen.excerpt}</blockquote>}
          {connections.length > 0 && <><h4>{chosen.kind === 'decision' && connections.length > 1 ? 'Исходы условия' : 'Следующие действия'}</h4>
            <ul>{connections.map((edge) => <li key={edge.target}>{edge.label && `${edge.label} → `}
              <button type="button" className="text-button" onClick={() => select(edge.target, selectedVariant)}>{chosenNodes.find((node) => node.id === edge.target)?.title}</button>
            </li>)}</ul></>}
          {inputs.length > 0 && <><h4>Предыдущие действия</h4><ul>{inputs.map((edge) => <li key={edge.source}>
            <button type="button" className="text-button" onClick={() => select(edge.source, selectedVariant)}>{chosenNodes.find((node) => node.id === edge.source)?.label}</button>
          </li>)}</ul></>}
          {chosen.changes.length > 0 ? <><h4>Предлагаемые изменения</h4>{chosen.changes.map((item) => <div className="process-detail-proposal" key={item.id}><p>{item.proposal}</p><button className="text-button" onClick={() => onFinding(item.id)}>Открыть сценарий</button></div>)}
            <p className="muted small">Дорожка автоматизации показывает предложение. Участие человека и обработку исключений нужно согласовать.</p></> : isLlmReview(chosen) ? <p className="muted small">Предлагаемая проверка после операции сотрудника.</p> : null}
        </aside>}
        </div>
        <div className="process-legend"><span><i className="legend-current" /> Текущее действие</span><span><i className="legend-change" /> Есть предложение</span><span><i className="legend-automation" /> Предлагается автоматизация</span>
          {view !== 'as-is' && toBeNodes.some(isLlmReview) && <span><i className="legend-llm-review" /> Проверка LLM (проект)</span>}</div>
        <p className="muted small process-hint">Перетаскивайте фон, чтобы перемещаться по схеме. Кнопка «Вписать всю схему» показывает её целиком.</p>
        <details className="process-action-index"><summary>Список действий на схеме</summary>
          {(view === 'compare' ? ['as-is', 'to-be'] : [view]).map((variant) => <section key={variant} aria-label={`Действия ${variant.toUpperCase()}`}>
            {view === 'compare' && <strong>{variant.toUpperCase()}</strong>}
            <ol>{(variant === 'as-is' ? asIsNodes : toBeNodes).map((node) => <li key={node.id}>
              <button type="button" className="text-button" onClick={(event) => select(node.id, variant, event.currentTarget)}>{node.label}</button>
            </li>)}</ol>
          </section>)}
        </details>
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

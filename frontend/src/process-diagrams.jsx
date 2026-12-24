import React, { useEffect, useId, useRef, useState } from 'react';
import { GitCompareArrows, LoaderCircle, Settings2, X } from 'lucide-react';
import { processLayout } from './process-layout.js';

function actionLabel(node) {
  const label = node.label.toLocaleLowerCase('ru').startsWith(node.actor.toLocaleLowerCase('ru') + ' ')
    ? node.label.slice(node.actor.length).trim() : node.label;
  return label ? label[0].toLocaleUpperCase('ru') + label.slice(1) : node.label;
}

function DiagramCanvas({ nodes, kind, selected, onSelect }) {
  const viewport = useRef(null);
  const [size, setSize] = useState({ width: 1000, height: 370 });
  const arrowId = useId().replace(/:/g, '');
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  const layout = processLayout(nodes, size.width, size.height);
  return <div className="process-diagram-pane">
    <div className="process-pane-heading"><strong>{kind === 'as-is' ? 'AS-IS · Текущий процесс' : 'TO-BE · Предлагаемый процесс'}</strong><span>Участников: {layout.actors.length} · действий: {nodes.length}</span></div>
    <div ref={viewport} className="process-viewport" role="region" aria-label={`${kind === 'as-is' ? 'AS-IS' : 'TO-BE'}: вся схема в окне без прокрутки`}>
      <div className="process-scaled-surface" style={{ width: layout.width, height: layout.height }}>
        <div className="process-canvas" style={{ width: layout.width, height: layout.height }}>
          {layout.lanes.map((lane) => <div className={'process-lane ' + (lane.actor === 'Автоматизация (проект)' ? 'proposed-lane' : '')} key={lane.actor}
            style={{ top: lane.top, height: lane.height, width: layout.width }}>
            <div className="process-lane-label" style={{ width: layout.labelWidth }}>{lane.actor}</div>
          </div>)}
          <svg className="process-edges" width={layout.width} height={layout.height} aria-hidden="true">
            <defs><marker id={arrowId} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" fill="#687b91" /></marker></defs>
            {layout.links.map((path, index) => <path key={index} d={path} fill="none" stroke="#687b91" strokeWidth="1.7" strokeLinejoin="round" markerEnd={`url(#${arrowId})`} />)}
            {layout.start && <circle cx={layout.start.x} cy={layout.start.y} r="8" fill="white" stroke="#57718c" strokeWidth="2" />}
            {layout.end && <circle cx={layout.end.x} cy={layout.end.y} r="8" fill="white" stroke="#57718c" strokeWidth="3.5" />}
          </svg>
          {layout.positions.map((node, index) => <button key={node.id}
            className={`process-task ${node.changes.length ? (kind === 'to-be' ? 'automated-task' : 'changing-task') : ''} ${selected === node.id ? 'selected-task' : ''}`}
            style={{ left: node.x, top: node.y, width: node.width, height: node.height, fontSize: layout.fontSize, padding: layout.fontSize < 11 ? '5px 6px' : '8px 10px' }}
            title={node.label} aria-label={`${index + 1}. ${node.label}. ${node.actor}. Открыть подробности`} aria-pressed={selected === node.id} onClick={() => onSelect(node.id)}>
            <span className="process-task-meta" style={{ fontSize: Math.min(10, layout.fontSize) }}><span>{String(index + 1).padStart(2, '0')}</span>{layout.compact && <span className="process-task-actor">{node.actor}</span>}{kind === 'to-be' && node.changes.length > 0 ? <Settings2 size={Math.min(13, layout.fontSize)} /> : node.changes.length > 0 ? <span className="process-change-dot" /> : null}</span>
            <span className="process-task-label" style={{ WebkitLineClamp: Math.max(1, Math.min(4, Math.floor((node.height - (layout.fontSize < 11 ? 30 : 36)) / (layout.fontSize * 1.25)))) }}>{actionLabel(node)}</span>
          </button>)}
        </div>
      </div>
    </div>
  </div>;
}

export function ProcessDiagrams({ documentId, report, model, api, refresh, disabled, onFinding, onBusyChange }) {
  const draft = report.process_diagrams;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState([]);
  const [view, setView] = useState('as-is');
  const [selected, setSelected] = useState(null);
  useEffect(() => { setExcluded([]); setError(''); setSelected(null); }, [documentId, draft]);
  const findings = report.findings;
  const enabled = (node) => findings.filter((item) => node.finding_ids.includes(item.id) && !excluded.includes(item.id));
  const currentNodes = (draft?.nodes || []).map((node) => ({ ...node, changes: enabled(node), label: node.title, actor: node.actor || 'Участник не указан' }));
  const proposedNodes = currentNodes.map((node) => node.changes.length ? {
    ...node, actor: 'Автоматизация (проект)', label: node.changes.map((item) => item.proposal).join(' '),
  } : node);
  const changed = currentNodes.filter((node) => node.changes.length).length;
  const chosen = currentNodes.find((node) => node.id === selected);
  async function generate() {
    setBusy(true); onBusyChange(true); setError('');
    try { refresh(await api(`/documents/${documentId}/process-diagrams`, { method: 'POST' })); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); onBusyChange(false); }
  }
  return <section className="surface process-section" aria-labelledby="process-heading" aria-busy={busy}>
    <div className="process-header"><div><h2 id="process-heading"><GitCompareArrows size={20} /> Схемы AS-IS и TO-BE</h2>
      <p className="muted small">Действия слева направо, участники — по дорожкам.</p></div>
      <button className="button secondary" onClick={generate} disabled={busy || disabled}>
        {busy && <LoaderCircle size={17} className="spin" />}{busy ? 'Построение схем…' : draft ? 'Перестроить схемы' : 'Построить схемы'}
      </button></div>
    {!draft && <p className="note">{model ? 'ИИ выделит операции из регламента и свяжет их со сценариями автоматизации.' : 'Сейчас доступен черновик по правилам. Для ИИ выберите модель на вкладке «ИИ и расходы».'}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {draft && <>
      <div className="process-summary" role="status"><span className="pill">{draft.mode === 'model' ? 'Построено ИИ' : 'Черновик по правилам'}</span>
        <span>Действий: {draft.nodes.length}</span><span>Изменятся: {changed}</span><span>Без изменений: {draft.nodes.length - changed}</span></div>
      {draft.note && <p className="note">{draft.note}</p>}
      {draft.nodes.length ? <>
        <div className="process-toolbar">
          <div className="process-view-switch" role="group" aria-label="Вариант схемы">
            {[['as-is', 'AS-IS'], ['to-be', 'TO-BE'], ['compare', 'Рядом']].map(([value, label]) => <button key={value} aria-pressed={view === value} onClick={() => { setView(value); setSelected(null); }}>{label}</button>)}
          </div>
          <span className="muted small">Автоматически по размеру окна</span>
        </div>
        <div className={'process-diagram-frame ' + (view === 'compare' ? 'compare-diagrams' : '')}>
          {view !== 'to-be' && <DiagramCanvas nodes={currentNodes} kind="as-is" selected={selected} onSelect={setSelected} />}
          {view !== 'as-is' && <DiagramCanvas nodes={proposedNodes} kind="to-be" selected={selected} onSelect={setSelected} />}
        </div>
        <div className="process-legend"><span><i className="legend-current" /> Текущее действие</span><span><i className="legend-change" /> Есть предложение</span><span><i className="legend-automation" /> Предлагается автоматизация</span></div>
        <p className="muted small process-hint">Вся схема помещается в окне. Блоки и текст подстраиваются автоматически; длинный процесс переносится на следующие строки по стрелкам. Нажмите на действие, чтобы прочитать его целиком.</p>
        {chosen && <aside className="process-step-detail" aria-label="Подробности действия">
          <div className="process-detail-heading"><h3>{chosen.title}</h3><button className="icon-btn" aria-label="Закрыть подробности действия" onClick={() => setSelected(null)}><X size={18} /></button></div>
          <p className="muted small">Участник: {chosen.actor}</p>
          {chosen.source_kind === 'image' && <p className="muted small">Распознано по изображению: <a href={`/api/documents/${documentId}/visuals/${chosen.visual_id}`} target="_blank" rel="noreferrer">{chosen.visual_label}</a>. Требуется визуальная проверка.</p>}
          <blockquote>{chosen.excerpt}</blockquote>
          {chosen.changes.length > 0 ? <><h4>Предлагаемые изменения</h4>{chosen.changes.map((item) => <div className="process-detail-proposal" key={item.id}><p>{item.proposal}</p><button className="text-button" onClick={() => onFinding(item.id)}>Открыть сценарий</button></div>)}
            <p className="muted small">Дорожка автоматизации показывает предложение. Участие человека и обработку исключений нужно согласовать.</p></> : <p className="muted small">Для этого действия изменения не выбраны.</p>}
        </aside>}
        {findings.length > 0 && <details className="process-options"><summary>Выбрать сценарии для сравнения</summary>
          <p className="muted small">Выбор действует в текущем просмотре. Сохранённые расчёты и поручения не меняются.</p>
          {findings.map((item) => <label key={item.id}><input type="checkbox" checked={!excluded.includes(item.id)}
            onChange={(event) => setExcluded((previous) => event.target.checked ? previous.filter((id) => id !== item.id) : [...previous, item.id])} />{item.title}</label>)}
        </details>}
      </> : <p className="note">Операции не найдены. Проверьте описание действий или выберите модель и перестройте схемы.</p>}
      <details className="process-limitations"><summary>О схеме и полноте данных</summary><p className="muted small">{draft.assumption}</p>
        {draft.truncated && <p className="note">Схема может быть неполной: до 24 операций, цитаты до 500 символов{draft.examined < draft.total ? `, из первых ${draft.examined.toLocaleString('ru-RU')} символов документа` : ''}. Проверьте полноту по исходному документу.</p>}
        {draft.unmapped_finding_ids.length > 0 && <p className="note">Не удалось связать со схемой {draft.unmapped_finding_ids.length} сценария(-ев). Их изменения в TO-BE не показаны.</p>}
      </details>
    </>}
  </section>;
}

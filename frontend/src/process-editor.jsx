import React, { useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';

export const flowKinds = { task: 'Операция', decision: 'Условие', parallel: 'Параллельные ветки', start: 'Начало', end: 'Завершение' };

export function ProcessEditor({ graph, chosen, onChoose, onChange, variant, onSave, onClose, busy }) {
  const { nodes, edges } = graph;
  const setNodes = (value) => onChange((previous) => ({ ...previous, nodes: value }));
  const setEdges = (value) => onChange((previous) => ({ ...previous, edges: value }));
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const node = nodes.find((item) => item.id === chosen);
  const byId = Object.fromEntries(nodes.map((item) => [item.id, item]));

  function editNode(changes) {
    setNodes(nodes.map((item) => item.id === chosen ? { ...item, ...changes } : item));
  }

  function addNode() {
    const id = `edit-${globalThis.crypto.randomUUID()}`;
    setNodes([...nodes, { id, title: 'Новая операция', actor: node?.actor || 'Участник не указан', kind: 'task', base_id: null }]);
    onChoose(id);
  }

  function removeNode() {
    const remaining = nodes.filter((item) => item.id !== chosen);
    setNodes(remaining);
    setEdges(edges.filter((edge) => edge.source !== chosen && edge.target !== chosen));
    onChoose(remaining[0]?.id);
    setSource(''); setTarget('');
  }

  return <form className="surface process-editor" onSubmit={(event) => { event.preventDefault(); onSave({ nodes, edges }); }}>
    <h3>Редактирование {variant.toUpperCase()}</h3>
    <fieldset disabled={busy}>
      <legend>Действия и участники</legend>
      <div className="process-editor-line">
        <label>Блок<select value={chosen || ''} onChange={(event) => onChoose(event.target.value)}>
          <option value="">Выберите блок</option>
          {nodes.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {item.title}</option>)}
        </select></label>
        <button type="button" className="button secondary" onClick={addNode} disabled={nodes.length >= 90}><Plus size={16} aria-hidden="true" />Добавить блок</button>
      </div>
      {node && <><div className="process-editor-line">
        <label>Название<input value={node.title} maxLength={450} required onChange={(event) => editNode({ title: event.target.value })} /></label>
        <label>Ответственный или система<input value={node.actor} maxLength={80} required onChange={(event) => editNode({ actor: event.target.value })} /></label>
        <label>Тип<select value={node.kind} onChange={(event) => editNode({ kind: event.target.value })}>
          {Object.entries(flowKinds).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
      </div><button type="button" className="button secondary" onClick={removeNode}><Trash2 size={15} aria-hidden="true" />Убрать блок и его связи</button></>}
    </fieldset>
    <fieldset disabled={busy}>
      <legend>Связи</legend>
      <div className="process-editor-line">
        <label>Откуда<select value={source} onChange={(event) => setSource(event.target.value)}><option value="">Выберите блок</option>
          {nodes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label>Куда<select value={target} onChange={(event) => setTarget(event.target.value)}><option value="">Выберите блок</option>
          {nodes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <button type="button" className="button secondary" disabled={!source || !target || source === target || edges.length >= 300 || edges.some((edge) => edge.source === source && edge.target === target)}
          onClick={() => { setEdges([...edges, { source, target, label: '' }]); setTarget(''); }}><Plus size={16} aria-hidden="true" />Добавить связь</button>
      </div>
      <ul className="process-editor-edges">{edges.map((edge, index) => <li key={`${edge.source}:${edge.target}`}>
        <span>{byId[edge.source]?.title} → {byId[edge.target]?.title}</span>
        <input aria-label={`Подпись связи ${index + 1}`} placeholder="Подпись или условие" maxLength={180} value={edge.label}
          onChange={(event) => setEdges(edges.map((item, i) => i === index ? { ...item, label: event.target.value } : item))} />
        <button className="icon-btn" type="button" aria-label={`Убрать связь ${index + 1}`} onClick={() => setEdges(edges.filter((_, i) => index !== i))}><Trash2 size={16} /></button>
      </li>)}</ul>
    </fieldset>
    <div className="process-editor-actions"><button className="button primary" disabled={busy}><Save size={16} aria-hidden="true" />Сохранить схему</button>
      <button className="button secondary" type="button" disabled={busy} onClick={onClose}>Отмена</button></div>
  </form>;
}

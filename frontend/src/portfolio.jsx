import React, { useEffect, useState } from 'react';
import { GitCompareArrows } from 'lucide-react';

const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });
const hours = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const kinds = { duplicate: 'Дублирование', contradiction: 'Противоречие', dependency: 'Зависимость' };
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function Portfolio({ api, documents, reload, open }) {
  const [view, setView] = useState('map');
  const [groups, setGroups] = useState(null);
  const [department, setDepartment] = useState('');
  const [doc, setDoc] = useState('');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState([]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([api('/portfolio/map'), api('/portfolio/relationships')]).then(([map, previous]) => {
      if (!active) return;
      setGroups(map.departments); setResult(previous.result); setSelection(previous.result?.documents.map((item) => item.id) || []);
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [api]);

  async function assign(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await api(`/portfolio/documents/${doc}/department`, json('PUT', { name: department }));
      setGroups((await api('/portfolio/map')).departments);
      await reload();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function compare() {
    setBusy(true); setError('');
    try { setResult((await api('/portfolio/relationships', json('POST', { document_ids: selection }))).result); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  const maximum = Math.max(1, ...(groups || []).map((group) => Number(group.monthly)));
  const visible = documents.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="page-title"><div><h1>Карта автоматизации</h1><p>Потенциал подразделений и связи между регламентами.</p></div></div>
    <div className="process-view-switch portfolio-switch" role="group" aria-label="Раздел карты автоматизации">
      <button aria-pressed={view === 'map'} onClick={() => setView('map')}>Подразделения</button>
      <button aria-pressed={view === 'links'} onClick={() => setView('links')}>Связи регламентов</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {view === 'map' ? <>
      <details className="surface evals-panel portfolio-assign"><summary>Указать подразделение регламента</summary>
        <form onSubmit={assign} className="portfolio-assign-form">
          <label>Регламент<select value={doc} onChange={(event) => { setDoc(event.target.value); setDepartment(documents.find((item) => String(item.id) === event.target.value)?.department || ''); }} required>
            <option value="">Выберите регламент</option>{documents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Подразделение<input value={department} maxLength={100} onChange={(event) => setDepartment(event.target.value)} placeholder="Например, Склад" /></label>
          <button className="button primary" disabled={!doc || busy}>Сохранить</button>
        </form>
      </details>
      {!groups ? <p className="loading">Загружаем прогнозы…</p> : groups.length === 0 ? <p className="surface empty">В карте появятся активные сценарии из проверенных регламентов.</p> : <>
        <p className="muted small portfolio-note">Прогноз суммируется по актуальным расчётам сценариев, которые ещё не внедряются. При пересечении работ сумма может учитывать один эффект дважды.</p>
        <div className="portfolio-groups">{groups.map((group) => <section key={group.department} className="surface evals-panel portfolio-group">
          <h2>{group.department}</h2><strong>{group.estimated ? `${money.format(group.monthly)} в месяц` : 'Пока без расчёта'}</strong>
          <div className="portfolio-bar" aria-hidden="true"><div style={{ width: `${Math.min(100, Math.max(0, Number(group.monthly) / maximum * 100))}%` }} /></div>
          <p>Ручных операций: {group.manual} · сценариев: {group.count} · рассчитано: {group.estimated}</p>
          {group.estimated > 0 && <p className="muted small">Время по прогнозу: {hours.format(group.hours)} ч/мес.</p>}
          <details><summary>Сценарии подразделения</summary><ul className="evals-picked">{group.scenarios.map((item) => <li key={`${item.document_id}:${item.signature}`}>
            <div><button className="file-button" onClick={() => open(item.document_id, item.finding_id)}>{item.title}</button><span className="muted small">{item.document_name}</span></div>
            <span className="pill">{item.rank ? `Приоритет ${item.rank}` : item.effect ? money.format(item.effect.net) : 'Ожидает расчёта'}</span>
          </li>)}</ul></details>
        </section>)}</div>
      </>}
    </> : <>
      <section className="surface evals-panel">
        <h2>Сопоставить регламенты</h2><p className="muted small">Выберите от 2 до 8 документов. Модель анализа проверит дубли, противоречия и зависимости. Запрос может расходовать средства OpenRouter.</p>
        <label>Найти регламент<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="portfolio-docs">{visible.map((item) => <label key={item.id}><input type="checkbox" checked={selection.includes(item.id)}
          disabled={busy || (selection.length >= 8 && !selection.includes(item.id))} onChange={(event) => setSelection((previous) => event.target.checked ? [...previous, item.id] : previous.filter((id) => id !== item.id))} /> {item.name}</label>)}</div>
        <p className="muted small">Выбрано: {selection.length}</p>
        <button className="button primary" onClick={compare} disabled={busy || selection.length < 2}><GitCompareArrows size={16} aria-hidden="true" />{busy ? 'Сопоставляем…' : 'Найти связи'}</button>
      </section>
      {result && <section className="surface evals-panel evals-results" aria-live="polite">
        <h2>Результат сопоставления</h2><p className="muted small">{result.model} · документов: {result.documents.length}</p>
        {result.documents.some((item) => item.examined < item.total) && <p className="note">В длинных документах проверены начальные фрагменты. Покрытие указано ниже.</p>}
        <details><summary>Проверенные документы</summary><ul>{result.documents.map((item) => <li key={item.id}>{item.name} · {item.examined} из {item.total} символов</li>)}</ul></details>
        {result.rejected > 0 && <p className="note">Связей без подтверждённых цитат: {result.rejected}.</p>}
        {result.relations.length ? <div className="portfolio-groups">{result.relations.map((item, index) => <article key={index} className="portfolio-relation">
          <span className="pill">{kinds[item.kind]}</span><h3>{item.title}</h3><p>{item.explanation}</p>
          {[item.first, item.second].map((cite) => <blockquote key={cite.document_id}><button className="file-button" onClick={() => open(cite.document_id)}>{cite.name}</button><p>{cite.excerpt}</p></blockquote>)}
        </article>)}</div> : <p>Связи с подтверждёнными цитатами не найдены.</p>}
      </section>}
    </>}
  </>;
}

import React, { useEffect, useState } from 'react';
import { FlaskConical, Play, Square } from 'lucide-react';

const activeStatuses = ['queued', 'running', 'stopping'];
const statusNames = { queued: 'В очереди', running: 'Выполняется', stopping: 'Остановка после текущего запроса',
  paused: 'Приостановлен', complete: 'Завершён', llm: 'Готово', partial: 'Частично', failed: 'Ошибка анализа' };
const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const seconds = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const format = (value, formatter) => value == null ? '—' : formatter.format(value);
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const metrics = {
  f1: { label: 'F1', read: (item) => item.f1, formatter: percent },
  time: { label: 'Время на документ', read: (item) => item.ms_per_doc == null ? null : item.ms_per_doc / 1000, formatter: seconds },
  cost: { label: 'Расход на документ', read: (item) => item.usd_per_doc, formatter: usd },
};

function ModelComparison({ summary, onSelect }) {
  const [metric, setMetric] = useState('f1');
  if (summary.length < 2) return null;
  const { label, read, formatter } = metrics[metric];
  const values = summary.map(read);
  if (summary.every((item) => item.completed === 0)) return null;
  const max = metric === 'f1' ? 1 : Math.max(0, ...values);
  return <figure className="analytics-panel model-comparison" aria-label={`Сравнение моделей · ${label}`}>
    <figcaption className="analytics-heading"><strong>{label}{metric === 'time' ? ', сек.' : ''}</strong>
      <div className="analytics-toggle" role="group" aria-label="Метрика сравнения моделей">
        {Object.entries(metrics).map(([key, item]) => <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{item.label}</button>)}
      </div>
    </figcaption>
    <ul className="analytics-models">
      {summary.map((item, index) => <li key={index}>
        <div><button type="button" className="text-button" onClick={() => onSelect(String(index))}>{item.model}</button>
          <strong>{format(values[index], formatter)}</strong></div>
        <span className="analytics-meter" aria-hidden="true">{values[index] != null && max > 0 && <span style={{ width: `${100 * values[index] / max}%` }} />}</span>
      </li>)}
    </ul>
  </figure>;
}

function CaseReview({ api, Dialog, run, item, onSaved, onClose }) {
  const [detail, setDetail] = useState(null);
  const [match, setMatch] = useState('');
  const [checks, setChecks] = useState([]);
  const [gradeBrief, setGradeBrief] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const path = `/evals/${run.id}/results/${item.model_index}/${item.case_id}`;

  useEffect(() => {
    let active = true;
    api(path).then(({ result, review }) => {
      if (!active) return;
      setDetail(result);
      setMatch(String((review ? review.finding_index : result.matched_index) ?? ''));
      setGradeBrief(review?.brief_checks != null);
      setChecks(review?.brief_checks || []);
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [api, path]);

  async function save(event) {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      await api(path, json('PUT', { finding_index: match === '' ? null : Number(match), brief_checks: gradeBrief ? checks : null }));
      onSaved();
    } catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }

  return <Dialog title={item.name} onClose={onClose} busy={saving}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!detail && !error && <p className="loading">Загружаем результат…</p>}
    {detail && <form className="evals-case" onSubmit={save}>
      <p className="muted small">{run.config.models[item.model_index].model} · {statusNames[detail.status]}</p>
      {detail.expected ? <section><h3>Размеченная проблема</h3><blockquote>{detail.reference}</blockquote><p>{detail.expected_improvement}</p></section>
        : <p>В этом регламенте заранее не размечены возможности автоматизации.</p>}
      <p><strong>Ограничение</strong> {detail.constraint}</p>
      <section><h3>Рекомендации модели</h3>
        {detail.findings.length ? <ol>{detail.findings.map((finding) => <li key={finding.id}><strong>{finding.title}</strong><p>{finding.proposal}</p><small>{finding.excerpt}</small></li>)}</ol> : <p>Нет рекомендаций.</p>}
        {!!detail.rejected_quotes && <p>Выводов без подтверждённой цитаты: {detail.rejected_quotes}.</p>}
      </section>
      {detail.expected && detail.status !== 'failed' && <label>Какая рекомендация решает размеченную проблему?
        <select value={match} onChange={(event) => setMatch(event.target.value)}><option value="">Ни одна</option>
          {detail.findings.map((finding, index) => <option key={finding.id} value={index}>{index + 1}. {finding.title}</option>)}
        </select>
      </label>}
      {detail.brief && <details><summary>Черновик ТЗ</summary><pre>{detail.brief}</pre></details>}
      {detail.brief && <fieldset><legend>Ручная оценка ТЗ</legend>
        <label><input type="checkbox" checked={gradeBrief} onChange={(event) => setGradeBrief(event.target.checked)} /> Оценить по критериям</label>
        {gradeBrief && Object.entries(run.criteria).map(([id, title]) => <label key={id}><input type="checkbox" checked={checks.includes(id)}
          onChange={(event) => setChecks((previous) => event.target.checked ? [...previous, id] : previous.filter((value) => value !== id))} /> {title}</label>)}
      </fieldset>}
      {detail.status !== 'failed' && <button className="button primary" disabled={saving}>Сохранить проверку</button>}
    </form>}
  </Dialog>;
}

export function Evals({ api, Dialog }) {
  const [index, setIndex] = useState(null);
  const [models, setModels] = useState(null);
  const [selected, setSelected] = useState([]);
  const [model, setModel] = useState('');
  const [query, setQuery] = useState('');
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [review, setReview] = useState(null);
  const [modelFilter, setModelFilter] = useState('0');
  const [suite, setSuite] = useState('full');
  const [includeBrief, setIncludeBrief] = useState(true);
  const [budget, setBudget] = useState('');
  const [documentBudget, setDocumentBudget] = useState('');
  const [resumeBudget, setResumeBudget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    api('/evals').then((value) => {
      if (!mounted) return;
      setIndex(value);
      setRunId(value.runs[0]?.id || '');
    }).catch((failure) => { if (mounted) setError(failure.message); });
    return () => { mounted = false; };
  }, [api]);

  useEffect(() => {
    if (!runId) return;
    let mounted = true;
    let timer;
    async function refresh() {
      try {
        const value = await api('/evals/' + runId);
        if (!mounted) return;
        setRun(value);
        if (activeStatuses.includes(value.status)) timer = setTimeout(refresh, 1500);
      } catch (failure) {
        if (mounted) setError(failure.message);
      }
    }
    refresh();
    return () => { mounted = false; clearTimeout(timer); };
  }, [api, runId, refreshKey]);

  async function action(callback) {
    setBusy(true); setError('');
    try { await callback(); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  function loadModels() {
    return action(async () => {
      const data = await api('/llm/settings');
      if (data.config_error) throw new Error(data.config_error);
      const choices = data.accounts.flatMap((account) => account.models.map((item) =>
        ({ account_id: account.id, model: item.id, label: `${account.name} · ${item.name}` })));
      if (data.local_model) choices.unshift({ account_id: 'local', model: data.local_model, label: `Ollama · ${data.local_model}` });
      setModels(choices);
    });
  }

  function selectRun(id) {
    if (id === runId) return;
    setRun(null); setResumeBudget(''); setModelFilter('0'); setRunId(id);
  }

  async function start(event) {
    event.preventDefault();
    await action(async () => {
      const { id } = await api('/evals', json('POST', { models: selected.map((index) => {
        const { account_id, model } = models[index];
        return { account_id, model };
      }), suite, specifications: includeBrief, budget_usd: budget, document_budget_usd: documentBudget }));
      selectRun(id);
      setIndex(await api('/evals'));
    });
  }

  async function changeRun(actionName) {
    const body = actionName === 'resume' ? { budget_usd: resumeBudget || run.config.budget_usd } : {};
    await action(async () => {
      await api(`/evals/${run.id}/${actionName}`, json('POST', body));
      setRefreshKey((value) => value + 1);
    });
  }

  const filtered = (models || []).map((item, index) => ({ ...item, index })).filter((item) =>
    `${item.label} ${item.model}`.toLowerCase().includes(query.trim().toLowerCase()));

  return <>
    <div className="page-title"><div><h1>Качество ИИ</h1><p>Сравните модели на одном наборе размеченных учебных регламентов.</p></div></div>
    <div className="evals-grid">
      <section className="surface evals-panel">
        <h2>Новый прогон</h2>
        <p className="muted small">Набор {index?.dataset || 'загружается'}. Рабочие документы и обратная связь из библиотеки в оценку не входят.</p>
        {models === null ? <button className="button secondary" onClick={loadModels} disabled={busy}>Загрузить модели</button> : <form onSubmit={start}>
          {!models.length && <p className="muted">Настройте подключение на вкладке «ИИ и расходы».</p>}
          <label>Поиск модели<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setModel(''); }} /></label>
          <div className="evals-inline"><label>Модель<select value={model} onChange={(event) => setModel(event.target.value)}>
            <option value="">Выберите модель</option>{filtered.map((item) => <option key={item.index} value={item.index}>{item.label}</option>)}
          </select></label><button type="button" className="button secondary" disabled={!model || selected.length >= 4 || selected.includes(Number(model))}
            onClick={() => { setSelected([...selected, Number(model)]); setModel(''); }}>Добавить</button></div>
          <ul className="evals-picked">{selected.map((id) => <li key={id}>{models[id].label}<button type="button" className="button secondary"
            onClick={() => setSelected(selected.filter((value) => value !== id))}>Убрать</button></li>)}</ul>
          <label>Набор<select value={suite} onChange={(event) => setSuite(event.target.value)}>
            <option value="full">Полный · {index?.suites.full ?? 30} регламентов</option><option value="smoke">Быстрый · {index?.suites.smoke ?? 5} регламентов</option>
          </select></label>
          <label className="evals-check"><input type="checkbox" checked={includeBrief} onChange={(event) => setIncludeBrief(event.target.checked)} /> Сгенерировать ТЗ по эталонным сценариям</label>
          <div className="evals-inline"><label>Порог прогона, $<input type="number" min="0.0001" max="100" step="0.0001" value={budget} onChange={(event) => setBudget(event.target.value)} required /></label>
            <label>Порог на документ, $<input type="number" min="0.0001" max="100" step="0.0001" value={documentBudget} onChange={(event) => setDocumentBudget(event.target.value)} required /></label></div>
          <p className="muted small">Платные запросы списываются в OpenRouter. Приложение проверяет расходы перед следующим запросом. Стоимость уже отправленного запроса может превысить порог.</p>
          <button className="button primary" disabled={!selected.length || busy || activeStatuses.includes(run?.status)}><Play size={16} aria-hidden="true" />Запустить оценку</button>
        </form>}
      </section>
      <section className="surface evals-panel">
        <h2>Прогоны</h2>
        {index?.runs.length ? <label>Сохранённый прогон<select value={runId} onChange={(event) => selectRun(event.target.value)}>
          {index.runs.map((item) => <option key={item.id} value={item.id}>{date.format(new Date(item.created_at))} · {item.suite === 'full' ? 'Полный' : 'Быстрый'}</option>)}
        </select></label> : <p className="muted">Здесь появятся результаты после запуска.</p>}
        {run && <>
          <p role="status"><strong>{statusNames[run.status]}</strong> · {run.finished}{run.total != null && ` из ${run.total}`} проверок</p>
          {run.total != null && <progress aria-label="Прогресс оценки" max={run.total} value={run.finished} />}
          {!!run.message && <p>{run.message}</p>}
          {activeStatuses.includes(run.status) && <button className="button secondary" onClick={() => changeRun('stop')} disabled={busy || run.status === 'stopping'}><Square size={15} aria-hidden="true" />Остановить после текущего запроса</button>}
          {run.status === 'paused' && !run.summary.some((item) => item.unknown_cost > 0) && run.total != null && <div className="evals-inline">
            <label>Порог прогона, $<input type="number" min="0.0001" max="100" step="0.0001" placeholder={run.config.budget_usd} value={resumeBudget} onChange={(event) => setResumeBudget(event.target.value)} /></label>
            <button className="button secondary" onClick={() => changeRun('resume')} disabled={busy}>Продолжить</button>
          </div>}
        </>}
      </section>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {run && <section className="surface evals-panel evals-results">
      <div className="section-title"><span className="tile-icon"><FlaskConical size={18} aria-hidden="true" /></span><div><h2>Сравнение моделей</h2>
        <p>Первичная оценка сопоставляет категорию и цитату с разметкой. Откройте результат, чтобы проверить смысл рекомендации и ТЗ.</p></div></div>
      <ModelComparison summary={run.summary} onSelect={setModelFilter} />
      <div className="table-scroll"><table><thead><tr>{['Модель', 'Готово / попыток', 'F1', 'Точность', 'Полнота', 'Пропущено', 'Ложные', 'Сек. / док.', '$ / док.', 'ТЗ', 'Потрачено'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{run.summary.map((item, index) => <tr key={index}><td><button className="file-button" onClick={() => setModelFilter(String(index))}>{item.model}</button><small>{item.account_id} · проверено человеком {item.reviewed}</small></td>
          <td>{item.completed} / {item.tested}{item.partial > 0 && <small> · {item.partial} частично</small>}</td><td>{format(item.f1, percent)}</td><td>{format(item.precision, percent)}</td><td>{format(item.recall, percent)}</td><td>{item.completed ? item.fn : '—'}</td><td>{item.completed ? item.fp : '—'}</td>
          <td>{format(item.ms_per_doc == null ? null : item.ms_per_doc / 1000, seconds)}</td><td>{format(item.usd_per_doc, usd)}</td>
          <td>{item.brief_attempts ? `${item.passed_briefs}/${item.brief_attempts} прошло проверку` : '—'}{item.graded_briefs > 0 && <small> · {format(item.brief_score, percent)} по ручной оценке ({item.graded_briefs})</small>}</td>
          <td>{format(item.total_usd, usd)}{item.unknown_cost > 0 && <small> + неизвестно</small>}</td></tr>)}</tbody>
      </table></div>
      <p className="muted small">Скорость и средняя стоимость относятся к анализу регламента. Общий расход включает генерацию и проверку ТЗ. Ошибки анализа видны в числе попыток и исключаются из F1.</p>
      {!!run.results.length && <><label>Результаты по документам<select value={modelFilter} onChange={(event) => setModelFilter(event.target.value)}>
        {run.config.models.map((item, index) => <option key={index} value={index}>{item.model} · {item.account_id}</option>)}
      </select></label>
        <ul className="evals-picked">{run.results.filter((item) => item.model_index === Number(modelFilter)).map((item) => <li key={item.case_id}>
          <button className="file-button" onClick={() => setReview(item)}>{item.name}</button><span className="muted small">{item.brief_status === 'pending' ? 'ТЗ ожидает продолжения' : item.brief_status === 'budget_skipped' ? 'ТЗ пропущено по порогу документа' : item.reviewed ? 'Проверено человеком' : statusNames[item.status]}</span>
        </li>)}</ul></>}
    </section>}
    {review && <CaseReview api={api} Dialog={Dialog} run={run} item={review} onClose={() => setReview(null)} onSaved={() => { setReview(null); setRefreshKey((value) => value + 1); }} />}
  </>;
}

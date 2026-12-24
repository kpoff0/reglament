import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, LoaderCircle, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const money = (value) => `${number.format(value)} ₽`;
const levels = { low: 'Низкая', medium: 'Средняя', high: 'Высокая' };
const riskLabels = { low: 'Низкий', medium: 'Средний', high: 'Высокий' };
const statuses = {
  ready: 'Можно планировать', high_risk: 'Проверить риски',
  incomplete: 'Нужны данные', no_savings: 'Нет чистой экономии', outdated: 'Оценка требует обновления',
};
const factorLabels = { savings: 'Экономия', complexity: 'Сложность', risk: 'Риск', payback: 'Окупаемость' };
const missingLabels = { effect: 'расчёт экономии', budget: 'бюджет', complexity: 'сложность', risk: 'риск' };
const sourceLabels = {
  current: 'По актуальному ТЗ и уточнениям',
  missing: 'По сценарию и доступным уточнениям. ТЗ ещё не создано.',
  outdated: 'По сценарию и актуальным уточнениям. Сохранённое ТЗ устарело.',
};
const rateSources = { answers: 'Ставка из уточнений', brief: 'Ставка из ТЗ', assumption: 'Ставка — допущение модели' };

function AssessmentDialog({ Dialog, api, item, onSaved, onClose }) {
  const assessment = item.assessment;
  const [values, setValues] = useState({
    complexity: assessment?.complexity || '', risk: assessment?.risk || '',
    budget: assessment?.budget ?? '', budget_is_estimate: assessment?.budget_is_estimate || false, note: assessment?.note || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [generating, setGenerating] = useState(false);
  const [suggestion, setSuggestion] = useState(assessment?.ai_details || null);
  const [draftId, setDraftId] = useState(null);
  const change = (event) => {
    const { name, value } = event.target;
    setValues((previous) => ({ ...previous, [name]: value }));
  };
  const specialistBudget = item.specialist_budget != null;
  const locked = busy || generating;
  const path = `/documents/${item.document_id}/priorities/${item.signature}`;

  async function generate() {
    setGenerating(true); setError('');
    try {
      const current = await api(`${path}/suggestion`, { method: 'POST' });
      const budget = current.budget;
      setSuggestion(current);
      setDraftId(current.suggestion_id);
      setValues((previous) => ({
        ...previous, complexity: current.complexity || '', risk: current.risk || '',
        budget: budget && !specialistBudget ? String(budget.midpoint) : previous.budget_is_estimate ? '' : previous.budget,
        budget_is_estimate: Boolean(budget && !specialistBudget),
      }));
    } catch (issue) {
      setError(issue.message);
    } finally {
      setGenerating(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (locked) return;
    setBusy(true); setError('');
    try {
      await api(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          complexity: values.complexity || null, risk: values.risk || null,
          budget: values.budget === '' ? null : values.budget, note: values.note,
          budget_is_estimate: values.budget_is_estimate,
          expected_revision: assessment?.revision || null,
          suggestion_id: draftId,
        }),
      });
      onSaved();
    } catch (issue) {
      setError(issue.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Оценка приоритета" busy={locked} onClose={onClose}>
    <h3>{item.title}</h3><p className="muted small">{item.document_name}</p>
    <div className="priority-ai">
      <button type="button" className="button secondary" onClick={generate} disabled={locked}>
        {generating ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
        {generating ? 'Оцениваем сценарий…' : 'Оценить с ИИ'}
      </button>
      <p className="muted small">ИИ заполнит поля по ТЗ или по описанию сценария. Проверьте оценки перед сохранением.</p>
      {!draftId && item.assessment_status === 'outdated' && <p className="note">ТЗ, уточнения или бюджет специалиста изменились. Запросите свежую оценку для включения в рейтинг.</p>}
      {!draftId && item.assessment_status === 'legacy' && <p className="note">У прежней оценки нет сохранённой версии исходных данных. Запросите свежую оценку для включения в рейтинг.</p>}
      {suggestion && <div className="priority-ai-result" role="status">
        <p><strong>{draftId ? 'Черновик оценки ИИ' : 'Сохранённая оценка ИИ'}</strong> · {suggestion.model}</p>
        <p className="muted small">{sourceLabels[suggestion.source]}</p>
        {suggestion.source === 'current' && <p className="muted small">Версия ТЗ: {suggestion.input_version.specification_revision}</p>}
        <p><strong>Сложность:</strong> {suggestion.complexity_reason}</p>
        <p><strong>Риск:</strong> {suggestion.risk_reason}</p>
        {suggestion.budget ? <><p><strong>Диапазон бюджета:</strong> {money(suggestion.budget.low)} — {money(suggestion.budget.high)}.</p>
          <p className="muted small">{suggestion.budget.hours_low}–{suggestion.budget.hours_high} ч × {money(suggestion.budget.hourly_rate)}/ч
            {suggestion.budget.other_cost > 0 && ` + ${money(suggestion.budget.other_cost)} разовых расходов`}. {rateSources[suggestion.budget.rate_source]}.</p>
          {suggestion.budget.rate_quote && <p className="muted small">«{suggestion.budget.rate_quote}»</p>}
          {suggestion.budget.basis && <details open={Boolean(draftId)}><summary>Обоснование бюджета</summary><p>{suggestion.budget.basis}</p></details>}</> :
          !specialistBudget && <p className="muted small">{suggestion.budget_unknown_reason || 'Для оценки бюджета нужны дополнительные данные.'}</p>}
      </div>}
    </div>
    <form className="effects-form priority-form" onSubmit={save}>
      <label>Сложность внедрения<select name="complexity" value={values.complexity} onChange={change} disabled={locked}>
        <option value="">Не оценена</option><option value="low">Низкая · настройка и проверка</option>
        <option value="medium">Средняя · одна интеграция или доработка</option>
        <option value="high">Высокая · несколько систем или изменение процесса</option>
      </select></label>
      <label>Риск внедрения<select name="risk" value={values.risk} onChange={change} disabled={locked}>
        <option value="">Не оценён</option><option value="low">Низкий · легко проверить и откатить</option>
        <option value="medium">Средний · нужен контроль исключений</option>
        <option value="high">Высокий · возможен серьёзный сбой или потеря данных</option>
      </select></label>
      {specialistBudget ? <p className="note">Бюджет по оценке специалиста — <strong>{money(item.specialist_budget)}</strong>.</p> :
        <label>{values.budget_is_estimate ? 'Ориентировочный бюджет внедрения, ₽' : 'Разовый бюджет внедрения, ₽'}<input name="budget" type="number" min="0" max="1000000000" step="0.01"
          value={values.budget} onChange={change} disabled={locked} placeholder="Оставьте пустым, если бюджет неизвестен" /></label>}
      <label>Ваше примечание<textarea name="note" value={values.note} onChange={change} disabled={locked} rows={3}
        maxLength={1500} placeholder="Зависимости, причины риска или источник бюджета" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button primary" disabled={locked}>{busy ? 'Сохраняем…' : 'Сохранить оценку'}</button>
    </form>
  </Dialog>;
}

function ScenarioRow({ item, weights, open, onEdit }) {
  const { assessment, effect } = item;
  return <tr>
    <td>{item.rank ? <><strong className="priority-position">{item.rank}</strong>
      <details className="priority-score"><summary>{number.format(item.score)} / 100</summary>
        <ul>{Object.entries(item.contributions).map(([key, points]) =>
          <li key={key}>{factorLabels[key]}: {number.format(points)} из {weights[key]}</li>)}</ul>
      </details></> : <span className={`pill ${['high_risk', 'outdated'].includes(item.status) ? 'amber' : ''}`}>{statuses[item.status]}</span>}</td>
    <td><strong>{item.title}</strong><button className="text-button priority-document" onClick={() => open(item.document_id, item.finding_id)}>
      {item.document_name} <ArrowUpRight size={14} /></button>
      {item.missing.length > 0 && <small className="muted">Уточнить: {item.missing.map((key) => missingLabels[key]).join(', ')}</small>}
      {(item.proposal || assessment?.note) && <details className="priority-details"><summary>Детали сценария</summary>
        <p>{item.proposal}</p>{assessment?.note && <p>{assessment.note}</p>}</details>}</td>
    <td>{effect ? <><strong>{money(effect.net)}</strong><small className="muted">{number.format(effect.hours)} ч / мес.</small></> :
      <span className="muted">{item.estimate_status === 'outdated' ? 'Обновите расчёт' : 'Нет расчёта'}</span>}</td>
    <td>{levels[assessment?.complexity] || '—'}</td>
    <td><span className={assessment?.risk === 'high' ? 'pill amber' : undefined}>{riskLabels[assessment?.risk] || '—'}</span></td>
    <td>{item.status === 'outdated' ? 'Обновите оценку' : effect?.payback != null ? <strong>{number.format(effect.payback)} мес.</strong> : effect?.net <= 0 ? 'Не окупается' : '—'}
      {item.budget != null && <small className="muted">{money(item.budget)} · {item.specialist_budget != null ? 'оценка специалиста' : assessment?.budget_is_estimate ? 'ориентир' : 'бюджет вручную'}</small>}
      {item.specialist_budget == null && assessment?.ai_details?.budget && <small className="muted">Вилка ИИ: {money(assessment.ai_details.budget.low)} — {money(assessment.ai_details.budget.high)}</small>}</td>
    <td><button className="button secondary" onClick={onEdit} aria-label={`Оценить: ${item.title}`}><SlidersHorizontal size={15} /> Оценить</button></td>
  </tr>;
}

export function Priorities({ Dialog, api, open }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState(null);
  const loadVersion = useRef(0);

  async function load() {
    const version = ++loadVersion.current;
    setBusy(true); setError('');
    try {
      const current = await api('/priorities');
      if (version === loadVersion.current) setData(current);
    } catch (issue) {
      if (version === loadVersion.current) setError(issue.message);
    } finally {
      if (version === loadVersion.current) setBusy(false);
    }
  }

  useEffect(() => {
    load();
    return () => { loadVersion.current += 1; };
  }, []);
  const rows = data?.scenarios || [];
  const visible = rows.filter((item) => (!status || item.status === status) &&
    `${item.title} ${item.document_name}`.toLowerCase().includes(query.trim().toLowerCase()));

  return <>
    <div className="page-title"><div><h1>Приоритеты автоматизаций</h1><p>Сравните кандидатов на внедрение по экономии, сложности, риску и окупаемости.</p></div>
      <button className="button secondary" disabled={busy} onClick={load}><RefreshCw size={17} /> Обновить</button></div>
    {data && <details className="surface priority-method"><summary>Как считается приоритет</summary>
      <p>Порядок определяется баллом из 100. Экономия даёт до {data.weights.savings} баллов: максимум получает сценарий с наибольшей чистой экономией среди готовых к ранжированию. Сложность и риск дают до {data.weights.complexity} и {data.weights.risk} баллов соответственно: низкая оценка даёт максимум, средняя — половину, высокая — ноль.</p>
      <p>Окупаемость даёт до {data.weights.payback} баллов. Они линейно снижаются от максимума при нулевом бюджете до нуля при сроке {data.payback_target} месяцев и больше. При равном балле выше сценарий с более быстрой окупаемостью, затем с большей экономией.</p>
      <p>Ранжируются сценарии с актуальным расчётом, положительной экономией, известным бюджетом и оценками сложности и риска. Высокий риск требует отдельной проверки. Бюджет специалиста имеет приоритет над введённым вручную.</p>
    </details>}
    {error && <p className="form-error" role="alert">{error} {data && 'Показаны данные последней успешной загрузки.'}</p>}
    {busy && <p className="loading" role="status">Обновляем матрицу…</p>}
    {data && <section className="surface priority-matrix">
      <div className="priority-toolbar"><h2>Сценарии · {rows.length}</h2><div className="priority-filters">
        <label className="search"><input type="search" aria-label="Найти сценарий или регламент" placeholder="Найти сценарий или регламент" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label className="filter"><span className="sr-only">Статус сценария</span><select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Все статусы</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      </div></div>
      {rows.length > 0 && !rows.some((item) => item.rank) && <p className="note">Рейтинг появится, когда хотя бы у одного сценария будет положительная экономия, известный бюджет и оценки сложности и риска.</p>}
      {visible.length ? <div className="table-scroll" role="region" aria-label="Матрица приоритизации" tabIndex={0}><table className="priority-table"><thead><tr>
        <th scope="col">Приоритет</th><th scope="col">Сценарий и регламент</th><th scope="col">Экономия / мес.</th>
        <th scope="col">Сложность</th><th scope="col">Риск</th><th scope="col">Окупаемость</th><th scope="col"><span className="sr-only">Действия</span></th>
      </tr></thead><tbody>{visible.map((item) => <ScenarioRow key={`${item.document_id}:${item.signature}`} item={item}
        weights={data.weights} open={open} onEdit={() => setEditing(item)} />)}</tbody></table></div> :
        <div className="empty"><h3>{rows.length ? 'Сценарии не найдены' : 'Нет сценариев для планирования'}</h3>
          <p>{rows.length ? 'Измените запрос или статус.' : 'Сценарии появятся после анализа регламентов. Запущенные автоматизации находятся во вкладке «Фактический эффект».'}</p></div>}
    </section>}
    {editing && <AssessmentDialog Dialog={Dialog} api={api} item={editing} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); load(); }} />}
  </>;
}

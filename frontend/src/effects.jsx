import React, { useEffect, useState } from 'react';
import { Activity, LoaderCircle } from 'lucide-react';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const show = (value) => value == null ? '—' : number.format(Number(value));
const fields = [
  ['frequency', 'Операций за месяц', 0], ['before', 'Время без автоматизации, мин', 0],
  ['after', 'Фактическое время после, мин', 0], ['hourly_cost', 'Фактическая стоимость часа, ₽', 0],
  ['monthly_cost', 'Фактическая поддержка за месяц, ₽', 0],
];

function EffectDialog({ Dialog, api, documentId, selection, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [setup, setSetup] = useState({ started_on: '', status: 'running', actual_implementation_cost: '', note: '' });
  const [month, setMonth] = useState('');
  const [inputs, setInputs] = useState({});
  const [method, setMethod] = useState('');
  const [draftRevision, setDraftRevision] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const route = `/documents/${documentId}/effects/${selection.signature}`;
  function chooseMonth(value, state = data) {
    setMonth(value);
    const row = state?.monitor?.months.find((item) => item.month === value);
    setInputs(row?.inputs || {}); setMethod(row?.measurement_note || '');
    setDraftRevision(row?.revision || null);
  }
  function apply(value, keepDraft = false) {
    setData(value);
    const monitor = value.monitor;
    setSetup({ started_on: monitor?.started_on || '', status: monitor?.status || 'running', actual_implementation_cost: monitor?.actual_implementation_cost == null ? '' : String(monitor.actual_implementation_cost), note: monitor?.note || '' });
    if (keepDraft) return;
    const available = value.monitor && value.earliest_month <= value.latest_month;
    const nextMonth = available ? (month >= value.earliest_month && month <= value.latest_month ? month : value.latest_month) : '';
    chooseMonth(nextMonth, value);
  }
  useEffect(() => {
    let active = true;
    api(route).then((value) => { if (active) apply(value); }).catch((issue) => { if (active) setError(issue.message); });
    return () => { active = false; };
  }, [route]);
  async function save(path, verb, payload, message) {
    setBusy(true); setError(''); setNotice('');
    try {
      const current = await api(route + path, { method: verb, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const keepDraft = measurementDirty && path !== `/months/${month}`;
      apply(current, keepDraft); onSaved(); setNotice(message);
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  const monitor = data?.monitor;
  const forecast = monitor?.forecast || data?.forecast;
  const record = monitor?.months.find((item) => item.month === month);
  const active = monitor?.months.filter((item) => !item.deleted_at) || [];
  const removed = monitor?.months.filter((item) => item.deleted_at) || [];
  const summary = monitor?.summary;
  const setupDirty = monitor && (setup.status !== monitor.status || setup.started_on !== monitor.started_on || setup.note !== monitor.note || setup.actual_implementation_cost !== (monitor.actual_implementation_cost == null ? '' : String(monitor.actual_implementation_cost)));
  const canMeasure = data?.can_edit && !setupDirty && data.earliest_month <= data.latest_month;
  const monthAllowed = Boolean(month && month >= data?.earliest_month && month <= data?.latest_month);
  const measurementDirty = fields.some(([name]) => String(inputs[name] ?? '') !== String(record?.inputs[name] ?? '')) || method !== (record?.measurement_note || '');
  const revision = (item) => ({ monitor_revision: monitor.revision, expected_revision: item.revision });
  return <Dialog title="Контроль фактического эффекта" onClose={onClose} busy={busy}>
    <div className="effects-editor"><h3>{monitor?.scenario_snapshot.title || selection.title}</h3>
      {selection.document_name && <p className="muted small">Регламент: {selection.document_name}</p>}
      {monitor && <details><summary>Сохранённое описание автоматизации</summary><p>{monitor.scenario_snapshot.excerpt}</p><p>{monitor.scenario_snapshot.proposal}</p></details>}
      <p className="muted small">Учёт полными завершёнными календарными месяцами. Вносите фактические замеры; расчёты выполняются без LLM.</p>
      {!data && !error && <p role="status">Загрузка…</p>}
      {data && !data.can_edit && <p className="note">Сценарий исключён. Сохранённая история доступна для просмотра; верните сценарий в работу для новых замеров.</p>}
      {data?.historical && <p className="note">Сценарий отсутствует в текущем анализе. Учёт продолжается по сохранённому описанию и исходному прогнозу этой автоматизации.</p>}
      {data && !forecast && !monitor && <p className="note">Сначала сохраните актуальный прогноз кнопкой «Подтвердить числа и рассчитать».</p>}
      {forecast && <>
        {data.forecast_changed && <p className="note">Текущий прогноз изменился или устарел. Здесь сравнение с исходным прогнозом, зафиксированным при начале контроля.</p>}
        <p className="effects-baseline">{monitor ? 'Зафиксированный прогноз' : 'Прогноз для фиксации'}: <strong>{show(forecast.hours)} ч / {show(forecast.net)} ₽ в месяц</strong></p>
        <p className="muted small">Прогноз: {show(forecast.inputs.frequency)} операций · {show(forecast.inputs.before)} → {show(forecast.inputs.after)} мин · {show(forecast.inputs.hourly_cost)} ₽/ч · поддержка {show(forecast.inputs.monthly_cost)} ₽/мес.</p>
        <form className="effects-form" onSubmit={(event) => { event.preventDefault(); save('', 'PUT', {
          ...setup, actual_implementation_cost: setup.actual_implementation_cost === '' ? null : setup.actual_implementation_cost,
          forecast_digest: data.forecast_digest || null, expected_revision: monitor?.revision || null,
        }, monitor ? 'Настройки сохранены. Исходный прогноз не изменён.' : 'Прогноз зафиксирован. Можно вносить фактические месяцы.'); }}>
          <div className="field-grid"><label>Дата внедрения<input type="date" required value={setup.started_on} disabled={busy || !data.can_edit}
            onChange={(event) => setSetup({ ...setup, started_on: event.target.value })} /></label>
          <label>Фактическая стоимость внедрения, ₽<input type="number" min="0" step="0.01" value={setup.actual_implementation_cost} disabled={busy || !data.can_edit}
            placeholder="Неизвестна — оставьте пустым" onChange={(event) => setSetup({ ...setup, actual_implementation_cost: event.target.value })} /></label></div>
          <label>Статус автоматизации<select value={setup.status} disabled={busy || !data.can_edit} onChange={(event) => setSetup({ ...setup, status: event.target.value })}>
            <option value="running">Запущена</option><option value="completed">Завершена</option></select></label>
          <p className="muted small">«Завершена» — внедрение и проверка результата завершены. Историю и замеры можно дополнять и исправлять в обоих статусах.</p>
          <label>Примечание к внедрению<textarea rows={2} maxLength={2000} value={setup.note} disabled={busy || !data.can_edit} onChange={(event) => setSetup({ ...setup, note: event.target.value })} /></label>
          <button className="button secondary" disabled={busy || !data.can_edit}>{monitor ? 'Сохранить настройки' : 'Зафиксировать прогноз и начать контроль'}</button>
        </form>
      </>}
      {monitor && <>
        <section className="effects-summary"><h3>По учтённым месяцам · {summary.months}</h3>
          <div className="result-grid"><div><strong>{show(summary.hours)} ч</strong><small>высвобождено</small></div><div><strong>{show(summary.net)} ₽</strong><small>эффект до затрат на внедрение</small></div>
            <div><strong>{show(summary.after_investment)}{summary.after_investment != null && ' ₽'}</strong><small>эффект за вычетом внедрения</small></div>
            <div><strong>{summary.investment_covered ? summary.payback_month : '—'}</strong><small>{summary.investment_covered ? 'месяц покрытия затрат по учтённым данным' : 'покрытие затрат не подтверждено'}</small></div></div>
          {summary.missing_months.length > 0 && <p className="note">Есть пропущенные месяцы: {summary.missing_months.join(', ')}. Покрытие затрат не подтверждается при неполной истории.</p>}
          {monitor.actual_implementation_cost == null && <p className="muted small">Стоимость внедрения неизвестна: покрытие затрат не рассчитывается.</p>}
          <p className="muted small">Это стоимость высвобождённого времени по введённым замерам, а не подтверждение сокращения выплат сотрудникам.</p>
        </section>
        <h3>Фактический замер</h3>
        {data.earliest_month > data.latest_month && <p className="note">Первый полный месяц: {data.earliest_month}. Внести его можно после завершения месяца.</p>}
        {setupDirty && <p className="note">Сначала сохраните изменённые настройки внедрения.</p>}
        {measurementDirty && month && !monthAllowed && <p className="note">Черновик за {month} сохранён в форме. Чтобы записать его, верните дату внедрения, при которой этот месяц входит в учёт.</p>}
        <form className="effects-form" onSubmit={(event) => { event.preventDefault(); if (!canMeasure || !monthAllowed || record?.deleted_at) return; save(`/months/${month}`, 'PUT', {
          ...Object.fromEntries(fields.map(([name]) => [name, inputs[name]])), measurement_note: method,
          monitor_revision: monitor.revision, expected_revision: draftRevision,
        }, 'Фактический замер сохранён. Сравнение обновлено.'); }}>
          <label>Месяц замера<input type="month" required min={data.earliest_month} max={data.latest_month} value={month} disabled={busy || !canMeasure}
            onChange={(event) => chooseMonth(event.target.value)} /></label>
          {record?.deleted_at && <p className="note">Этот замер исключён из учёта. Восстановите его в разделе удалённых периодов.</p>}
          <div className="field-grid">{fields.map(([name, label, min]) => <label key={name}>{label}<input type="number" step="0.01" min={min} required value={inputs[name] ?? ''}
            placeholder={forecast.inputs[name]} disabled={busy || !canMeasure || !!record?.deleted_at} onChange={(event) => setInputs({ ...inputs, [name]: event.target.value })} /></label>)}</div>
          <label>Источник и метод замера<textarea required minLength={5} maxLength={2000} rows={2} value={method} disabled={busy || !canMeasure || !!record?.deleted_at}
            placeholder="Например: выгрузка учётной системы и хронометраж контрольной выборки. Время без автоматизации — по исходному замеру."
            onChange={(event) => setMethod(event.target.value)} /></label>
          <button className="button primary" disabled={busy || !canMeasure || !monthAllowed || !!record?.deleted_at}>{busy ? <LoaderCircle size={16} className="spin" /> : <Activity size={16} />} Подтвердить факт и сравнить</button>
        </form>
        {record && !record.deleted_at && <>{measurementDirty && <p className="note">Ниже показано сохранённое сравнение. Сохраните изменённый замер для пересчёта.</p>}<Comparison forecast={forecast} record={record} /></>}
        {active.length > 0 && <div className="table-scroll"><table className="effects-table"><caption>История замеров</caption><thead><tr><th>Месяц</th><th>Часы</th><th>Эффект, ₽</th><th>Отклонение от прогноза, ₽</th><th>Действия</th></tr></thead><tbody>
          {active.map((item) => <tr key={item.month}><td>{item.month}</td><td>{show(item.comparison.actual.hours)}</td><td>{show(item.comparison.actual.net)}</td><td>{show(item.comparison.net_delta)}</td><td>
            <button className="text-button" onClick={() => chooseMonth(item.month)} disabled={busy}>Открыть</button>
            {data.can_edit && <button className="text-button" disabled={busy || setupDirty || (item.month === month && measurementDirty)} onClick={() => save(`/months/${item.month}`, 'DELETE', revision(item), 'Замер исключён из учёта. Его можно восстановить.')}>Убрать из учёта</button>}</td></tr>)}
        </tbody></table></div>}
        {removed.length > 0 && <details><summary>Исключённые периоды · {removed.length}</summary>{removed.map((item) => <p key={item.month}>{item.month} · {show(item.comparison.actual.net)} ₽ {data.can_edit && <button className="text-button" disabled={busy || setupDirty}
          onClick={() => save(`/months/${item.month}/restore`, 'POST', revision(item), 'Замер восстановлен.')}>Восстановить {item.month}</button>}</p>)}</details>}
      </>}
      {notice && <p className="notice success" role="status">{notice}</p>}{error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}

function Comparison({ forecast, record }) {
  const value = record.comparison, actual = value.actual, adjusted = value.forecast_at_actual_volume;
  const rows = [['Операций', 'frequency'], ['Без автоматизации, мин', 'before'], ['После, мин', 'after'], ['Стоимость часа, ₽', 'hourly_cost'], ['Поддержка, ₽', 'monthly_cost']];
  return <section className="effects-comparison"><h3>Сравнение за {record.month}</h3>
    <div className="table-scroll"><table className="effects-table"><thead><tr><th>Показатель</th><th>Исходный прогноз</th><th>Прогноз при фактическом объёме</th><th>Факт</th></tr></thead><tbody>
      {rows.map(([label, key]) => <tr key={key}><th>{label}</th><td>{show(forecast.inputs[key])}</td><td>{show(adjusted.inputs[key])}</td><td>{show(actual.inputs[key])}</td></tr>)}
      {[['Высвобождено, ч', 'hours'], ['До поддержки, ₽', 'gross'], ['Чистый эффект, ₽', 'net']].map(([label, key]) => <tr key={key}><th>{label}</th><td>{show(forecast[key])}</td><td>{show(adjusted[key])}</td><td>{show(actual[key])}</td></tr>)}
    </tbody></table></div>
    <p>Факт − исходный прогноз: <strong>{show(value.hours_delta)} ч · {show(value.net_delta)} ₽</strong>. Выполнение денежного прогноза: <strong>{show(value.fulfillment_pct)}{value.fulfillment_pct != null && '%'}</strong>.</p>
    <p>При фактическом объёме: <strong>{show(value.adjusted_hours_delta)} ч · {show(value.adjusted_net_delta)} ₽</strong> к прогнозу.</p>
    <p className="muted small">Для сравнения при фактическом объёме меняется только количество операций; прогнозные минуты, ставка и поддержка остаются исходными. При неположительном денежном прогнозе процент выполнения не определяется.</p>
    <p className="muted small">Метод: {record.measurement_note}</p>
  </section>;
}

export function EffectTracking({ Dialog, api, document, selected, onClose }) {
  return selected && <EffectDialog Dialog={Dialog} api={api} documentId={document.id} selection={{ ...selected, document_name: document.name }} onSaved={() => {}} onClose={onClose} />;
}

export function EffectsPage({ Dialog, api, open }) {
  const [items, setItems] = useState([]);
  const [filter, setFilter] = useState('all');
  const [selection, setSelection] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reload = () => api('/effects').then((value) => { setItems(value); setError(''); }).catch((issue) => setError(issue.message));
  useEffect(() => {
    let active = true;
    api('/effects').then((value) => { if (active) setItems(value); }).catch((issue) => { if (active) setError(issue.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const visible = items.filter((item) => filter === 'all' || item.status === filter);
  return <section className="effects-page">
    <div className="page-title"><h1>Фактический эффект</h1><p className="muted">Запущенные и завершённые автоматизации: что ожидали и что получили.</p></div>
    <p className="note">Чтобы добавить внедрение, откройте сценарий в регламенте, подтвердите прогноз экономии и нажмите «Фактический эффект». Зафиксируйте дату запуска — автоматизация появится здесь.</p>
    <div className="effects-filters" role="group" aria-label="Статус автоматизаций">{[['all', 'Все'], ['running', 'Запущенные'], ['completed', 'Завершённые']].map(([key, label]) =>
      <button key={key} className={`button ${filter === key ? 'primary' : 'secondary'}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} · {items.filter((item) => key === 'all' || item.status === key).length}</button>)}
    </div>
    {loading && <p role="status">Загрузка автоматизаций…</p>}
    {error && <p className="form-error" role="alert">{error} <button className="text-button" onClick={reload}>Повторить загрузку</button></p>}
    {!loading && !error && !visible.length && <div className="surface"><h2>{items.length ? 'Нет автоматизаций с этим статусом' : 'Пока нет запущенных автоматизаций'}</h2><p className="muted">Новые предложения остаются в регламентах до начала внедрения.</p></div>}
    {visible.map((item) => <article className="surface effects-card" key={`${item.document_id}:${item.scenario_key}`}>
      <div className="effects-card-heading"><div><span className={`effects-status ${item.status}`}>{item.status === 'completed' ? 'Завершена' : 'Запущена'}</span><h2>{item.title}</h2>
        <button className="text-button" onClick={() => open(item.document_id)}>Регламент: {item.document_name}</button></div><span className="muted small">Запуск: {item.started_on}</span></div>
      {item.historical && <p className="muted small">Сценарий из прошлого анализа. Исходное описание и прогноз сохранены.</p>}
      {!item.can_edit && <p className="note">Сценарий исключён — история доступна только для просмотра.</p>}
      <div className="effects-card-values"><div><small>Ожидали в месяц</small><strong>{show(item.forecast.hours)} ч · {show(item.forecast.net)} ₽</strong></div>
        <div><small>Факт за {item.summary.months} мес.</small><strong>{item.summary.months ? `${show(item.summary.hours)} ч · ${show(item.summary.net)} ₽` : 'Замеров пока нет'}</strong></div>
        <div><small>Прогноз за учтённые месяцы</small><strong>{item.summary.months ? `${show(item.forecast.net * item.summary.months)} ₽` : '—'}</strong></div></div>
      <p className="muted small">Денежный эффект после поддержки, до затрат на внедрение. Сравнение при фактическом объёме — внутри карточки.</p>
      <button className="button secondary" onClick={() => setSelection({ ...item, signature: item.scenario_key })}>{item.can_edit ? 'Посмотреть прогноз и внести факт' : 'Посмотреть прогноз и факт'}</button>
    </article>)}
    <p className="muted small">Эффекты разных сценариев не суммируются автоматически: одно рабочее время может учитываться в нескольких предложениях.</p>
    {selection && <EffectDialog key={`${selection.document_id}:${selection.signature}`} Dialog={Dialog} api={api} documentId={selection.document_id} selection={selection} onSaved={reload} onClose={() => setSelection(null)} />}
  </section>;
}

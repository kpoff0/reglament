import React, { useEffect, useId, useRef, useState } from 'react';

const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
export const usd = (value) => value == null ? 'Нет данных' : currency.format(Number(value));
const hour = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const timestamp = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const amount = (value) => Number(value);

function Chart({ title, series, field, format, labels }) {
  const [active, setActive] = useState(null);
  const fillId = useId();
  const values = series.map((item) => amount(item[field]));
  const max = Math.max(0, ...values);
  const width = 600, height = 126;
  const points = values.map((value, index) => [width * (index + .5) / values.length, height - (max ? value / max * (height - 13) : 0)]);
  const trace = points.map(([x, y]) => `${x},${y}`).join(' ');
  const selected = points[active];
  return <figure className={'analytics-panel llm-chart llm-chart-' + field} aria-label={title}>
    <figcaption><strong>{title}</strong><span>{format(values.reduce((sum, value) => sum + value, 0))}</span></figcaption>
    <div className="analytics-plot">
      {field === 'spent_usd' && points.length > 1 && <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
          <stop stopColor="currentColor" stopOpacity=".32" /><stop offset="100%" stopColor="currentColor" stopOpacity=".03" />
        </linearGradient></defs>
        <polygon points={`${points[0][0]},${height} ${trace} ${points.at(-1)[0]},${height}`} fill={`url(#${fillId})`} />
        <polyline points={trace} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>}
      <div className="llm-chart-bars" onPointerLeave={() => setActive(null)}>
        {values.map((value, index) => <button key={series[index].bucket} type="button" className={index === active ? 'active' : ''}
          aria-label={`${labels[index]} · ${format(value)}`} onPointerEnter={() => setActive(index)}
          onFocus={() => setActive(index)} onBlur={() => setActive(null)} onClick={() => setActive(index)}>
          {field === 'failures' && value > 0 && <span style={{ height: `${value / max * 100}%` }} />}
        </button>)}
      </div>
      {selected && <span className="analytics-tooltip" role="status">{labels[active]} · <strong>{format(values[active])}</strong></span>}
    </div>
    <div className="llm-chart-axis" aria-hidden="true"><span>{labels[0]}</span><span>{labels[Math.floor(labels.length / 2)]}</span><span>{labels.at(-1)}</span></div>
  </figure>;
}

export function LLMMonitoring({ api, revision, tasks }) {
  const [days, setDays] = useState('7');
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const requestId = useRef(0);

  useEffect(() => {
    let active = true;
    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      const current = ++requestId.current;
      try {
        const result = await api('/llm/monitoring?days=' + days);
        if (active && current === requestId.current) { setData({ ...result, days }); setLoadError(''); }
      } catch (issue) {
        if (active && current === requestId.current) setLoadError(issue.message);
      } finally { busy = false; }
    }
    refresh();
    const timer = setInterval(refresh, 8000);
    return () => { active = false; clearInterval(timer); };
  }, [api, days, revision]);

  async function saveLimit(event) {
    event.preventDefault();
    setSaving(true); setSaveError(''); setNotice('');
    try {
      const budget = await api('/llm/monitoring/limit', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit_usd: draft || null }),
      });
      requestId.current += 1;
      setData((current) => ({ ...current, budget }));
      setDraft(null);
      setNotice(budget.limit_usd == null ? 'Лимит отключён.' : 'Лимит сохранён.');
    } catch (issue) { setSaveError(issue.message); }
    finally { setSaving(false); }
  }

  const budget = data?.budget;
  const labels = data?.series.map((item) => (data.days === '1' ? hour : date).format(new Date(item.bucket)));
  const numberOfUnknownCosts = data?.series.reduce((total, item) => total + item.unknown_cost_requests, 0);
  return <section className="surface llm-panel llm-monitoring" aria-labelledby="llm-monitoring-title">
    <div className="llm-monitoring-head"><h2 id="llm-monitoring-title">Мониторинг ИИ</h2>
      <label>Период<select value={days} onChange={(event) => setDays(event.target.value)}>
        <option value="1">24 часа</option><option value="7">7 дней</option><option value="30">30 дней</option>
      </select></label>
    </div>
    {loadError && <p className="form-error" role="alert">Не удалось обновить мониторинг. {loadError}</p>}
    {!data && !loadError && <p role="status">Загрузка журнала и расходов…</p>}
    {budget && <>
      {budget.exceeded && <p className="llm-budget-alert" role="alert"><strong>Превышен лимит расходов ИИ за 24 часа.</strong> Потрачено {usd(budget.spent_usd)} при лимите {usd(budget.limit_usd)}.</p>}
      <form className="llm-budget-form" onSubmit={saveLimit}>
        <label>Лимит расходов за 24 часа, USD<input type="number" min="0.000001" max="1000000" step="0.000001"
          value={draft ?? budget.limit_usd ?? ''} placeholder="Без уведомления" disabled={saving}
          onChange={(event) => { setDraft(event.target.value); setNotice(''); }} /></label>
        <button className="button secondary" disabled={saving || draft == null}>Сохранить лимит</button>
      </form>
      <p className="small muted">Известные расходы за последние 24 часа — {usd(budget.spent_usd)}.
        {budget.unknown_cost_requests > 0 && ` Запросов без стоимости — ${budget.unknown_cost_requests}.`} Лимит включает уведомление в приложении. Чтобы его отключить, очистите поле и сохраните.</p>
      {notice && <p className="small" role="status">{notice}</p>}
      {saveError && <p className="form-error" role="alert">{saveError}</p>}
      <div className="llm-chart-grid">
        <Chart title="Известные расходы" series={data.series} field="spent_usd" format={usd} labels={labels} />
        <Chart title="Сбои запросов" series={data.series} field="failures" format={String} labels={labels} />
      </div>
      <p className="small muted">Время графиков — UTC.{numberOfUnknownCosts > 0 && ` Стоимость ${numberOfUnknownCosts} запросов неизвестна.`}</p>
      <details className="llm-chart-values"><summary>Значения графиков</summary><div className="table-scroll"><table>
        <thead><tr><th>Период (UTC)</th><th>Известный расход</th><th>Сбои / запросы</th><th>Без стоимости</th></tr></thead>
        <tbody>{data.series.map((item, index) => <tr key={item.bucket}><td>{labels[index]}</td><td>{usd(item.spent_usd)}</td>
          <td>{item.failures} / {item.requests}</td><td>{item.unknown_cost_requests}</td></tr>)}</tbody>
      </table></div></details>
      <h3>Журнал сбоев</h3>
      {data.failures.length ? <div className="table-scroll" role="region" aria-label="Журнал сбоев LLM" tabIndex={0}><table>
        <thead><tr><th>Время</th><th>Модель и задача</th><th>Причина сбоя</th><th>Расход</th></tr></thead>
        <tbody>{data.failures.map((item) => <tr key={item.id}><td>{timestamp.format(new Date(item.created_at))}</td>
          <td><strong>{item.model}</strong><br />{tasks?.[item.task] || item.task}</td>
          <td>{item.reason}{item.provider_status != null && ` · HTTP ${item.provider_status}`}</td><td>{usd(item.cost)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="small muted">За выбранный период сбоев нет.</p>}
      {data.failures.length === 50 && <p className="small muted">Показаны 50 последних сбоев за период.</p>}
    </>}
  </section>;
}

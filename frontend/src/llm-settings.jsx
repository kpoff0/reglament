import React, { useEffect, useState } from 'react';
import { LoaderCircle, RefreshCw, Save } from 'lucide-react';

const usd = (value) => value == null ? 'Нет данных' : new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(Number(value));
const encode = (choice) => choice ? JSON.stringify({ account_id: choice.account_id, model: choice.model }) : '';

export function LLMSettings({ api, onSaved }) {
  const [data, setData] = useState(null);
  const [choices, setChoices] = useState({});
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let active = true;
    setBusy(true);
    api('/llm/settings').then((value) => { if (active) { setData(value); setChoices(value.selections); } })
      .catch((issue) => { if (active) setError(issue.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  async function reload() {
    setBusy(true); setError(''); setNotice('');
    try { const value = await api('/llm/settings'); setData(value); setChoices(value.selections); }
    catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await api('/llm/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(choices) });
      setNotice('Выбор моделей сохранён. Новые задачи будут использовать эти настройки.'); onSaved();
    } catch (issue) { setError(issue.message); }
    finally { setSaving(false); }
  }
  const allOptions = (data?.accounts || []).flatMap((account) => account.models.map((model) => ({
    value: encode({ account_id: account.id, model: model.id }), label: `${account.name} · ${model.name}`, model,
  })));
  if (data?.local_model) allOptions.push({ value: encode({ account_id: 'local', model: data.local_model }), label: 'Локальная · ' + data.local_model });
  const visible = allOptions.filter((option) => (option.label + option.model?.id).toLowerCase().includes(query.toLowerCase()));
  return <>
    <div className="page-title"><div><h1>ИИ и расходы</h1><p>Модель для каждой задачи и стоимость её использования.</p></div>
      <button className="button secondary" onClick={reload} disabled={busy || saving}>{busy ? <LoaderCircle size={17} className="spin" /> : <RefreshCw size={17} />} Обновить данные</button></div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="notice success" role="status">{notice}</p>}
    {!data && busy && <p className="loading" role="status">Загрузка моделей и балансов…</p>}
    {data && <>
      {data.config_error && <p className="form-error" role="alert">{data.config_error}</p>}
      {!data.accounts.length && <div className="surface llm-panel"><h2>Подключите OpenRouter</h2>
        <p>В файле .env заполните OPENROUTER_API_KEY. Для нескольких ключей используйте OPENROUTER_ACCOUNTS — пример есть в .env.example. Затем перезапустите приложение и обновите данные.</p>
        <p className="muted small">Ключи хранятся на сервере. В браузер передаются названия подключений, модели и показатели расходов.</p></div>}
      <form className="surface llm-panel" onSubmit={save}>
        <h2>Модели по задачам</h2>
        <p className="muted small">Анализ применяется к новым документам при импорте и по кнопке «Проверить моделью». Построение схем запускается отдельно в отчёте. Запросы к платным моделям расходуют средства OpenRouter.</p>
        <label>Поиск модели<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название модели или подключения" /></label>
        <div className="llm-task-grid">{Object.entries(data.tasks).map(([task, title]) => {
          const current = encode(choices[task]);
          const eligible = task === 'vision' ? visible.filter((option) => option.model?.input_modalities?.includes('image') || !option.model) : visible;
          const options = eligible.some((option) => option.value === current) ? eligible : [...allOptions.filter((option) => option.value === current), ...eligible];
          const missing = current && !allOptions.some((option) => option.value === current);
          const chosen = allOptions.find((option) => option.value === current)?.model;
          return <label key={task}>{title}
            <select value={current} disabled={busy || saving} onChange={(event) => setChoices((previous) => ({ ...previous, [task]: event.target.value ? JSON.parse(event.target.value) : null }))}>
              <option value="">{task === 'analysis' ? 'Выберите LLM · документы ожидают проверки' : 'Без ИИ · черновик схемы'}</option>
              {missing && <option value={current}>Сохранено: {choices[task].model} · доступность не подтверждена</option>}
              {options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
            {chosen && <span className="muted small">Цена каталога за 1 млн токенов: вход {usd(chosen.pricing.prompt == null ? null : Number(chosen.pricing.prompt) * 1e6)}, выход {usd(chosen.pricing.completion == null ? null : Number(chosen.pricing.completion) * 1e6)}. Итоговое списание берётся из ответа API.</span>}
          </label>;
        })}</div>
        <button className="button primary" disabled={busy || saving || !!data.config_error}>{saving ? <LoaderCircle size={17} className="spin" /> : <Save size={17} />} Сохранить выбор</button>
      </form>
      <div className="llm-accounts">{data.accounts.map((account) => <article className="surface llm-panel" key={account.id}>
        <h2>{account.name}</h2><p className="muted small">{account.configured ? `Ключ подключён · доступно моделей: ${account.models.length}` : 'Ключ не заполнен'}</p>
        <dl className="llm-balances"><div><dt>Баланс аккаунта</dt><dd>{usd(account.balance)}</dd></div>
          <div><dt>Остаток лимита ключа</dt><dd>{account.key_usage == null ? 'Нет данных' : account.limit_remaining == null ? 'Лимит не задан' : usd(account.limit_remaining)}</dd></div>
          <div><dt>Расход по ключу в OpenRouter</dt><dd>{usd(account.key_usage)}</dd></div></dl>
        {account.limit_reset && <p className="muted small">Период обновления лимита: {account.limit_reset}</p>}
        {account.errors.map((message, index) => <p className="note" key={index}>{message}</p>)}
        <p className="muted small">Обновлено: {new Date(account.updated_at).toLocaleString('ru-RU')}</p>
      </article>)}</div>
      {data.accounts.length > 0 && <p className="muted small">Модели одного аккаунта используют общий баланс. Несколько ключей могут относиться к одному аккаунту — показанные балансы не суммируются.</p>}
      <section className="surface llm-panel"><h2>Расходы приложения по моделям и задачам</h2>
        <p className="muted small">История только этого приложения. Суммы в USD по данным ответов API; расходы других программ сюда не входят. Почасовой прогноз — темп расходов за последние 60 минут, доступен после двух запросов; минимальное окно расчёта — 5 минут.</p>
        {data.usage.length ? <div className="table-scroll"><table><thead><tr><th>Подключение / модель</th><th>Задача</th><th>Запросы / ошибки</th><th>Токены вход / выход</th><th>Расход</th><th>За 60 минут</th><th>Прогноз в час</th></tr></thead>
          <tbody>{data.usage.map((row) => <tr key={JSON.stringify([row.account_id, row.model, row.task])}>
            <td>{data.accounts.find((account) => account.id === row.account_id)?.name || row.account_id}<br /><strong>{row.model}</strong></td>
            <td>{data.tasks[row.task] || row.task}</td><td>{row.requests} / {row.failures}</td><td>{row.prompt_tokens} / {row.completion_tokens}</td>
            <td>{usd(row.known_cost)}{row.unknown_cost_requests > 0 && <small className="llm-unknown">Стоимость {row.unknown_cost_requests} запросов неизвестна</small>}</td>
            <td>{usd(row.last_hour_cost)}{row.last_hour_unknown > 0 && <small className="llm-unknown">Есть запросы без стоимости</small>}</td>
            <td>{usd(row.hourly_projection)}</td>
          </tr>)}</tbody></table></div> : <p className="note">Запросов ещё нет. Здесь появятся расходы после анализа или построения схем с помощью ИИ.</p>}
      </section>
    </>}
  </>;
}

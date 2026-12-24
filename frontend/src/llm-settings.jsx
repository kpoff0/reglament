import React, { useEffect, useState } from 'react';
import { ChevronDown, LoaderCircle, RefreshCw, Save, Search } from 'lucide-react';
import { LLMMonitoring, usd } from './llm-monitoring.jsx';

const encode = (choice) => choice ? JSON.stringify({ account_id: choice.account_id, model: choice.model }) : '';

export function LLMSettings({ api, onSaved }) {
  const [data, setData] = useState(null);
  const [choices, setChoices] = useState({});
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [targetTask, setTargetTask] = useState('analysis');
  const [monitorRevision, setMonitorRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setBusy(true);
    api('/llm/settings').then((value) => { if (active) { setData(value); setChoices(value.selections); } })
      .catch((issue) => { if (active) setError(issue.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  async function reload() {
    setMonitorRevision((value) => value + 1);
    setBusy(true); setError(''); setNotice('');
    try { const value = await api('/llm/settings'); setData(value); setChoices(value.selections); }
    catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  async function save() {
    setSaving(true); setError(''); setNotice('');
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
  allOptions.sort((a, b) => (Number(b.model?.created) || 0) - (Number(a.model?.created) || 0) || a.label.localeCompare(b.label, 'ru'));
  const visible = allOptions.filter((option) => `${option.label} ${option.model?.id || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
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
      <section className="surface llm-panel llm-model-settings" aria-labelledby="model-settings-heading">
        <h2 id="model-settings-heading">Модели по задачам</h2>
        <p className="muted small">Анализ применяется к новым документам при импорте и по кнопке «Проверить моделью». Построение схем запускается отдельно в отчёте. Запросы к платным моделям расходуют средства OpenRouter.</p>
        <label className="llm-model-search">Поиск модели<span className="llm-search-control"><Search size={18} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название модели или подключения" /></span></label>
        <section className="llm-catalog" aria-labelledby="model-results-heading">
          <div className="llm-catalog-header"><div><h3 id="model-results-heading">Найденные модели · {visible.length}</h3><p className="muted small">От новых к старым по дате добавления в OpenRouter. Без даты — в конце.</p></div>
            <label>Выбрать для задачи<span className="llm-model-select"><select value={targetTask} disabled={busy || saving} onChange={(event) => setTargetTask(event.target.value)}>{Object.entries(data.tasks).map(([task, title]) => <option key={task} value={task}>{title}</option>)}</select><ChevronDown size={18} aria-hidden="true" /></span></label></div>
          <div className="llm-catalog-scroll" role="region" aria-label="Результаты поиска моделей" tabIndex={0} key={query}>
            {visible.length ? <ul>{visible.map((option) => {
              const selected = encode(choices[targetTask]) === option.value;
              const incompatible = targetTask === 'vision' && option.model && !option.model.input_modalities?.includes('image');
              const created = Number(option.model?.created);
              return <li key={option.value}><div><strong>{option.label}</strong><span className="muted small">{option.model?.id || data.local_model}</span>
                <span className="muted small">{created > 0 ? `В каталоге с ${new Date(created * 1000).toLocaleDateString('ru-RU', {timeZone:'UTC'})}` : 'Дата добавления неизвестна'}{incompatible && ' · не поддерживает изображения'}</span></div>
                <button type="button" className={`button ${selected ? 'primary' : 'secondary'}`} disabled={busy || saving || incompatible || selected} aria-label={`${selected ? 'Выбрана' : 'Выбрать'} ${option.label} для задачи ${data.tasks[targetTask]}`} onClick={() => {
                  setChoices((previous) => ({...previous, [targetTask]: JSON.parse(option.value)})); setNotice('Модель выбрана для задачи «' + data.tasks[targetTask] + '». Нажмите «Сохранить выбор», чтобы применить.');
                }}>{selected ? 'Выбрана' : 'Выбрать'}</button></li>;
            })}</ul> : <p className="muted">Модели не найдены. Попробуйте другое название.</p>}
          </div>
          <p className="muted small">Выбор применяется после нажатия «Сохранить выбор». Назначенные модели показаны ниже.</p>
        </section>
        <div className="llm-task-grid">{Object.entries(data.tasks).map(([task, title]) => {
          const current = encode(choices[task]);
          const eligible = task === 'vision' ? visible.filter((option) => option.model?.input_modalities?.includes('image') || !option.model) : visible;
          const options = eligible.some((option) => option.value === current) ? eligible : [...allOptions.filter((option) => option.value === current), ...eligible];
          const missing = current && !allOptions.some((option) => option.value === current);
          const chosen = allOptions.find((option) => option.value === current)?.model;
          return <label className="llm-task-card" key={task}>{title}
            <span className="llm-model-select"><select value={current} disabled={busy || saving} onChange={(event) => setChoices((previous) => ({ ...previous, [task]: event.target.value ? JSON.parse(event.target.value) : null }))}>
              <option value="">{task === 'analysis' ? 'Выберите LLM · документы ожидают проверки' : task === 'diagrams' ? 'Без ИИ · черновик схемы' : 'Без ИИ'}</option>
              {missing && <option value={current}>Сохранено: {choices[task].model} · доступность не подтверждена</option>}
              {options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select><ChevronDown size={18} aria-hidden="true" /></span>
            {chosen && <span className="muted small">Цена каталога за 1 млн токенов: вход {usd(chosen.pricing.prompt == null ? null : Number(chosen.pricing.prompt) * 1e6)}, выход {usd(chosen.pricing.completion == null ? null : Number(chosen.pricing.completion) * 1e6)}. Итоговое списание берётся из ответа API.</span>}
          </label>;
        })}</div>
        <button type="button" className="button primary" onClick={save} disabled={busy || saving || !!data.config_error}>{saving ? <LoaderCircle size={17} className="spin" /> : <Save size={17} />} Сохранить выбор</button>
      </section>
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
            <td>{data.usage_tasks?.[row.task] || data.tasks[row.task] || row.task}</td><td>{row.requests} / {row.failures}</td><td>{row.prompt_tokens} / {row.completion_tokens}</td>
            <td>{usd(row.known_cost)}{row.unknown_cost_requests > 0 && <small className="llm-unknown">Стоимость {row.unknown_cost_requests} запросов неизвестна</small>}</td>
            <td>{usd(row.last_hour_cost)}{row.last_hour_unknown > 0 && <small className="llm-unknown">Есть запросы без стоимости</small>}</td>
            <td>{usd(row.hourly_projection)}</td>
          </tr>)}</tbody></table></div> : <p className="note">Запросов ещё нет. Здесь появятся расходы после анализа или построения схем с помощью ИИ.</p>}
      </section>
    </>}
    <LLMMonitoring api={api} revision={monitorRevision} tasks={data?.usage_tasks} />
  </>;
}

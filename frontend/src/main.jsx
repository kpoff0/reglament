import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight,
  CircleHelp, Cloud, Database, FileStack, FileText, FolderOpen, Layers3, Link2, LoaderCircle,
  Search, Send, SlidersHorizontal, UploadCloud, X, Zap,
} from 'lucide-react';
import { inboxId, ReviewInbox, SpecialistPage } from './implementation.jsx';
import './style.css';

const sources = {
  manual: 'Загрузка файла',
  demo: 'Демонстрация',
  folder: 'Папка на компьютере',
  google: 'Google Drive',
  yandex: 'Яндекс Диск',
  bitrix: 'Битрикс24',
};
const providers = [
  { id: 'folder', icon: FolderOpen, label: 'Подпапка каталога импорта', placeholder: 'Например, Цех № 2', help: 'Оставьте поле пустым, чтобы прочитать весь каталог импорта. Сюда можно подключить сетевой диск или папку, которую синхронизирует ваше хранилище.' },
  { id: 'google', icon: Cloud, label: 'ID папки', placeholder: 'ID из адреса папки Google Drive', secret: 'Токен OAuth', help: 'Используйте OAuth-токен Google Drive с правом чтения файлов.' },
  { id: 'yandex', icon: Database, label: 'Путь к папке', placeholder: 'disk:/Регламенты', secret: 'Токен OAuth', help: 'Используйте OAuth-токен Яндекс Диска с доступом на чтение.' },
  { id: 'bitrix', icon: Link2, label: 'ID папки', placeholder: 'Например, 1234', secret: 'URL входящего вебхука', help: 'Нужен вебхук с доступом к Диску и правом чтения выбранной папки.' },
];
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });

async function api(path, options = {}) {
  const response = await fetch('/api' + path, { ...options, headers: { 'X-Reglament': '1', ...options.headers } });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(typeof payload.detail === 'string' ? payload.detail : 'Проверьте введённые данные и повторите запрос.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function json(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

function Modal({ title, children, onClose, busy }) {
  const element = useRef(null);
  useEffect(() => {
    element.current.showModal();
  }, []);
  return <dialog ref={element} aria-labelledby="modal-heading" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-head"><h2 id="modal-heading">{title}</h2><button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Закрыть"><X size={20} /></button></div>
    {children}
  </dialog>;
}

function Upload({ onImport, onClose, busy }) {
  const [files, setFiles] = useState([]);
  const [drag, setDrag] = useState(false);
  const input = useRef(null);
  function importFiles(event) {
    event.preventDefault();
    const form = new FormData();
    for (const file of files) form.append('files', file);
    onImport('/import', { method: 'POST', body: form }, onClose);
  }
  return <Modal title="Загрузить документы" onClose={onClose} busy={busy}>
    <form onSubmit={importFiles}>
      <input ref={input} type="file" multiple accept=".docx,.pdf,.txt,.md,.zip,.rar" hidden onChange={(event) => setFiles(Array.from(event.target.files))} />
      <button type="button" className={'drop-zone ' + (drag ? 'drag' : '')} disabled={busy} onClick={() => input.current.click()}
        onDragOver={(event) => { event.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(event) => { event.preventDefault(); setDrag(false); if (!busy) setFiles(Array.from(event.dataTransfer.files)); }}>
        <UploadCloud size={29} /><strong>Выберите файлы или перетащите их сюда</strong><span>DOCX, PDF, TXT, MD, ZIP, RAR</span>
      </button>
      {files.length > 0 && <ul className="selected-files">{files.map((file, index) => <li key={index}><FileText size={16} /><span>{file.name}</span><small>{format.format(file.size / 1024)} КБ</small></li>)}</ul>}
      <p className="muted small">До 20 МБ на документ и 50 МБ на архив.</p>
      <div className="modal-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Отмена</button><button className="button primary" disabled={!files.length || busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <UploadCloud size={17} />} Загрузить и проверить</button></div>
    </form>
  </Modal>;
}

function Sources({ onImport, busy }) {
  const [selected, setSelected] = useState('folder');
  const [location, setLocation] = useState('');
  const [token, setToken] = useState('');
  const provider = providers.find(({ id }) => id === selected);
  const Icon = provider.icon;
  function change(id) {
    setSelected(id); setLocation(''); setToken('');
  }
  return <>
    <div className="page-title"><div><h1>Источники</h1><p>Импортируйте регламенты из рабочих хранилищ.</p></div></div>
    <div className="source-grid" aria-label="Доступные источники">
      {providers.map(({ id, icon: ProviderIcon }) => <button key={id} type="button" className={'source-choice ' + (id === selected ? 'selected' : '')} onClick={() => change(id)} disabled={busy} aria-pressed={id === selected}><span className="tile-icon"><ProviderIcon size={20} /></span><strong>{sources[id]}</strong><ChevronRight size={17} className="source-arrow" /></button>)}
    </div>
    <form className="surface source-form" onSubmit={(event) => {
      event.preventDefault();
      onImport('/import/source', json('POST', { provider: selected, location: location.trim(), token: token.trim() }), () => setToken(''));
    }}>
      <div className="section-title"><span className="tile-icon"><Icon size={19} /></span><div><h2>{sources[selected]}</h2><p>{provider.help}</p></div></div>
      <label>{provider.label}<input value={location} onChange={(event) => setLocation(event.target.value)} placeholder={provider.placeholder} required={selected !== 'folder'} maxLength={1024} /></label>
      {provider.secret && <label>{provider.secret}<input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder={provider.secret} required maxLength={2048} /></label>}
      <button className="button primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowDownToLine size={17} />} Импортировать папку</button>
    </form>
  </>;
}

function Notice({ result, onClose }) {
  if (!result) return null;
  const { imported, duplicates, errors } = result;
  return <div className={'notice ' + (errors.length ? 'warning' : 'success')} role="status">
    {errors.length ? <CircleHelp size={20} /> : <Check size={20} />}<div>
      <strong>{imported.length ? 'Импорт завершён' : duplicates.length ? 'Документы уже в библиотеке' : errors.length ? 'Импорт завершился с ошибками' : 'Поддерживаемые документы не найдены'}</strong>
      <div>Добавлено {imported.length} · Повторы {duplicates.length} · Ошибки {errors.length}</div>
      {errors.length > 0 && <details open={errors.length < 4}><summary>Подробности</summary><ul>{errors.map((error, index) => <li key={index}>{error.name} — {error.message}</li>)}</ul></details>}
    </div><button className="icon-btn" onClick={onClose} aria-label="Скрыть результат"><X size={18} /></button>
  </div>;
}

function Stat({ icon: Icon, label, value, tone = 'green' }) {
  return <article className="stat surface"><span className={'tile-icon ' + tone}><Icon size={19} /></span><div><span className="stat-value">{value.toLocaleString('ru-RU')}</span><span className="stat-label">{label}</span></div></article>;
}

function Library({ documents, view, open, onUpload, onDemo, busy }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const savings = view === 'savings';
  const base = savings ? documents.filter((doc) => doc.estimated) : documents;
  const shown = base.filter((doc) => doc.name.toLowerCase().includes(query.trim().toLowerCase()) && (filter === 'all' || Boolean(doc.bottlenecks)));
  return <>
    <div className="page-title">
      <div><h1>{savings ? 'Экономия' : 'Регламенты'}</h1><p>{savings ? 'Сохранённые оценки по сценариям автоматизации.' : 'Проверяйте процессы и находите возможности для автоматизации.'}</p></div>
      {!savings && <button className="button primary" onClick={onUpload} disabled={busy}><UploadCloud size={18} /> Загрузить документы</button>}
    </div>
    {!savings && <section className="stats" aria-label="Сводка по регламентам">
      <Stat icon={FileStack} label="Документов проверено" value={documents.length} />
      <Stat icon={Activity} label="Потенциальных узких мест" value={documents.reduce((sum, doc) => sum + doc.bottlenecks, 0)} tone="amber" />
      <Stat icon={Zap} label="Сценариев автоматизации" value={documents.reduce((sum, doc) => sum + doc.findings, 0)} tone="blue" />
    </section>}
    <section className="surface library">
      <div className="library-head"><div className="library-title"><h2>{savings ? 'Документы с расчётами' : 'Библиотека документов'}</h2><span className="counter">{base.length}</span></div>
        {base.length > 0 && <div className="filters"><label className="search"><Search size={17} /><input placeholder="Найти документ" aria-label="Найти документ" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {!savings && <label className="filter"><SlidersHorizontal size={16} /><select aria-label="Фильтр документов" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">Все документы</option><option value="bottlenecks">С узкими местами</option></select></label>}</div>}
      </div>
      {shown.length > 0 ? <div className="table-scroll"><table><thead><tr><th>Документ</th><th>Источник</th><th>Сценарии</th><th>Добавлен</th><th><span className="sr-only">Действие</span></th></tr></thead>
      <tbody>{shown.map((doc) => <tr key={doc.id}><td><button className="file-button" onClick={() => open(doc.id)}><span className="file-icon"><FileText size={18} /></span><span>{doc.name}</span></button></td><td>{sources[doc.source] || doc.source}</td><td><span className={'pill ' + (doc.findings ? 'green' : '')}>{doc.findings}</span></td><td>{dateFormat.format(new Date(doc.created_at))}</td><td><button className="icon-btn" onClick={() => open(doc.id)} aria-label={'Открыть отчёт: ' + doc.name}><ArrowUpRight size={18} /></button></td></tr>)}</tbody></table></div> :
        <div className="empty"><span className="empty-icon">{savings ? <Zap size={28} /> : <FileStack size={28} />}</span>
          <h3>{base.length ? 'Документы не найдены' : savings ? 'Расчётов пока нет' : 'Библиотека пока пуста'}</h3>
          <p>{base.length ? 'Измените запрос или фильтр.' : savings ? 'Откройте отчёт и рассчитайте экономию для выбранного сценария.' : 'Загрузите файл или архив. Отчёт появится здесь после проверки.'}</p>
          {!savings && !base.length && <button className="button secondary" onClick={onDemo} disabled={busy}><FileText size={16} /> Добавить пример</button>}
        </div>}
    </section>
  </>;
}

const fields = [
  ['frequency', 'Операций в месяц', '120', '1'],
  ['before', 'Время до, мин', '12', '0.01'],
  ['after', 'Время после, мин', '3', '0.01'],
  ['hourly_cost', 'Стоимость часа, ₽', '800', '0.01'],
  ['monthly_cost', 'Расходы в месяц, ₽', '0', '0.01'],
];

function Calculator({ documentId, finding, saved, review, onSaved }) {
  const [inputs, setInputs] = useState(saved?.inputs || {});
  const result = saved;
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setLoading(true); setError('');
    try {
      const current = await api('/documents/' + documentId + '/estimate/' + finding.id, json('PUT', {
        ...Object.fromEntries(fields.filter(([name]) => name !== 'monthly_cost').map(([name]) => [name, inputs[name]])),
        monthly_cost: inputs.monthly_cost || 0,
      }));
      setDraft(false); onSaved(finding.id, current);
    } catch (issue) { setError(issue.message); }
    finally { setLoading(false); }
  }
  return <section className="surface calculator">
    <div className="section-title"><span className="tile-icon blue"><Zap size={19} /></span><div><h2>Потенциальная экономия</h2><p>{finding.title}</p></div></div>
    <form onSubmit={submit}>
      <div className="field-grid">{fields.map(([name, label, placeholder, step], index) => <label key={name}>{label}<input type="number" step={step} min={index < 2 ? step : '0'} value={inputs[name] ?? ''} required={index < 4} placeholder={placeholder} disabled={loading} onChange={(event) => { setInputs({ ...inputs, [name]: event.target.value }); setDraft(true); }} /></label>)}</div>
      <p className="implementation-cost"><strong>Стоимость внедрения.</strong> {review?.amount != null
        ? format.format(Number(review.amount)) + ' ₽ · оценка специалиста'
        : review ? 'Ожидает оценки специалиста' : 'Появится после оценки специалистом'}</p>
      <button className="button primary" disabled={loading}>{loading ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Рассчитать и сохранить</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
    {result && <div className="calculation-result" aria-live="polite">
      {draft && <p className="small muted">Показан предыдущий расчёт.</p>}
      <div className="result-grid">
        <div><strong>{format.format(result.hours)} ч</strong><small>высвобождается в месяц</small></div>
        <div><strong>{format.format(result.net)} ₽</strong><small>чистый эффект в месяц</small></div>
        <div><strong>{result.year_one == null ? '—' : format.format(result.year_one) + ' ₽'}</strong><small>чистый эффект за первый год</small></div>
        <div><strong>{result.payback == null ? '—' : format.format(result.payback) + ' мес.'}</strong><small>{result.year_one == null ? 'ожидает оценки внедрения' : result.payback == null ? 'нет окупаемости при текущем эффекте' : 'срок окупаемости'}</small></div>
      </div><p className="small muted">Стоимость высвобожденного времени до расходов · {format.format(result.gross)} ₽ в месяц</p>
    </div>}
    <p className="small muted">Вводите трудозатраты сотрудников. Ожидание согласования учитывайте только в той мере, в какой оно занимает рабочее время.</p>
  </section>;
}

const deliveryChannels = [
  { key: 'bitrix', name: 'Задача в Битрикс24', placeholder: 'ID сотрудника' },
  { key: 'telegram', name: 'Сообщение в Telegram', placeholder: 'chat_id или @username из справочника' },
  { key: 'email', name: 'Письмо', placeholder: 'name@example.com' },
];
const deliveryLabels = {
  sent: 'Отправлено',
  failed: 'Ошибка отправки',
  pending: 'Ожидает подтверждения',
  unknown: 'Доставка не подтверждена',
};

function DeliveryResult({ item }) {
  const [copied, setCopied] = useState(false);
  return <article className="delivery-result">
    <div><strong>{item.responsible || 'Ручной выбор получателей'}</strong> · {dateFormat.format(new Date(item.created_at))}</div>
    {Object.keys(item.delivery).length > 0 && <ul>{deliveryChannels.filter(({ key }) => item.delivery[key]).map(({ key, name }) => {
      const delivery = item.delivery[key];
      return <li key={key}>
        <strong>{name}</strong> · {item.recipients[key]} · {deliveryLabels[delivery.status]}
        {key === 'bitrix' && delivery.reference && ' · задача № ' + delivery.reference}
        {delivery.message && <div className="muted">{delivery.message}</div>}
      </li>;
    })}</ul>}
    {item.review_url && <div className="finding-actions">
      <a className="text-button" href={item.review_url} target="_blank" rel="noopener noreferrer">Открыть оценку специалиста <ArrowUpRight size={15} /></a>
      {navigator.clipboard && <button className="text-button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(new URL(item.review_url, window.location.origin).href);
          setCopied(true);
        } catch { setCopied(false); }
      }}>{copied ? 'Ссылка скопирована' : 'Скопировать ссылку'}</button>}
    </div>}
  </article>;
}

function Handoff({ documentId, finding, onClose }) {
  const path = '/documents/' + documentId + '/findings/' + finding.id + '/handoff';
  const [form, setForm] = useState(null);
  const [person, setPerson] = useState('');
  const [targets, setTargets] = useState({});
  const [channels, setChannels] = useState({});
  const [internal, setInternal] = useState(false);
  const [attempted, setAttempted] = useState(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    api(path).then((data) => { if (active) { setForm(data); setInternal(!data.channels.length); } })
      .catch((error) => { if (active) setIssue(error.message); });
    return () => { active = false; };
  }, [path]);

  function choosePerson(event) {
    const value = event.target.value;
    setPerson(value);
    if (value === '') setTargets({});
    else {
      const contact = form.contacts[Number(value)];
      setTargets({ responsible: contact.name, bitrix: contact.bitrix, telegram: contact.telegram_username || contact.telegram, email: contact.email });
    }
  }

  async function submit(event) {
    event.preventDefault();
    const destinations = deliveryChannels.filter(({ key }) => !internal && channels[key])
      .map(({ key }) => [key, (targets[key] || '').trim()]);
    if (!attempted && destinations.some(([, value]) => !value)) {
      setIssue('Укажите получателя для каждого выбранного канала.');
      return;
    }
    const payload = attempted || {
      request_id: crypto.randomUUID(),
      inbox_id: inboxId(),
      internal,
      responsible: targets.responsible || '',
      preview: form.preview,
      ...Object.fromEntries(destinations),
    };
    setAttempted(payload); setBusy(true); setIssue('');
    try { setResult(await api(path, json('POST', payload))); }
    catch (error) {
      if (error.status === 422 || error.status === 409) setAttempted(null);
      setIssue(error.message);
    }
    finally { setBusy(false); }
  }

  return <Modal title="Передать на автоматизацию" onClose={onClose} busy={busy}>
    {!form && !issue && <div className="loading" role="status"><LoaderCircle className="spin" size={20} /> Загружаем настройки</div>}
    {form && <>
      <details className="handoff-preview" open={!result}>
        <summary>Текст поручения</summary>
        <strong>{form.preview.title}</strong>
        <p>{form.preview.body}</p>
      </details>
      {form.contact_error && <p className="note">{form.contact_error}</p>}
      {!form.external_review_link && <p className="note">Карточка оценки доступна в этой установке. Для письма или задачи со ссылкой, доступной с другого ПК, настройте HTTPS-адрес в .env.</p>}
      {!result && <form className="handoff-form" onSubmit={submit}>
        <fieldset disabled={busy || Boolean(attempted)}>
          <legend className="sr-only">Ответственный и каналы отправки</legend>
          {form.contacts.length > 0 && <label>Справочник ответственных
            <select value={person} onChange={choosePerson}>
              <option value="">Ввести данные вручную</option>
              {form.contacts.map((contact, index) => <option value={index} key={index}>{contact.name}</option>)}
            </select>
          </label>}
          <label>Имя ответственного <input value={targets.responsible || ''} maxLength={120} placeholder="Необязательно"
            onChange={(event) => setTargets({ ...targets, responsible: event.target.value })} /></label>
          <div className="handoff-channel"><label className="channel-check">
            <input type="checkbox" checked={internal} disabled={!form.channels.length} onChange={(event) => setInternal(event.target.checked)} />
            Только поручение по ссылке
          </label></div>
          {!internal && deliveryChannels.map(({ key, name, placeholder }) => <div className="handoff-channel" key={key}>
            <label className="channel-check"><input type="checkbox" checked={Boolean(channels[key])}
              disabled={!form.channels.includes(key)} onChange={(event) => setChannels({ ...channels, [key]: event.target.checked })} />
              {name}{!form.channels.includes(key) && <small className="muted"> · не настроен</small>}
            </label>
            {channels[key] && <input aria-label={placeholder} placeholder={placeholder} required type={key === 'email' ? 'email' : 'text'}
              maxLength={key === 'bitrix' ? 10 : key === 'telegram' ? 64 : 254} value={targets[key] || ''}
              onChange={(event) => setTargets({ ...targets, [key]: event.target.value })} />}
          </div>)}
        </fieldset>
        <div className="modal-actions"><button className="button secondary" type="button" onClick={onClose} disabled={busy}>Закрыть</button>
          <button className="button primary" disabled={busy || (!internal && !Object.values(channels).some(Boolean))}>
            {busy ? <LoaderCircle className="spin" size={17} /> : <Send size={17} />}
            {attempted && !busy ? 'Проверить отправку' : internal ? 'Создать поручение' : 'Отправить поручение'}
          </button></div>
      </form>}
      {result && <div aria-live="polite">
        <DeliveryResult item={result} />
        <div className="modal-actions"><button className="button secondary" onClick={onClose}>Готово</button></div>
      </div>}
      {form.history.length > 0 && <details className="delivery-history"><summary>История отправок</summary>
        {form.history.filter((item) => item.request_id !== result?.request_id).map((item) => <DeliveryResult item={item} key={item.request_id} />)}
      </details>}
    </>}
    {issue && <p className="form-error" role="alert">{issue}</p>}
  </Modal>;
}

function Report({ document, model, backward, refresh, saved }) {
  const { id, name, source, report, estimate } = document;
  const reviews = document.implementation_reviews || {};
  const [selected, setSelected] = useState(null);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 710px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 710px)');
    const watch = () => setMobile(query.matches);
    query.addEventListener('change', watch);
    return () => query.removeEventListener('change', watch);
  }, []);
  const [checking, setChecking] = useState(false);
  const [issue, setIssue] = useState('');
  const [sending, setSending] = useState(null);
  const finding = report.findings.find((item) => item.id === selected);
  async function reanalyze() {
    setChecking(true); setIssue('');
    try { refresh(await api('/documents/' + id + '/reanalyze', { method: 'POST' })); setSelected(null); }
    catch (error) { setIssue(error.message); }
    finally { setChecking(false); }
  }
  return <>
    <button className="back" onClick={backward}><ArrowLeft size={17} /> Назад к списку</button>
    <div className="page-title report-title"><div><h1>{name}</h1><p>{sources[source]} · {report.mode === 'hybrid' ? 'Правила и локальная модель' : 'Анализ по правилам'}</p></div>
      {model && <button className="button secondary" onClick={reanalyze} disabled={checking}>{checking ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Проверить моделью</button>}</div>
    {issue && <p className="form-error" role="alert">{issue}</p>}
    {report.note && <p className="note">{report.note}</p>}
    {report.mode === 'hybrid' && report.model_examined < report.examined && <p className="note">Модель проверила первые {format.format(report.model_examined)} символов. Правила применены ко всему извлечённому тексту.</p>}
    <div className="report-layout">
      <section className="findings"><div className="library-title findings-head"><h2>Сценарии автоматизации</h2><span className="counter">{report.findings.length}</span></div>
        {report.findings.length === 0 && <div className="surface empty"><h3>Совпадений не найдено</h3><p>В извлечённом тексте правила не выявили признаков рутинных операций или узких мест.</p></div>}
        {report.findings.map((item) => <article className={'surface finding ' + (selected === item.id ? 'active' : '')} key={item.id}>
          <div className="finding-meta"><span className={'pill ' + (item.kind === 'bottleneck' ? 'amber' : 'green')}>{item.kind === 'bottleneck' ? 'Узкое место' : 'Рутинная операция'}</span>{estimate[item.id] && <span className="saved"><Check size={14} /> Расчёт сохранён</span>}</div>
          <h3>{item.title}</h3><blockquote>«{item.excerpt}»</blockquote>
          <p>{item.risk}</p><p><strong>Сценарий.</strong> {item.proposal}</p>
          {reviews[item.id] && <p><strong>Стоимость внедрения.</strong> {reviews[item.id].amount != null
            ? format.format(Number(reviews[item.id].amount)) + ' ₽ · оценка специалиста'
            : 'Ожидает оценки специалиста'}
            {reviews[item.id].note && <span className="review-summary"> · {reviews[item.id].note}</span>}
          </p>}
          <div className="finding-actions">
            <button className="text-button" onClick={() => setSelected(item.id)}>{estimate[item.id] ? 'Открыть расчёт' : 'Оценить экономию'} <ArrowRight size={16} /></button>
            <button className="text-button" onClick={() => setSending(item)}><Send size={16} /> Передать на автоматизацию</button>
          </div>
          {mobile && selected === item.id && <div className="mobile-calculator"><Calculator key={item.id} documentId={id} finding={item} saved={estimate[item.id]} review={reviews[item.id]} onSaved={saved} /></div>}
        </article>)}
      </section>
      {!mobile && <aside className="desktop-calculator">{finding ? <Calculator key={finding.id} documentId={id} finding={finding} saved={estimate[finding.id]} review={reviews[finding.id]} onSaved={saved} /> : <div className="surface estimate-empty"><span className="tile-icon blue"><Zap size={19} /></span><h2>Потенциальная экономия</h2><p>Выберите сценарий, чтобы рассчитать высвобожденное время и денежный эффект.</p></div>}</aside>}
    </div>
    {sending && <Handoff documentId={id} finding={sending} onClose={() => setSending(null)} />}
  </>;
}

function App() {
  const [view, setView] = useState('library');
  const [documents, setDocuments] = useState([]);
  const [document, setDocument] = useState(null);
  const [loading, setLoading] = useState(true);
  const [upload, setUpload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(null);
  const [model, setModel] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const navigation = useRef(0);
  const refreshVersion = useRef(0);

  async function reload() {
    try {
      const list = await api('/documents');
      const status = await api('/status');
      setDocuments(list); setConnected(true); setModel(status.model);
    } catch (issue) {
      setConnected(false);
      throw issue;
    }
  }

  useEffect(() => {
    const requested = Number(new URLSearchParams(window.location.search).get('document'));
    reload().then(() => {
      if (Number.isSafeInteger(requested) && requested > 0) return open(requested);
    }).catch((issue) => setError(issue.message)).finally(() => setLoading(false));
  }, []);

  function go(next) {
    navigation.current += 1;
    setView(next); setDocument(null); setError(''); setResult(null);
    window.scrollTo(0, 0);
  }

  async function open(id) {
    const active = ++navigation.current;
    setError(''); setResult(null); setLoading(true);
    try {
      const selected = await api('/documents/' + id);
      if (active === navigation.current) { setDocument(selected); window.scrollTo(0, 0); }
    } catch (issue) {
      if (active === navigation.current) setError(issue.message);
    } finally { setLoading(false); }
  }

  async function importDocuments(path, options, done) {
    setBusy(true); setError(''); setResult(null);
    try {
      const summary = await api(path, options);
      setResult(summary);
      done?.();
      await reload();
    } catch (issue) {
      setError(issue.message);
      if (upload) setUpload(false);
    } finally { setBusy(false); }
  }

  function saved(id, value) {
    refreshVersion.current += 1;
    setDocument((active) => active && ({ ...active, estimate: { ...active.estimate, [id]: value } }));
    reload().catch((issue) => setError(issue.message));
  }

  function refreshEstimate(documentId) {
    if (document?.id !== documentId) return;
    const version = ++refreshVersion.current;
    api('/documents/' + documentId).then((fresh) => {
      setDocument(active => active?.id === documentId && refreshVersion.current === version ? fresh : active);
    }).catch(() => {});
  }

  const nav = [['library', FileStack, 'Документы'], ['sources', Link2, 'Источники'], ['savings', Activity, 'Экономия']];
  return <div className="app">
    <aside className="sidebar">
      <button className="brand" onClick={() => go('library')} aria-label="Регламент, документы"><span className="logo"><Layers3 size={23} strokeWidth={2} /></span><span>Регламент<small>Анализ процессов</small></span></button>
      <nav aria-label="Рабочее пространство">{nav.map(([key, Icon, label]) => <button key={key} className={'nav-item ' + (key === view ? 'current' : '')} onClick={() => go(key)} aria-current={key === view ? 'page' : undefined}><Icon size={19} /><span>{label}</span>{key === view && <span className="nav-indicator" />}</button>)}</nav>
      <div className="sidebar-foot"><Database size={16} /><div><strong>Локальное хранилище</strong><span><i className={connected === true ? 'online' : ''} />{connected === true ? 'PostgreSQL подключён' : connected === false ? 'Нет подключения' : 'Подключение…'}</span></div></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><span className="breadcrumb">Рабочее пространство <ChevronRight size={15} /> <strong>{nav.find(([key]) => key === view)[2]}</strong></span>
        <ReviewInbox api={api} enabled={connected === true && !loading} onUpdate={refreshEstimate} onOpen={open} />
      </header>
      <main>
        {error && <div className="notice warning" role="alert"><CircleHelp size={20} /><div>{error}</div><button className="icon-btn" onClick={() => setError('')} aria-label="Скрыть ошибку"><X size={18} /></button></div>}
        <Notice result={result} onClose={() => setResult(null)} />
        {loading ? <div className="loading" role="status"><LoaderCircle className="spin" size={25} /> Загружаем данные</div> : document ?
          <Report key={document.id} document={document} model={model} backward={() => go(view)} refresh={(report) => { setDocument(report); reload().catch((issue) => setError(issue.message)); }} saved={saved} /> :
          view === 'sources' ? <Sources onImport={importDocuments} busy={busy} /> :
          <Library key={view} documents={documents} view={view} open={open} onUpload={() => setUpload(true)} busy={busy}
            onDemo={() => importDocuments('/import/demo', { method: 'POST' })} />}
      </main>
    </div>
    {upload && <Upload onImport={importDocuments} onClose={() => setUpload(false)} busy={busy} />}
  </div>;
}

createRoot(window.document.getElementById('root')).render(window.location.pathname === '/implementation-review'
  ? <SpecialistPage api={api} /> : <App />);

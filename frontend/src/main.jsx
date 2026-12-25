import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check,
  CircleHelp, Database, FileText, LoaderCircle,
  Search, Send, UploadCloud, X, Zap,
} from 'lucide-react';
import { inboxId, ReviewInbox, SpecialistPage } from './implementation.jsx';
import { Workflow } from './workflow.jsx';
import { BrandWordmark, DesktopDataMenu, initializeTheme, ThemeSwitch } from './branding.jsx';
import { ProcessDiagrams } from './process-diagrams.jsx';
import { LLMSettings } from './llm-settings.jsx';
import { FindingFeedback } from './finding-feedback.jsx';
import { Clarifications } from './clarifications.jsx';
import { Specification } from './specification.jsx';
import { EffectTracking, EffectsPage } from './effects.jsx';
import { Priorities } from './priorities.jsx';
import { Evals } from './evals.jsx';
import { Portfolio } from './portfolio.jsx';
import { Sources, sourceNames as sources } from './sources.jsx';
import './style.css';
import './theme.css';
import './diagram-theme.css';

const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const activeAnalysisJobs = ['queued', 'running', 'stopping'];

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

function Savings({ documents, open }) {
  const [query, setQuery] = useState('');
  const base = documents.filter((doc) => doc.estimated);
  const shown = base.filter((doc) => doc.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="page-title">
      <div><h1>Экономия</h1><p>Сохранённые оценки по сценариям автоматизации.</p></div>
    </div>
    <section className="surface library">
      <div className="library-head"><div className="library-title"><h2>Документы с расчётами</h2><span className="counter">{base.length}</span></div>
        {base.length > 0 && <label className="search"><Search size={17} /><input placeholder="Найти документ" aria-label="Найти документ" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
      </div>
      {shown.length > 0 ? <div className="table-scroll"><table><thead><tr><th>Документ</th><th>Источник</th><th>Сценарии</th><th>Добавлен</th><th><span className="sr-only">Действие</span></th></tr></thead>
      <tbody>{shown.map((doc) => <tr key={doc.id}><td><button className="file-button" onClick={() => open(doc.id)}><span className="file-icon"><FileText size={18} /></span><span>{doc.name}</span></button></td><td>{sources[doc.source] || doc.source}</td><td><span className={'pill ' + (doc.findings ? 'green' : '')}>{doc.findings}</span></td><td>{dateFormat.format(new Date(doc.created_at))}</td><td><button className="icon-btn" onClick={() => open(doc.id)} aria-label={'Открыть отчёт: ' + doc.name}><ArrowUpRight size={18} /></button></td></tr>)}</tbody></table></div> :
        <div className="empty"><span className="empty-icon"><Zap size={26} /></span>
          <h3>{base.length ? 'Документы не найдены' : 'Расчётов пока нет'}</h3>
          <p>{base.length ? 'Измените запрос.' : 'Откройте отчёт и рассчитайте экономию для выбранного сценария.'}</p>
        </div>}
    </section>
  </>;
}

const fields = [
  ['frequency', 'Операций в месяц', '120', '0.01'],
  ['before', 'Время до, мин', '12', '0.01'],
  ['after', 'Время после, мин', '3', '0.01'],
  ['hourly_cost', 'Стоимость часа, ₽', '800', '0.01'],
  ['monthly_cost', 'Расходы в месяц, ₽', '0', '0.01'],
];

function Calculator({ documentId, finding, saved, review, clarification, onClarificationSaved, onSaved }) {
  const [inputs, setInputs] = useState(saved?.clarification_outdated ? {} : saved?.inputs || {});
  const result = saved;
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [clarificationRevision, setClarificationRevision] = useState(clarification?.revision || saved?.clarification_revision || null);
  const [answersDirty, setAnswersDirty] = useState(false);
  const [answersBusy, setAnswersBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (answersDirty || answersBusy) return;
    setLoading(true); setError('');
    try {
      const current = await api('/documents/' + documentId + '/estimate/' + finding.id, json('PUT', {
        ...Object.fromEntries(fields.map(([name]) => [name, inputs[name]])),
        signature: finding.signature,
        clarification_revision: clarificationRevision,
      }));
      setDraft(false); onSaved(finding.id, current);
    } catch (issue) { setError(issue.message); }
    finally { setLoading(false); }
  }
  return <section className="surface calculator">
    <div className="section-title"><span className="tile-icon blue"><Zap size={19} /></span><div><h2>Потенциальная экономия</h2><p>{finding.title}</p></div></div>
    <Clarifications api={api} documentId={documentId} finding={finding} saved={clarification}
      onBusy={setAnswersBusy}
      onSaved={(row) => { setClarificationRevision(row.revision); setAnswersDirty(false); return onClarificationSaved?.(); }}
      onChanged={() => { setDraft(true); setAnswersDirty(true); setInputs({}); setClarificationRevision(null); }}
      onInputs={(values, revision) => { setInputs(values); setClarificationRevision(revision); setAnswersDirty(false); setDraft(true); }} />
    <h3 className="calculator-input-heading">Проверьте исходные числа</h3>
    {answersDirty && <p className="note">Сначала сохраните изменённые ответы. Затем разберите их с LLM или заново введите числа вручную.</p>}
    <form onSubmit={submit}>
      <div className="field-grid">{fields.map(([name, label, placeholder, step], index) => <label key={name}>{label}<input type="number" step={step} min={index < 2 ? step : '0'} value={inputs[name] ?? ''} required placeholder={placeholder} disabled={loading || answersDirty || answersBusy} onChange={(event) => { setInputs({ ...inputs, [name]: event.target.value }); setDraft(true); }} /></label>)}</div>
      <p className="implementation-cost"><strong>Стоимость внедрения.</strong> {review?.amount != null
        ? format.format(Number(review.amount)) + ' ₽ · оценка специалиста'
        : review ? 'Ожидает оценки специалиста' : 'Появится после оценки специалистом'}</p>
      <button className="button primary" disabled={loading || answersDirty || answersBusy}>{loading ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Подтвердить числа и рассчитать</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
    {result && <div className="calculation-result" aria-live="polite">
      {(draft || result.clarification_outdated) && <p className="small muted">Показан предыдущий расчёт. Ответы или числа изменились — требуется новый расчёт.</p>}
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

function Handoff({ documentId, finding, onClose, onCreated }) {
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
    try {
      setResult(await api(path, json('POST', payload)));
      onCreated(documentId);
    }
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

function Report({ document, initialFinding, model, diagramModel, backward, refresh, saved, onHandoff }) {
  const { id, name, source, report, estimate } = document;
  const reviews = document.implementation_reviews || {};
  const feedback = document.finding_feedback || {};
  const activeFindings = report.findings.filter((item) => feedback[item.id]?.decision !== 'rejected');
  const rejectedFindings = report.findings.filter((item) => feedback[item.id]?.decision === 'rejected');
  const historicalFeedback = (document.feedback_history || []).filter((item) => item.decision === 'rejected' && !report.findings.some((finding) => finding.signature === item.scenario_key));
  const [selected, setSelected] = useState(initialFinding);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 710px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 710px)');
    const watch = () => setMobile(query.matches);
    query.addEventListener('change', watch);
    return () => query.removeEventListener('change', watch);
  }, []);
  const [checking, setChecking] = useState(false);
  const [job, setJob] = useState(null);
  const [jobRefresh, setJobRefresh] = useState(0);
  const seenActiveJob = useRef(null);
  const refreshReport = useRef(refresh);
  refreshReport.current = refresh;
  const [diagramBusy, setDiagramBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [sending, setSending] = useState(null);
  const [specifying, setSpecifying] = useState(null);
  const [effectFor, setEffectFor] = useState(null);
  const finding = activeFindings.find((item) => item.id === selected);
  const jobPath = `/documents/${id}/analysis-job`;
  const analyzing = checking || activeAnalysisJobs.includes(job?.status);
  useEffect(() => {
    let active = true;
    let timer;
    async function poll() {
      try {
        const { job: current } = await api(jobPath);
        if (!active) return;
        setJob(current);
        if (activeAnalysisJobs.includes(current?.status)) {
          seenActiveJob.current = current.id;
          timer = setTimeout(poll, 1200);
        } else if (current?.status === 'complete' && seenActiveJob.current === current.id) {
          seenActiveJob.current = null;
          const updated = await api(`/documents/${id}`);
          if (active) { refreshReport.current(updated); setSelected(null); }
        }
      } catch (failure) { if (active) setIssue(failure.message); }
    }
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [jobPath, id, jobRefresh]);

  async function reanalyze(action = '') {
    setChecking(true); setIssue('');
    try {
      const { job: current } = await api(jobPath + (action ? `/${job.id}/${action}` : ''), { method: 'POST' });
      setJob(current);
      if (activeAnalysisJobs.includes(current?.status)) seenActiveJob.current = current.id;
      setJobRefresh((value) => value + 1);
    }
    catch (error) { setIssue(error.message); }
    finally { setChecking(false); }
  }
  return <>
    <button className="back" onClick={backward}><ArrowLeft size={17} /> Назад к списку</button>
    <div className="page-title report-title"><div><h1>{name}</h1><p>{sources[source]} · {{ llm: 'Смысловой анализ LLM', pending: 'Ожидает проверки LLM', partial: 'Частичный анализ LLM', failed: 'Анализ LLM не завершён' }[report.mode] || 'Предыдущий анализ — требуется проверка LLM'}</p></div>
      {model && <button className="button secondary" onClick={() => reanalyze()} disabled={analyzing || diagramBusy}>{analyzing ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Проверить моделью</button>}</div>
    {job && <div className="analysis-job-status surface" role="status">
      <p>{job.message || ({ queued: 'Проверка в очереди', running: 'Модель проверяет регламент', stopping: 'Остановка после текущего запроса' }[job.status])}
        {job.total != null && <span className="muted small"> · фрагментов {job.completed} из {job.total}</span>}</p>
      {analyzing && <progress aria-label="Прогресс проверки" max={Number(job.total) || 1} value={job.total == null ? undefined : job.completed} />}
      {activeAnalysisJobs.includes(job.status) && <button className="button secondary" disabled={checking || job.status === 'stopping'} onClick={() => reanalyze('stop')}>Остановить</button>}
      {job.status === 'paused' && <button className="button secondary" disabled={checking || !model || diagramBusy} onClick={() => reanalyze('resume')}>Продолжить проверку</button>}
    </div>}
    {issue && <p className="form-error" role="alert">{issue}</p>}
    {document.reanalyze_notice && !checking && !issue && <p className="note" role="status">{document.reanalyze_notice}</p>}
    {report.note && <p className="note">{report.note}</p>}
    {['rules', 'hybrid'].includes(report.mode) && <p className="note">Это ранее сохранённый результат. Для смысловой проверки и оценки полезности автоматизаций выберите LLM во вкладке «ИИ и расходы» и нажмите «Проверить моделью».</p>}
    {report.analysis_version === 2 && <p className="muted small">Проверено {format.format(report.model_examined)} из {format.format(report.examined)} символов · фрагментов {report.chunks_completed} из {report.chunks_total}{report.model_name && ' · ' + report.model_name}{report.feedback_examples_used > 0 && ' · учтено примеров обратной связи: ' + report.feedback_examples_used}</p>}
    {document.visuals?.length > 0 && <details className="report-visuals"><summary>Иллюстрации регламента · {report.visuals_reviewed || 0} из {document.visuals.length} прочитано</summary>
      <p className="muted small">Текст и связи на картинках распознаёт vision-модель. Результат может содержать ошибки — сверяйте его с изображением.</p>
      {document.visuals.map((visual) => {
        const reading = report.visual_reviews?.find((item) => item.id === visual.id);
        return <article key={visual.id}><strong>{visual.label}</strong>{!visual.error && <a href={`/api/documents/${id}/visuals/${visual.id}`} target="_blank" rel="noreferrer">Открыть изображение</a>}
          {reading?.status === 'read' ? <><p>{reading.description}</p><details><summary>Распознанный текст</summary><p className="visual-transcription">{reading.transcription}</p></details>
            {reading.limitations?.map((text, index) => <p className="note" key={index}>{text}</p>)}</> : <p className="note">{visual.error || reading?.error || 'Изображение ещё не прочитано. Запустите проверку моделью.'}</p>}
        </article>;
      })}
    </details>}
    {report.uncertainties?.length > 0 && <details className="report-uncertainties"><summary>Что нужно уточнить в регламенте</summary><ul>{report.uncertainties.map((text, index) => <li key={index}>{text}</li>)}</ul></details>}
    <ProcessDiagrams key={id} documentId={id} report={{ ...report, findings: activeFindings }} model={diagramModel} api={api} refresh={refresh} disabled={analyzing} onBusyChange={setDiagramBusy}
      onFinding={(findingId) => { setSelected(findingId); window.document.getElementById('finding-' + findingId)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} />
    <div className="report-layout">
      <section className="findings"><div className="library-title findings-head"><h2>Сценарии автоматизации</h2><span className="counter">{activeFindings.length}</span></div>
        {activeFindings.length === 0 && <div className="surface empty"><h3>{report.mode === 'llm' ? 'Активных сценариев нет' : 'Проверка LLM ещё не завершена'}</h3><p>{report.mode === 'llm' ? rejectedFindings.length ? 'Предложения исключены пользователем. Их можно вернуть ниже.' : 'LLM не нашла обоснованных возможностей автоматизации. Это не гарантирует отсутствия проблем в процессе.' : 'Здесь появятся предложения после смысловой проверки документа.'}</p></div>}
        {activeFindings.map((item) => <article id={'finding-' + item.id} className={'surface finding ' + (selected === item.id ? 'active' : '')} key={item.id}>
          <div className="finding-head-row"><div className="finding-meta"><span className={'pill ' + (item.kind === 'bottleneck' ? 'amber' : 'green')}>{item.kind === 'bottleneck' ? 'Узкое место' : 'Рутинная операция'}</span>{estimate[item.id] && <span className="saved"><Check size={14} /> Расчёт сохранён</span>}</div>
            <FindingFeedback api={api} documentId={id} finding={item} saved={feedback[item.id]} onSaved={(current) => { setSelected(null); refresh(current); }} /></div>
          <h3>{item.title}</h3>{item.source_kind === 'image' && <p className="finding-visual-source">Распознано по изображению · <a href={`/api/documents/${id}/visuals/${item.visual_id}`} target="_blank" rel="noreferrer">{item.visual_label}</a> · проверьте визуально</p>}
          <blockquote>«{item.excerpt}»</blockquote>
          <p>{item.risk}</p><p><strong>Сценарий.</strong> {item.proposal}</p>
          {item.economic_reason && <div className="finding-business-case"><span className={'pill ' + (item.value_status === 'needs_data' ? 'amber' : 'green')}>{item.value_status === 'needs_data' ? 'Эффект нужно уточнить' : 'Есть основания ожидать пользу'}</span>
            <p><strong>Зачем автоматизировать.</strong> {item.economic_reason}</p>
            <p><strong>Гипотеза времени — требует проверки.</strong> {item.time_assumption}</p>
            {item.questions?.length > 0 && <details><summary>Что уточнить до расчёта</summary><ul>{item.questions.map((question, index) => <li key={index}>{question}</li>)}</ul></details>}
          </div>}
          {reviews[item.id] && <p><strong>Стоимость внедрения.</strong> {reviews[item.id].amount != null
            ? format.format(Number(reviews[item.id].amount)) + ' ₽ · оценка специалиста'
            : 'Ожидает оценки специалиста'}
            {reviews[item.id].note && <span className="review-summary"> · {reviews[item.id].note}</span>}
          </p>}
          <div className="finding-actions">
            <button className="text-button" onClick={() => setSelected(item.id)}>{estimate[item.id] ? 'Открыть расчёт' : 'Оценить экономию'} <ArrowRight size={16} /></button>
            <button className="text-button" onClick={() => setSending(item)}><Send size={16} /> Передать на автоматизацию</button>
            <button className="text-button" onClick={() => setSpecifying(item)}><FileText size={16} /> ТЗ для Codex / Claude</button>
            <button className="text-button" onClick={() => setEffectFor({ signature: item.signature, title: item.title })}><Zap size={16} /> Фактический эффект</button>
          </div>
          {mobile && selected === item.id && <div className="mobile-calculator"><Calculator key={item.id} documentId={id} finding={item} saved={estimate[item.id]} review={reviews[item.id]} clarification={document.clarifications?.[item.id]} onClarificationSaved={() => api('/documents/' + id).then(refresh)} onSaved={saved} /></div>}
        </article>)}
        {rejectedFindings.length > 0 && <details className="surface rejected-findings"><summary>Исключённые сценарии · {rejectedFindings.length}</summary>
          {rejectedFindings.map((item) => <article key={item.id}><h3>{item.title}</h3><p>{feedback[item.id].reason || 'Причина не указана'}</p>
            <FindingFeedback api={api} documentId={id} finding={item} saved={feedback[item.id]} onSaved={refresh} /></article>)}
        </details>}
        {historicalFeedback.length > 0 && <details className="surface rejected-findings"><summary>Отказы из предыдущих анализов · {historicalFeedback.length}</summary>
          {historicalFeedback.map((item) => <article key={item.scenario_key}><h3>{item.snapshot.title}</h3><p>{item.reason || 'Причина не указана'}</p>
            <FindingFeedback api={api} documentId={id} finding={{ ...item.snapshot, signature: item.scenario_key }} saved={item} historical onSaved={refresh} /></article>)}
        </details>}
      </section>
      {!mobile && <aside className="desktop-calculator">{finding ? <Calculator key={finding.id} documentId={id} finding={finding} saved={estimate[finding.id]} review={reviews[finding.id]} clarification={document.clarifications?.[finding.id]} onClarificationSaved={() => api('/documents/' + id).then(refresh)} onSaved={saved} /> : <div className="surface estimate-empty"><span className="tile-icon blue"><Zap size={19} /></span><h2>Потенциальная экономия</h2><p>Выберите сценарий, чтобы рассчитать высвобожденное время и денежный эффект.</p></div>}</aside>}
    </div>
    {sending && <Handoff documentId={id} finding={sending} onClose={() => setSending(null)} onCreated={onHandoff} />}
    {specifying && <Specification Dialog={Modal} api={api} documentId={id} finding={specifying} onClose={() => setSpecifying(null)} />}
    <EffectTracking Dialog={Modal} api={api} document={document} selected={effectFor} onClose={() => setEffectFor(null)} />
  </>;
}

function App() {
  const [view, setView] = useState(() => {
    const requestedView = new URLSearchParams(window.location.search).get('view');
    return ['effects', 'priorities', 'sources', 'evals', 'portfolio', 'llm'].includes(requestedView) ? requestedView : 'library';
  });
  const [documents, setDocuments] = useState([]);
  const [document, setDocument] = useState(null);
  const [initialFinding, setInitialFinding] = useState(null);
  const [loading, setLoading] = useState(true);
  const [upload, setUpload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(null);
  const [model, setModel] = useState(false);
  const [diagramModel, setDiagramModel] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const navigation = useRef(0);
  const navElement = useRef(null);
  const refreshVersion = useRef(0);
  const listVersion = useRef(0);

  async function reload() {
    const version = ++listVersion.current;
    try {
      const [list, status] = await Promise.all([api('/documents'), api('/status')]);
      if (version === listVersion.current) {
        setDocuments(list); setConnected(true); setModel(status.model); setDiagramModel(status.diagram_model);
      }
    } catch (issue) {
      if (version === listVersion.current) {
        setConnected(false);
        throw issue;
      }
    }
  }

  useEffect(() => {
    const requested = Number(new URLSearchParams(window.location.search).get('document'));
    reload().then(() => {
      if (Number.isSafeInteger(requested) && requested > 0) return open(requested);
    }).catch((issue) => setError(issue.message)).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const menu = navElement.current;
    if (!menu) return;
    function showCurrent() {
      const current = menu.querySelector('[aria-current="page"]');
      if (!current || menu.scrollWidth <= menu.clientWidth) return;
      const item = current.getBoundingClientRect();
      const frame = menu.getBoundingClientRect();
      if (item.left < frame.left) menu.scrollLeft += item.left - frame.left - 3;
      else if (item.right > frame.right) menu.scrollLeft += item.right - frame.right + 3;
    }
    showCurrent();
    const observer = new ResizeObserver(showCurrent);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [view]);

  function go(next) {
    navigation.current += 1;
    const url = new URL(window.location.href);
    url.searchParams.delete('document');
    if (['effects', 'priorities', 'sources', 'evals', 'portfolio', 'llm'].includes(next)) url.searchParams.set('view', next);
    else url.searchParams.delete('view');
    window.history.replaceState(null, '', url);
    setView(next); setDocument(null); setLoading(false); setError(''); setResult(null);
    if (next === 'library') reload().catch((issue) => setError(issue.message));
    window.scrollTo(0, 0);
  }

  async function open(id, findingId = null) {
    const active = ++navigation.current;
    setError(''); setResult(null); setLoading(true);
    try {
      const selected = await api('/documents/' + id);
      if (active === navigation.current) {
        const url = new URL(window.location.href);
        url.searchParams.set('document', String(id));
        window.history.replaceState(null, '', url);
        setInitialFinding(findingId); setDocument(selected); window.scrollTo(0, 0);
      }
    } catch (issue) {
      if (active === navigation.current) setError(issue.message);
    } finally { if (active === navigation.current) setLoading(false); }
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

  function reviewsChanged(documentIds) {
    reload().catch((issue) => setError(issue.message));
    if (documentIds.has(document?.id)) refreshEstimate(document.id);
  }

  const nav = [['library', 'В работе'], ['sources', 'Источники'], ['savings', 'Экономия'], ['priorities', 'Приоритеты'], ['effects', 'Фактический эффект'], ['portfolio', 'Карта автоматизации'], ['llm', 'ИИ и расходы'], ['evals', 'Качество ИИ']];
  return <div className="app">
    <header className="topbar">
      <div className="topbar-brand">
        <button className="brand" onClick={() => go('library')} aria-label="Reglatrix, главная"><BrandWordmark /></button>
        <DesktopDataMenu />
      </div>
      <nav ref={navElement} aria-label="Рабочее пространство">{nav.map(([key, label]) => <button key={key} className="nav-item" onClick={() => go(key)} aria-current={key === view ? 'page' : undefined}>{label}</button>)}</nav>
      <div className="topbar-actions">
        <ThemeSwitch />
        <ReviewInbox api={api} enabled={connected === true && !loading} onUpdate={reviewsChanged} onOpen={open} onOpenBudget={() => go('llm')} />
      </div>
    </header>
    <div className="workspace">
      <main>
        {error && <div className="notice warning" role="alert"><CircleHelp size={20} /><div>{error}</div><button className="icon-btn" onClick={() => setError('')} aria-label="Скрыть ошибку"><X size={18} /></button></div>}
        <Notice result={result} onClose={() => setResult(null)} />
        {loading ? <div className="loading" role="status"><LoaderCircle className="spin" size={25} /> Загружаем данные</div> : document ?
          <Report key={document.id} document={document} initialFinding={initialFinding} model={model} diagramModel={diagramModel} backward={() => go(view)} refresh={(report) => { setDocument(active => active?.id === report.id ? report : active); reload().catch((issue) => setError(issue.message)); }} saved={saved} onHandoff={(id) => reviewsChanged(new Set([id]))} /> :
          view === 'llm' ? <LLMSettings api={api} onSaved={() => reload().catch((issue) => setError(issue.message))} /> :
          view === 'evals' ? <Evals api={api} Dialog={Modal} /> :
          view === 'portfolio' ? <Portfolio api={api} documents={documents} reload={reload} open={open} /> :
          view === 'sources' ? <Sources onImport={(data, done) => importDocuments('/import/source', json('POST', data), done)} busy={busy} /> :
          view === 'priorities' ? <Priorities Dialog={Modal} api={api} open={open} /> :
          view === 'effects' ? <EffectsPage Dialog={Modal} api={api} open={open} /> :
          view === 'savings' ? <Savings documents={documents} open={open} /> :
          <Workflow documents={documents} sources={sources} open={open} onUpload={() => setUpload(true)} busy={busy}
            onDemo={() => importDocuments('/import/demo', { method: 'POST' })} />}
        <footer className="storage-status"><Database size={14} />{connected === true ? 'PostgreSQL подключён' : connected === false ? 'Нет подключения к хранилищу' : 'Подключение к хранилищу…'}</footer>
      </main>
    </div>
    {upload && <Upload onImport={importDocuments} onClose={() => setUpload(false)} busy={busy} />}
  </div>;
}

initializeTheme();
createRoot(window.document.getElementById('root')).render(window.location.pathname === '/implementation-review'
  ? <SpecialistPage api={api} /> : <App />);

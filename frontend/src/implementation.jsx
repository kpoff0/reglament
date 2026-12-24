import React, { useEffect, useRef, useState } from 'react';
import { Bell, Check, CircleHelp, LoaderCircle } from 'lucide-react';
import { BrandWordmark } from './branding.jsx';

const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
let browserInbox;

export function inboxId() {
  if (!browserInbox) {
    try {
      browserInbox = localStorage.getItem('reglament-review-inbox') || crypto.randomUUID();
      localStorage.setItem('reglament-review-inbox', browserInbox);
    } catch { browserInbox ||= crypto.randomUUID(); }
  }
  return browserInbox;
}

export function SpecialistPage({ api }) {
  const [token] = useState(() => window.location.hash.slice(1));
  const [review, setReview] = useState(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const headers = { 'X-Implementation-Token': token };
  useEffect(() => {
    api('/implementation-review', { headers }).then(setReview).catch(error => setIssue(error.message));
  }, [token]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setIssue('');
    try {
      setReview(await api('/implementation-review', { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, note }) }));
    } catch (error) { setIssue(error.message); }
    finally { setBusy(false); }
  }

  return <main className="specialist-page">
    <header className="specialist-header">
      <span className="brand"><BrandWordmark /></span>
      <h1>Оценка внедрения</h1>
      {review?.responsible && <p>Ответственный · {review.responsible}</p>}
    </header>
    {issue && <p className="notice warning" role="alert"><CircleHelp size={18} />{issue}</p>}
    {!review && !issue && <div className="loading" role="status"><LoaderCircle size={20} className="spin" /> Загружаем поручение</div>}
    {review && <div className="surface specialist-card">
      <section className="specialist-brief">
        <h2>{review.preview.title}</h2><p className="review-summary">{review.preview.body}</p>
      </section>
      <section className="specialist-entry">
        {review.submitted_at ? <div className="notice success" role="status">
          <Check size={18} /><div><strong>Оценка сохранена · {money.format(review.amount)}</strong>
            {review.note && <p>{review.note}</p>}</div>
        </div> : <form className="handoff-form" onSubmit={submit}>
          <label>Стоимость внедрения, ₽<input type="number" step="0.01" min="0" max="1000000000"
            required value={amount} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></label>
          <label>Комментарий к оценке<textarea maxLength={1500} rows={3} value={note}
            placeholder="Что входит в стоимость" onChange={(event) => setNote(event.target.value)} disabled={busy} /></label>
          <button className="button primary" disabled={busy}>{busy && <LoaderCircle size={17} className="spin" />} Сохранить оценку</button>
        </form>}
      </section>
    </div>}
  </main>;
}

export function ReviewInbox({ api, enabled, onUpdate, onOpen, onOpenBudget }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], push_public_key: null });
  const [notice, setNotice] = useState('');
  const [subscribing, setSubscribing] = useState(false);
  const seen = useRef(new Set());
  const update = useRef(onUpdate);
  update.current = onUpdate;
  const headers = { 'X-Reglament-Inbox': inboxId() };

  async function refresh(active) {
    const inbox = await api('/review-notifications', { headers });
    if (!active()) return;
    const changedDocuments = new Set();
    for (const item of inbox.items) {
      if (!seen.current.has(item.handoff_id) && !item.read_at) changedDocuments.add(item.document_id);
      seen.current.add(item.handoff_id);
    }
    if (changedDocuments.size) update.current(changedDocuments);
    setData(inbox);
  }

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let pending = false;
    function poll() {
      if (pending) return;
      pending = true;
      refresh(() => active).catch(() => {}).finally(() => { pending = false; });
    }
    poll();
    const timer = setInterval(poll, 8000);
    return () => { active = false; clearInterval(timer); };
  }, [enabled]);

  async function markRead() {
    try {
      await api('/review-notifications/read', { method: 'PUT', headers });
      await refresh(() => true);
    } catch (error) { setNotice(error.message); }
  }

  async function subscribe() {
    setSubscribing(true); setNotice('');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Пуши можно разрешить в настройках браузера.');
      await navigator.serviceWorker.register('/review-worker.js');
      const worker = await navigator.serviceWorker.ready;
      const subscription = await worker.pushManager.getSubscription() ||
        await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: data.push_public_key });
      await api('/review-notifications/subscription', { method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription.toJSON()) });
      setNotice('Браузерные пуши включены.');
    } catch (error) { setNotice(error.message); }
    finally { setSubscribing(false); }
  }

  const unread = data.items.filter(item => !item.read_at).length;
  const budgetAlert = data.llm_budget_alert;
  const badge = unread + Number(Boolean(budgetAlert));
  const inboxLabel = ['Уведомления', unread ? 'непрочитанных: ' + unread : '',
    budgetAlert ? 'превышен лимит расходов ИИ' : ''].filter(Boolean).join(', ');
  const canPush = data.push_public_key && window.isSecureContext && 'Notification' in window
    && 'serviceWorker' in navigator && 'PushManager' in window;
  return <div className="review-inbox">
    <button className="inbox-button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={inboxLabel}>
      <Bell size={17} /><span className="inbox-label">Уведомления</span>{badge > 0 && <span className="counter">{badge}</span>}
    </button>
    <span className="sr-only" role="status">{budgetAlert ? 'Превышен лимит расходов ИИ за 24 часа.' : ''}</span>
    {open && <section className="surface review-inbox-panel" aria-label="Уведомления приложения">
      <div className="review-inbox-head">
        {canPush && <button className="text-button" onClick={subscribe} disabled={subscribing}>Включить пуши</button>}
        {unread > 0 && <button className="text-button" onClick={markRead}>Отметить прочитанными</button>}
      </div>
      {notice && <p className="small" role="status">{notice}</p>}
      {budgetAlert && <button className="review-inbox-item llm-budget-alert" onClick={() => { setOpen(false); onOpenBudget(); }}>
        <strong>Превышен лимит расходов ИИ за 24 часа</strong><span>Открыть мониторинг расходов</span>
      </button>}
      {!budgetAlert && !data.items.length && <p className="small muted">Новых оценок пока нет.</p>}
      {data.items.map(item => <button className={'review-inbox-item ' + (!item.read_at ? 'unread' : '')} key={item.handoff_id}
        onClick={() => { setOpen(false); onOpen(item.document_id); }}>
        <strong>{item.title}</strong><span>Оценка готова · {money.format(item.amount)}</span>
        <small>{time.format(new Date(item.submitted_at))}</small>
      </button>)}
    </section>}
  </div>;
}

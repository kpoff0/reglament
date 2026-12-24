import React, { useState } from 'react';
import { LoaderCircle, RotateCcw, ThumbsDown } from 'lucide-react';

export function FindingFeedback({ api, documentId, finding, saved, onSaved, historical = false }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(saved?.reason || '');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const rejected = saved?.decision === 'rejected';
  async function send(decision, explanation = reason) {
    setBusy(true); setIssue('');
    try {
      const current = historical ? await api(`/documents/${documentId}/feedback/${finding.signature}/restore`, { method: 'PUT' }) : await api(`/documents/${documentId}/findings/${finding.id}/feedback`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: finding.signature, decision, reason: explanation.trim() }),
      });
      setOpen(false); onSaved(current);
    } catch (failure) { setIssue(failure.message); }
    finally { setBusy(false); }
  }
  return <div className="finding-feedback">
    {rejected ? <button className="text-button" onClick={() => send('accepted')} disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />} {historical ? 'Больше не учитывать этот отказ' : 'Вернуть в работу'}</button>
      : <button className="finding-feedback-trigger" onClick={() => setOpen(!open)} aria-expanded={open} disabled={busy}><ThumbsDown size={14} /> Не нужно</button>}
    {open && <form className="feedback-form" onSubmit={(event) => { event.preventDefault(); send('rejected'); }}>
      <label>Почему автоматизация здесь не нужна?<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1500} rows={3}
        placeholder="Например: операция выполняется раз в год; цена внедрения не окупится" /></label>
      <p className="muted small">Без причины сценарий только скрывается и не передаётся LLM как пример. Для будущих анализов полезно конкретное пояснение, а не просто «не нужно».</p>
      <div className="feedback-actions"><button type="button" className="text-button" onClick={() => setOpen(false)} disabled={busy}>Отмена</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => send('rejected', '')}>Исключить без причины</button>
        <button className="button primary" disabled={busy || !reason.trim()}>{busy && <LoaderCircle size={14} className="spin" />} Исключить с пояснением</button></div>
    </form>}
    {issue && <p className="form-error" role="alert">{issue}</p>}
  </div>;
}

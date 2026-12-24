import React, { useState } from 'react';
import { LoaderCircle } from 'lucide-react';

const labels = { frequency: 'Операций в месяц', before: 'Время до, мин', after: 'Время после, мин', hourly_cost: 'Стоимость часа, ₽', monthly_cost: 'Расходы в месяц, ₽' };

export function Clarifications({ api, documentId, finding, saved, onInputs, onChanged, onSaved }) {
  const [answers, setAnswers] = useState(() => {
    const stored = saved?.answers || [];
    return [...new Set([...(finding.questions || []), ...stored.map((item) => item.question), ...(saved?.proposal?.missing_information || [])])].slice(0, 16)
      .map((question) => ({ question, answer: stored.find((item) => item.question === question)?.answer || '' }));
  });
  const [context, setContext] = useState(saved?.context || '');
  const [proposal, setProposal] = useState(saved?.proposal || null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  function changed() { setNotice('Ответы изменены — сохраните или разберите их заново.'); setProposal(null); onChanged(); }
  async function submit(analyze) {
    setBusy(true); setError(''); setNotice('');
    try {
      const row = await api(`/documents/${documentId}/findings/${finding.id}/clarifications${analyze ? '/analyze' : ''}`, {
        method: analyze ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: finding.signature, answers, context }),
      });
      setProposal(row.proposal);
      setNotice(analyze ? 'LLM подготовила исходные данные. Проверьте числа ниже перед расчётом.' : 'Ответы сохранены.');
      if (analyze && row.proposal) {
        onInputs(row.proposal.inputs, row.revision);
        setAnswers((previous) => [...previous, ...row.proposal.missing_information.filter((question) => !previous.some((item) => item.question === question)).map((question) => ({ question, answer: '' }))].slice(0, 16));
      }
      await onSaved?.();
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  return <details className="clarification-form" open>
    <summary>Ответы на вопросы и данные для расчёта</summary>
    <p className="muted small">Уточните вопросы сценария. Ниже можно дополнить частоту, трудозатраты до и после, ставку и расходы. LLM предложит числа, расчёт выполнит приложение после вашей проверки.</p>
    {answers.map((item, index) => <label key={item.question}>{item.question}<textarea rows={2} maxLength={1500} value={item.answer} disabled={busy}
      onChange={(event) => { setAnswers((previous) => previous.map((answer, position) => position === index ? { ...answer, answer: event.target.value } : answer)); changed(); }} /></label>)}
    <label>Дополнительные данные<textarea rows={3} maxLength={4000} value={context} disabled={busy}
      placeholder="Например: 4 отчёта в месяц; до — 90 минут, после — 10 минут; час — 900 ₽; поддержка — 500 ₽ в месяц"
      onChange={(event) => { setContext(event.target.value); changed(); }} /></label>
    <div className="clarification-actions"><button type="button" className="button secondary" onClick={() => submit(false)} disabled={busy}>Сохранить ответы</button>
      <button type="button" className="button primary" onClick={() => submit(true)} disabled={busy}>{busy && <LoaderCircle size={15} className="spin" />} Разобрать ответы с LLM</button></div>
    {notice && <p className="muted small" role="status">{notice}</p>}{error && <p className="form-error" role="alert">{error}</p>}
    {proposal && <div className="clarification-proposal"><p>{proposal.summary}</p>
      <details><summary>Откуда взяты предложенные числа</summary>{Object.entries(proposal.values).map(([name, value]) => <div key={name}><strong>{labels[name]}: {value.value ?? 'не указано'}</strong>
        <p>{value.basis}</p>{value.evidence && <blockquote>{value.evidence}</blockquote>}</div>)}</details>
      {proposal.missing_information.length > 0 && <p className="note">{Object.values(proposal.values).some((value) => value.value == null)
        ? 'Не все числа для расчёта получены. Дополните ответы выше или заполните недостающие значения вручную. Нулевые расходы и время после автоматизации требуют явного подтверждения.'
        : 'Числа для предварительного расчёта заполнены, но есть дополнительные уточнения к сценарию. Проверьте вопросы и значения. Для окупаемости нужна отдельная оценка внедрения специалистом.'}</p>}
    </div>}
  </details>;
}

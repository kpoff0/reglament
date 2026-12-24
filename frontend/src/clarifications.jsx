import React, { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { clarificationQuestions } from './clarification-questions.js';

const labels = { frequency: 'Операций в месяц', before: 'Время до, мин', after: 'Время после, мин', hourly_cost: 'Стоимость часа, ₽', monthly_cost: 'Расходы в месяц, ₽' };

export function Clarifications({ api, documentId, finding, saved, onInputs, onChanged, onSaved, onBusy }) {
  const [answers, setAnswers] = useState(() => clarificationQuestions(finding.questions || [], saved?.answers || [], saved?.proposal?.missing_information || []));
  const [context, setContext] = useState(saved?.context || '');
  const [proposal, setProposal] = useState(saved?.proposal || null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  function changed() { setNotice('Ответы изменены — сохраните или разберите их заново.'); setProposal(null); onChanged(); }
  async function submit(analyze) {
    setBusy(true); onBusy?.(true); setError(''); setNotice('');
    try {
      const row = await api(`/documents/${documentId}/findings/${finding.id}/clarifications${analyze ? '/analyze' : ''}`, {
        method: analyze ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: finding.signature, answers, context }),
      });
      setProposal(row.proposal);
      setNotice(analyze ? 'LLM подготовила исходные данные. Проверьте числа ниже перед расчётом.' : 'Ответы сохранены.');
      if (analyze && row.proposal) {
        onInputs(row.proposal.inputs, row.revision);
        setAnswers((previous) => clarificationQuestions(finding.questions || [], previous, row.proposal.missing_information));
      }
      await onSaved?.(row);
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); onBusy?.(false); }
  }
  return <details className="clarification-form" open>
    <summary>Ответы на вопросы и данные для расчёта</summary>
    <p className="muted small">Уточните вопросы сценария. Ниже можно дополнить частоту, трудозатраты до и после, ставку и расходы. LLM предложит числа, расчёт выполнит приложение после вашей проверки.</p>
    <div className="clarification-questions">{answers.map((item, index) => <label className="clarification-question" key={item.question}><span className="clarification-label"><span className="question-number" aria-hidden="true">{index + 1}</span>{item.question}</span><textarea rows={3} placeholder="Ваш ответ или что пока неизвестно…" maxLength={1500} value={item.answer} disabled={busy}
      onChange={(event) => { setAnswers((previous) => previous.map((answer, position) => position === index ? { ...answer, answer: event.target.value } : answer)); changed(); }} /></label>)}</div>
    <label className="clarification-context"><span className="clarification-label">Дополнительные данные</span><textarea rows={4} maxLength={4000} value={context} disabled={busy}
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

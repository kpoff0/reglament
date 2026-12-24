import React, { useEffect, useState } from 'react';
import { Copy, Download, FileText, LoaderCircle } from 'lucide-react';

const complexity = { low: 'Низкая', medium: 'Средняя', high: 'Высокая', unknown: 'Требует уточнения' };
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });

function TechnologyChoice({ brief, monthlyCost }) {
  const choice = brief.technology_choice;
  return <section className="specification-technology" aria-labelledby="technology-choice-heading">
    <h3 id="technology-choice-heading">Выбор технологии реализации</h3>
    <p><strong>{choice.tool}</strong> · {choice.rationale}</p>
    <p><strong>Сложность разработки: {complexity[choice.complexity]}</strong> · {choice.complexity_reason}</p>
    <p><strong>Поддержка:</strong> {choice.support_notes}</p>
    {choice.support_effort && <p>Оценка модели: {choice.support_effort.hours_low}–{choice.support_effort.hours_high} ч/мес.</p>}
    <p>{monthlyCost == null ? 'Для оценки расходов нужен подтверждённый расчёт с затратами на поддержку.'
      : `Ориентир на поддержку: ${rubles.format(Number(monthlyCost))}/мес из подтверждённого расчёта.`}</p>
    <details><summary>Альтернативы и необходимые интеграции</summary>
      <ul>{choice.alternatives.map((item) => <li key={item.tool}>
        <strong>{item.tool}</strong><br />Преимущества: {item.advantages}<br />Недостатки: {item.disadvantages}
      </li>)}</ul>
      {brief.integrations.length > 0 && <ul>{brief.integrations.map((item, index) => <li key={index}>
        <strong>{item.system}</strong> · {item.purpose}<br />{item.api_status === 'unknown' ? 'API и доступ требуют проверки. ' : 'API указан в источнике. '}
        {item.contract_to_verify}
      </li>)}</ul>}
    </details>
  </section>;
}

export function Specification({ Dialog, api, documentId, finding, onClose }) {
  const [artifact, setArtifact] = useState(null);
  const [target, setTarget] = useState('codex');
  const [notes, setNotes] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [history, setHistory] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [comparing, setComparing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const route = `/documents/${documentId}/findings/${finding.id}/specification`;
  useEffect(() => {
    let active = true;
    api(route + '?signature=' + finding.signature).then((value) => {
      if (!active) return;
      setArtifact(value.specification); setWarnings(value.warnings); setHistory(value.history || []);
      if (value.specification) { setTarget(value.specification.target); setNotes(value.specification.notes); }
    }).catch((issue) => { if (active) setError(issue.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [route, finding.signature]);
  const changed = artifact && (target !== artifact.target || notes.trim() !== artifact.notes);
  const locked = busy || exporting || comparing;
  const canExport = artifact && !artifact.outdated && !changed && !locked;
  async function generate() {
    setBusy(true); setError(''); setNotice('');
    try {
      const value = await api(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: finding.signature, target, notes, expected_revision: artifact?.revision || null }) });
      setArtifact(value.specification); setWarnings(value.warnings); setNotes(value.specification.notes); setHistory(value.history || []);
      setNotice('ТЗ сохранено. Проверьте требования, допущения и открытые вопросы перед передачей агенту.');
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  async function exportBrief(action) {
    setExporting(true); setError(''); setNotice('');
    try {
      const current = await api(route + '?signature=' + finding.signature);
      const latest = current.specification;
      setArtifact(latest); setWarnings(current.warnings); setHistory(current.history || []);
      if (!latest || latest.outdated) throw new Error('Исходные данные изменились. Сформируйте ТЗ заново перед передачей агенту.');
      if (latest.revision !== artifact.revision) {
        setTarget(latest.target); setNotes(latest.notes);
        throw new Error('ТЗ обновлено в другом окне. Проверьте новую версию ниже и повторите экспорт.');
      }
      if (action === 'copy') {
        try { await navigator.clipboard.writeText(latest.markdown); }
        catch { throw new Error('Не удалось скопировать. Скачайте Markdown или выделите текст в поле ниже.'); }
        setNotice('ТЗ скопировано. Вставьте его в задачу Codex или Claude Code.');
      } else {
        download(latest);
        setNotice('Markdown скачан. Передайте файл агенту вместе с доступом к целевому репозиторию.');
      }
    } catch (issue) { setError(issue.message); }
    finally { setExporting(false); }
  }
  async function compare(revision) {
    setComparison(null); setError('');
    if (!revision) return;
    setComparing(true);
    try { setComparison(await api(`${route}/history/${revision}?signature=${finding.signature}`)); }
    catch (issue) { setError(issue.message); }
    finally { setComparing(false); }
  }
  function download(current) {
    const url = URL.createObjectURL(new Blob([current.markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `TZ-${documentId}-${finding.id}-${current.target}.md`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <Dialog title="ТЗ для Codex / Claude" onClose={onClose} busy={locked}>
    <div className="specification-editor">
      <p className="specification-scenario"><FileText size={17} />{finding.title}</p>
      <p className="muted small">LLM подготовит и проверит черновик по этому сценарию, сохранённым ответам и актуальному расчёту. ТЗ можно передать агенту вручную после вашей проверки.</p>
      {loading ? <p className="loading" role="status">Загрузка сохранённого ТЗ…</p> : <>
        <div className="specification-settings">
          <label>Для какого агента<select value={target} onChange={(event) => setTarget(event.target.value)} disabled={locked}>
            <option value="codex">Codex</option><option value="claude">Claude Code</option>
          </select></label>
          <label>Дополнения к ТЗ <span className="muted">· необязательно</span><textarea rows={3} maxLength={4000} value={notes} disabled={locked}
            placeholder="Например: использовать текущий Python-проект, запускать локально; API учётной системы ещё нужно уточнить…"
            onChange={(event) => setNotes(event.target.value)} /></label>
          <p className="muted small">Согласованные числовые критерии укажите здесь явно. Если пороги не заданы, приёмка будет описана по ожидаемым результатам без выдуманных процентов и SLA.</p>
        </div>
        {warnings.length > 0 && <details className="specification-warnings"><summary>Что требует уточнения · {warnings.length}</summary><ul>{warnings.map((item) => <li key={item}>{item}</li>)}</ul></details>}
        <button className="button primary" onClick={generate} disabled={locked}>{busy ? <LoaderCircle size={17} className="spin" /> : <FileText size={17} />}{busy ? 'Составляем ТЗ…' : artifact ? 'Сформировать ТЗ заново' : 'Сформировать ТЗ'}</button>
        {artifact?.outdated && <p className="note" role="status">Исходные данные изменились. Ниже показано прежнее ТЗ; сформируйте его заново перед передачей агенту.</p>}
        {changed && <p className="note">Параметры изменены. Сформируйте ТЗ заново, чтобы применить их.</p>}
        {artifact && <section className="specification-result">
          <div className="specification-toolbar"><div><strong>Черновик для {artifact.target === 'claude' ? 'Claude Code' : 'Codex'}</strong>
            <p className="muted small">{new Date(artifact.generated_at).toLocaleString('ru-RU')} · {artifact.model}</p></div>
            <div className="specification-export"><button className="button secondary" onClick={() => exportBrief('copy')} disabled={!canExport}><Copy size={15} /> Скопировать ТЗ</button>
              <button className="button secondary" onClick={() => exportBrief('download')} disabled={!canExport}><Download size={15} /> Скачать .md</button></div>
          </div>
          {artifact.brief?.technology_choice && <TechnologyChoice brief={artifact.brief} monthlyCost={artifact.support_monthly_cost} />}
          <label className="sr-only" htmlFor="specification-markdown">Текст технического задания</label>
          <textarea id="specification-markdown" className="specification-markdown" readOnly value={artifact.markdown} spellCheck={false} />
          {history.length > 1 && <details className="specification-history"><summary>История версий · {history.length}</summary>
            <label>Сравнить с текущим ТЗ<select value={comparison?.revision || ''} disabled={locked} onChange={(event) => compare(event.target.value)}>
              <option value="">Выберите версию</option>{history.filter((version) => version.revision !== artifact.revision).map((version) =>
                <option key={version.revision} value={version.revision}>{new Date(version.generated_at).toLocaleString('ru-RU')} · {version.target === 'claude' ? 'Claude Code' : 'Codex'} · {version.model}</option>)}
            </select></label>
            {comparing && <p className="loading">Загружаем версию…</p>}
            {comparison && <div className="specification-comparison"><label>Выбранная версия<textarea className="specification-markdown" value={comparison.markdown} readOnly /></label>
              <label>Текущая версия<textarea className="specification-markdown" value={artifact.markdown} readOnly /></label></div>}
          </details>}
        </section>}
      </>}
      {notice && <p className="notice success" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}

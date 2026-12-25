import React, { useState } from 'react';
import { ArrowUpRight, CloudUpload, FileText, GitBranch, ListFilter, Plus, Search, SlidersHorizontal, UserRound } from 'lucide-react';

const stages = [
  ['review', 'Нужно разобрать', 'Новые отчёты появятся здесь после загрузки.'],
  ['pending', 'У специалиста', 'Здесь появятся поручения в ожидании оценки.'],
  ['assessed', 'Оценка готова', 'Здесь появятся регламенты с оценкой внедрения.'],
];
const numbers = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const plurals = new Intl.PluralRules('ru-RU');
const dates = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });

function counted(value, words) {
  return numbers.format(value) + ' ' + words[plurals.select(value)];
}

const documentWords = { one: 'документ', few: 'документа', many: 'документов' };
const scenarioWords = { one: 'сценарий', few: 'сценария', many: 'сценариев' };
const bottleneckWords = { one: 'узкое место', few: 'узких места', many: 'узких мест' };

function WorkflowCard({ doc, source, onOpen }) {
  const review = doc.board_review;
  const effect = review?.effect;
  const responsible = review?.responsible?.trim();
  const initials = responsible?.split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('ru-RU');

  return <article className="workflow-card">
    <span className="workflow-source">{source}</span>
    <span className="workflow-analysis-state">{{ llm: 'Проверено LLM', pending: 'Ожидает LLM', partial: 'Проверено частично', failed: 'LLM не завершила анализ' }[doc.mode] || 'Требуется проверка LLM'}</span>
    <h3><button onClick={() => onOpen(doc.id, review?.finding_id)}>
      <span>{doc.name}</span><ArrowUpRight size={17} aria-hidden="true" />
    </button></h3>
    <p>{counted(doc.findings, scenarioWords)} · {counted(doc.bottlenecks, bottleneckWords)}</p>
    {review?.status === 'assessed' ? <div className="workflow-effect">
      <p className="workflow-scenario">{review.title}</p>
      {effect ? <dl>
        <div><dt>Чистый эффект в месяц</dt><dd>{numbers.format(effect.net)} ₽</dd></div>
        <div><dt>Окупаемость</dt><dd>{effect.payback == null ? 'Нет' : numbers.format(effect.payback) + ' мес.'}</dd></div>
      </dl> : <p><strong>{numbers.format(Number(review.amount))} ₽</strong> за внедрение · расчёт экономии ещё не сохранён</p>}
    </div> : <footer className="workflow-card-foot">
      {review ? <>
        <span className="workflow-avatar" aria-hidden="true">{initials || <UserRound size={13} />}</span>
        <span>{responsible || 'Ответственный не указан'}</span>
      </> : <time dateTime={doc.created_at}>{dates.format(new Date(doc.created_at))}</time>}
    </footer>}
  </article>;
}

export function Workflow({ documents, sources, open, onUpload, onDemo, busy }) {
  const [query, setQuery] = useState('');
  const [bottlenecksOnly, setBottlenecksOnly] = useState(false);
  const words = query.trim().toLocaleLowerCase('ru-RU');
  const visible = documents.filter((doc) =>
    doc.name.toLocaleLowerCase('ru-RU').includes(words) && (!bottlenecksOnly || doc.bottlenecks > 0));
  const scenarios = visible.reduce((total, doc) => total + doc.findings, 0);
  const bottlenecks = visible.reduce((total, doc) => total + doc.bottlenecks, 0);
  const filtered = Boolean(words || bottlenecksOnly);

  return <>
    <div className="page-title workflow-title">
      <div><h1>Путь к автоматизации</h1><p>От анализа регламента до оценки внедрения</p></div>
      <button className="button primary" onClick={onUpload} disabled={busy}><Plus size={19} /> Загрузить документы</button>
    </div>
    {documents.length === 0 ? <section className="surface empty workflow-empty">
      <span className="empty-icon"><CloudUpload size={30} aria-hidden="true" /></span>
      <h2>Документов пока нет</h2>
      <p>Загрузите файл или архив. После анализа регламент появится на доске.</p>
      <button className="button secondary" onClick={onDemo} disabled={busy}>Добавить пример</button>
    </section> : <>
      <dl className="workflow-metrics" aria-label="Сводка по регламентам">
        <div className="surface"><dt><FileText size={16} aria-hidden="true" /> Документы</dt><dd>{numbers.format(visible.length)}</dd></div>
        <div className="surface"><dt><GitBranch size={16} aria-hidden="true" /> Сценарии автоматизации</dt><dd>{numbers.format(scenarios)}</dd></div>
        <div className="surface"><dt><ListFilter size={16} aria-hidden="true" /> Узкие места</dt><dd>{numbers.format(bottlenecks)}</dd></div>
      </dl>
      <div className="workflow-tools">
        <div className="filters">
          <label className="search"><Search size={16} /><input type="search" aria-label="Найти по названию" placeholder="Найти по названию" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <label className="filter"><SlidersHorizontal size={15} /><select aria-label="Фильтр документов" value={bottlenecksOnly ? 'bottlenecks' : 'all'} onChange={(event) => setBottlenecksOnly(event.target.value === 'bottlenecks')}>
            <option value="all">Все документы</option><option value="bottlenecks">С узкими местами</option>
          </select></label>
        </div>
      </div>
      {visible.length ? <div className="workflow-board">
        {stages.map(([id, title, empty]) => {
          const lane = visible.filter((doc) => (doc.board_review?.status ?? 'review') === id);
          return <section className={'workflow-lane ' + id} key={id} aria-labelledby={'stage-' + id}>
            <header><h2 id={'stage-' + id}>{title}</h2><span aria-label={counted(lane.length, documentWords)}>{lane.length}</span></header>
            <div className="workflow-lane-content">
              {lane.length ? lane.map((doc) => <WorkflowCard key={doc.id} doc={doc} source={sources[doc.source] || doc.source} onOpen={open} />) :
                <p className="workflow-lane-empty">{filtered ? 'Нет подходящих документов на этом этапе.' : empty}</p>}
            </div>
          </section>;
        })}
      </div> : <section className="surface empty"><h2>Документы не найдены</h2><p>Попробуйте изменить запрос или фильтр.</p></section>}
    </>}
  </>;
}

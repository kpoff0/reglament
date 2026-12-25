import { createServer } from 'node:http';
import { once } from 'node:events';

export const documentName = 'Учебный регламент обработки заявок.txt';
export const excerpt = 'Координатор вручную переносит номер заявки и код материала из письма в журнал.';
const handoff = 'Инженер принимает проверенную заявку в работу.';
export const documentText = `Учебный регламент обработки заявок\n\n${excerpt}\nНеоднозначные заявки проверяет координатор.\n${handoff}`;
export const scenario = 'Перенос заявок из писем в журнал';
export const question = 'Сколько заявок поступает за месяц?';
export const answer = '180 заявок в месяц';
export const details = 'До автоматизации 8 минут, после 2 минуты. Стоимость часа 700 ₽. Поддержка 2600 ₽ в месяц.';
export const briefingTitle = 'Перенос заявок в журнал учёта';

const provided = (value, evidence, basis) => ({ value, evidence, basis, status: 'provided' });
const completions = {
  ModelFindings: {
    findings: [{
      kind: 'routine', title: scenario, excerpt,
      risk: 'Повторный ввод занимает время и создаёт риск опечаток.',
      proposal: 'Передавать поля из писем в журнал, оставляя неоднозначные заявки на проверке.',
      value_status: 'potential', economic_reason: 'Сокращается время повторного ввода по каждой типовой заявке.',
      time_assumption: 'Длительность до и после внедрения нужно подтвердить.', questions: [question],
    }],
  },
  Proposal: {
    values: {
      frequency: provided(180, answer, 'Количество заявок за месяц.'),
      before: provided(8, '8 минут', 'Время до автоматизации на заявку.'),
      after: provided(2, '2 минуты', 'Время после автоматизации на заявку.'),
      hourly_cost: provided(700, '700 ₽', 'Стоимость рабочего часа.'),
      monthly_cost: provided(2600, '2600 ₽ в месяц', 'Расходы на поддержку.'),
    },
    missing_information: [],
    summary: 'Исходные данные для расчёта взяты из ответов координатора.',
  },
  Brief: {
    title: briefingTitle, goal: 'Сократить ручной перенос типовых заявок в журнал учёта.',
    in_scope: ['Приём и разбор полученных заявок, валидация полей и запись в журнал.'],
    out_of_scope: ['Изменение работы отдела, который отправляет заявки.'],
    requirements: [{ description: 'Проверять номер заявки и код материала до записи.',
      acceptance: 'Заявка без обязательного поля остаётся на ручной проверке.' }],
    technology_choice: {
      tool: 'n8n', rationale: 'Поля заявки и ветку ручной проверки можно описать одним workflow.',
      complexity: 'medium', complexity_reason: 'Нужны входной адаптер и контроль дублей.',
      support_effort: { hours_low: 1, hours_high: 3 }, support_notes: 'Следить за сбоями и актуальностью доступа.',
      alternatives: [{ tool: 'Python', advantages: 'Гибкая обработка исключений.', disadvantages: 'Самостоятельное сопровождение сервиса.' }],
    },
    suggested_stack: [],
    integrations: [{ system: 'Источник писем с заявками', purpose: 'Передача исходного письма обработчику.',
      contract_to_verify: 'Согласовать способ передачи, формат и идентификатор письма.', api_status: 'unknown', evidence: '' }],
    data_flow: [{ stage: 'intake', description: 'Принять письмо и извлечь поля.' },
      { stage: 'validation', description: 'Проверить поля перед записью.' },
      { stage: 'valid', description: 'Записать валидную заявку в журнал.' },
      { stage: 'exception', description: 'Передать заявку на ручную проверку без записи.' }],
    implementation_steps: ['Согласовать и подключить входной адаптер до разработки парсера.', 'Реализовать проверки и запись.'],
    tests: ['Заявка без кода материала остаётся в очереди исключений.'],
    risks: [], assumptions: [], open_questions: ['Как передавать исходное письмо обработчику?'],
  },
  QualityReview: { issues: [] },
  ModelProcess: { steps: [
    { title: 'Внести поля в журнал', actor: 'Координатор', excerpt },
    { title: 'Принять заявку в работу', actor: 'Инженер', excerpt: handoff },
  ] },
  Graph: diagram,
};

function diagram(messages) {
  const { variant, default_flow: flow } = JSON.parse(messages[1].content);
  if (variant === 'as-is') return flow;
  const actor = 'LLM (проект)';
  const source = flow.nodes[1];
  Object.assign(source, { title: 'Внести поля в журнал', actor: 'Координатор' });
  flow.nodes.splice(2, 0,
    { id: 'review', title: 'Проверка LLM: номер заявки и код', actor, kind: 'task' },
    { id: 'decision', title: 'Оба поля заполнены?', actor, kind: 'decision' });
  const repaired = messages.some((message) => message.content.includes('"validation_error"'));
  flow.edges.splice(1, 1,
    { source: source.id, target: 'review' },
    { source: 'review', target: 'decision' },
    { source: 'decision', target: repaired ? source.id : 'step-2', label: 'Нужна доработка' },
    { source: 'decision', target: 'step-2', label: 'Проверка пройдена' });
  return flow;
}

export async function startModel() {
  const calls = [];
  let nextFailure = 0;
  function json(response, value, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  }
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET') {
        const catalog = {
          '/models/user': [{ id: 'reglatrix-e2e', name: 'Тестовая модель' }],
          '/key': { usage: 0.015, limit_remaining: 5 },
          '/credits': { total_credits: 5, total_usage: 0.015 },
        };
        if (Object.hasOwn(catalog, request.url)) return json(response, { data: catalog[request.url] });
      }
      const router = request.url === '/chat/completions';
      if (request.method !== 'POST' || (!router && request.url !== '/api/chat')) {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const format = router ? JSON.parse(body.messages[0].content.split('Верни только JSON по схеме: ')[1]) : body.format;
      const model = body.model;
      if (model !== 'reglatrix-e2e' || !Object.hasOwn(completions, format?.title)) {
        response.writeHead(422).end('Unexpected test model request');
        return;
      }
      calls.push(format.title);
      if (nextFailure) {
        const status = nextFailure;
        nextFailure = 0;
        return json(response, { error: { message: 'synthetic-private-provider-response' } }, status);
      }
      const completion = completions[format.title];
      const content = JSON.stringify(typeof completion === 'function' ? completion(body.messages) : completion);
      if (router) return json(response, {
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 80, cost: 0.015 },
      });
      json(response, {
        message: { role: 'assistant', content },
        prompt_eval_count: 100, eval_count: 80, done: true,
      });
    } catch {
      response.writeHead(400).end('Invalid test model request');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`, calls,
    failNext(status) { nextFailure = status; },
    async stop() { server.close(); await once(server, 'close'); },
  };
}

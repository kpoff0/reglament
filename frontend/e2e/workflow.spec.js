import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './app.js';
import { answer, briefingTitle, details, documentName, documentText, excerpt, question, scenario } from './model.js';

const rubles = /10\s000\s₽/;
const notes = 'Запускать локально. Контракт передачи писем согласовать до интеграции.';

async function screenshot(page, name) {
  const directory = process.env.REGLATRIX_E2E_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, name + '.jpg'), quality: 90, animations: 'disabled' });
}

test('загрузка регламента, расчёт и ТЗ сохраняются после перезапуска приложения', async ({ app, page }) => {
  await test.step('Загрузить регламент и открыть отчёт с исходной цитатой', async () => {
    await page.goto(app.url);
    await expect(page.getByRole('heading', { name: 'Документов пока нет' })).toBeVisible();
    await page.getByRole('button', { name: 'Загрузить документы', exact: true }).click();
    const upload = page.getByRole('dialog', { name: 'Загрузить документы' });
    await upload.locator('input[type="file"]').setInputFiles({
      name: documentName, mimeType: 'text/plain', buffer: Buffer.from(documentText),
    });
    await upload.getByRole('button', { name: 'Загрузить и проверить' }).click();
    await expect(upload).toBeHidden();
    await expect(page.getByText('Проверено LLM', { exact: true })).toBeVisible();
    await screenshot(page, '00-workflow');
    await page.getByRole('button', { name: documentName, exact: true }).click();
    await expect(page.getByRole('heading', { name: scenario, exact: true })).toBeVisible();
    await expect(page.getByText(`«${excerpt}»`, { exact: true })).toBeVisible();
  });

  await test.step('Разобрать ответы, подтвердить числа и рассчитать экономию', async () => {
    await page.getByRole('button', { name: 'Оценить экономию' }).click();
    const calculator = page.locator('.calculator');
    await calculator.getByRole('textbox', { name: question }).fill(answer);
    await calculator.getByRole('textbox', { name: 'Дополнительные данные' }).fill(details);
    await calculator.getByRole('button', { name: 'Разобрать ответы с LLM' }).click();
    const frequency = calculator.getByRole('spinbutton', { name: 'Операций в месяц' });
    const before = calculator.getByRole('spinbutton', { name: 'Время до, мин' });
    await expect(frequency).toHaveValue(/^180(?:\.0+)?$/);
    await expect(before).toHaveValue(/^8(?:\.0+)?$/);
    await expect(calculator.getByRole('spinbutton', { name: 'Время после, мин' })).toHaveValue(/^2(?:\.0+)?$/);
    await expect(calculator.getByRole('spinbutton', { name: 'Стоимость часа, ₽' })).toHaveValue(/^700(?:\.0+)?$/);
    await expect(calculator.getByRole('spinbutton', { name: 'Расходы в месяц, ₽' })).toHaveValue(/^2600(?:\.0+)?$/);
    await calculator.getByRole('button', { name: 'Подтвердить числа и рассчитать' }).click();
    await expect(calculator.getByText('18 ч', { exact: true })).toBeVisible();
    await expect(calculator.getByText(rubles)).toBeVisible();
    await expect(page.getByText('Расчёт сохранён', { exact: true })).toBeVisible();
    if (process.env.REGLATRIX_E2E_SCREENSHOTS) {
      await calculator.getByText('Ответы на вопросы и данные для расчёта', { exact: true }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await screenshot(page, '02-report');
      await page.getByRole('button', { name: 'Сиреневая тема', exact: true }).click();
    }
  });

  let markdown;
  await test.step('Сформировать ТЗ для выбранного агента по сохранённому расчёту', async () => {
    await page.getByRole('button', { name: 'ТЗ для Codex / Claude', exact: true }).click();
    const brief = page.getByRole('dialog', { name: 'ТЗ для Codex / Claude' });
    await brief.getByRole('combobox', { name: 'Для какого агента' }).selectOption('claude');
    await brief.getByRole('textbox', { name: /Дополнения к ТЗ/ }).fill(notes);
    await brief.getByRole('button', { name: 'Сформировать ТЗ', exact: true }).click();
    await expect(brief.getByText('Черновик для Claude Code', { exact: true })).toBeVisible();
    const technology = brief.getByRole('region', { name: 'Выбор технологии реализации' });
    await expect(technology.getByText('n8n', { exact: true })).toBeVisible();
    await expect(technology.getByText(/2\s600,00\s₽\/мес/)).toBeVisible();
    await technology.getByText('Альтернативы и необходимые интеграции').click();
    await expect(technology.getByText('Python', { exact: true })).toBeVisible();
    await expect(technology.getByText('Источник писем с заявками', { exact: true })).toBeVisible();
    markdown = await brief.getByRole('textbox', { name: 'Текст технического задания' }).inputValue();
    expect(markdown).toContain(`# ТЗ: ${briefingTitle}`);
    expect(markdown).toContain(notes);
    expect(markdown).toContain('## Выбор технологии реализации');
    expect(markdown).toMatch(/"net": 10000(?:\.0+)?[\s,]/);
    await expect(brief.getByRole('button', { name: 'Скачать .md' })).toBeEnabled();
    await screenshot(page, '05-specification');
    expect(app.calls).toEqual(['ModelFindings', 'Proposal', 'Brief', 'QualityReview']);
  });

  await test.step('Перезапустить API и открыть сохранённые данные в новом браузерном контексте', async () => {
    await app.restart();
    const browser = page.context().browser();
    const fresh = await browser.newPage({ viewport: page.viewportSize() });
    try {
      await fresh.goto(app.url);
      await fresh.getByRole('button', { name: documentName, exact: true }).click();
      await expect(fresh.getByRole('heading', { name: scenario, exact: true })).toBeVisible();
      await fresh.getByRole('button', { name: 'Открыть расчёт', exact: true }).click();
      const calculator = fresh.locator('.calculator');
      await expect(calculator.getByText(rubles)).toBeVisible();
      await expect(calculator.getByRole('textbox', { name: question })).toHaveValue(answer);
      await fresh.getByRole('button', { name: 'ТЗ для Codex / Claude', exact: true }).click();
      const brief = fresh.getByRole('dialog', { name: 'ТЗ для Codex / Claude' });
      await expect(brief.getByRole('textbox', { name: 'Текст технического задания' })).toHaveValue(markdown);
      await expect(brief.getByRole('combobox', { name: 'Для какого агента' })).toHaveValue('claude');
      await expect(brief.getByRole('button', { name: 'Скачать .md' })).toBeEnabled();
      expect(app.calls).toEqual(['ModelFindings', 'Proposal', 'Brief', 'QualityReview']);
    } finally {
      await fresh.close();
    }
  });
});

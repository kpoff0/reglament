import { expect, test } from './app.js';
import { documentName, documentText } from './model.js';

test.use({ fakeOpenRouter: true });

async function upload(page, name, text) {
  await page.getByRole('button', { name: 'Загрузить документы', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Загрузить документы' });
  await dialog.locator('input[type="file"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await dialog.getByRole('button', { name: 'Загрузить и проверить' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
}

test('журнал сбоев, графики и уведомление о лимите работают на локальном имитаторе', async ({ app, page }) => {
  await page.goto(`${app.url}/?view=llm`);
  await page.getByRole('combobox', { name: /^Анализ регламента/ }).selectOption({ label: 'OpenRouter · Тестовая модель' });
  await page.getByRole('button', { name: 'Сохранить выбор' }).click();
  await expect(page.getByText('Выбор моделей сохранён.', { exact: false })).toBeVisible();

  const limit = page.getByRole('spinbutton', { name: 'Лимит расходов за 24 часа, USD' });
  await limit.fill('0.01');
  await page.getByRole('button', { name: 'Сохранить лимит' }).click();
  await expect(page.getByText('Лимит сохранён.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'В работе', exact: true }).click();
  await upload(page, documentName, documentText);
  app.failNext(429);
  await upload(page, 'Учебный регламент со сбоем.txt', documentText + '\nЭто второй учебный документ.');

  const inbox = page.getByRole('button', { name: /Уведомления, превышен лимит расходов ИИ/ });
  await expect(inbox).toBeVisible({ timeout: 15_000 });
  await inbox.click();
  await page.getByRole('button', { name: /Превышен лимит расходов ИИ за 24 часа/ }).click();
  await expect(page.getByRole('heading', { name: 'Мониторинг ИИ' })).toBeVisible();
  const journal = page.getByRole('region', { name: 'Журнал сбоев LLM' });
  await expect(journal.getByText('Провайдер ограничил частоту запросов · HTTP 429')).toBeVisible();
  await expect(journal).not.toContainText('synthetic-private-provider-response');
  await expect(page.getByRole('figure', { name: 'Сбои запросов' })).toContainText('1');
  await expect(page.getByRole('figure', { name: 'Известные расходы' })).toContainText('0,015');
  await expect(page.getByRole('alert').filter({ hasText: 'Превышен лимит расходов ИИ' })).toContainText('0,015');
  await page.getByRole('combobox', { name: 'Период' }).selectOption('1');
  await page.getByText('Значения графиков', { exact: true }).click();
  await expect(page.locator('.llm-chart-values tbody tr')).toHaveCount(24);

  await page.getByRole('button', { name: 'Сиреневая тема', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'lilac');
  await expect(page.getByRole('figure', { name: 'Сбои запросов' })).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Известные расходы' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await limit.clear();
  await page.getByRole('button', { name: 'Сохранить лимит' }).click();
  await expect(page.getByText('Лимит отключён.', { exact: true })).toBeVisible();
  await expect(inbox).toHaveCount(0, { timeout: 15_000 });
  expect(app.calls).toEqual(['ModelFindings', 'ModelFindings']);
});

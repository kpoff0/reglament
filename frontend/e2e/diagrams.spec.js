import { expect, test } from './app.js';
import { documentName, documentText } from './model.js';

test('условие после проверки LLM возвращает заявку сотруднику или передаёт инженеру', async ({ app, page }) => {
  await page.goto(app.url);
  await page.getByRole('button', { name: 'Загрузить документы', exact: true }).click();
  const upload = page.getByRole('dialog', { name: 'Загрузить документы' });
  await upload.locator('input[type="file"]').setInputFiles({
    name: documentName, mimeType: 'text/plain', buffer: Buffer.from(documentText),
  });
  await upload.getByRole('button', { name: 'Загрузить и проверить' }).click();
  await page.getByRole('button', { name: documentName, exact: true }).click();
  await page.getByRole('button', { name: 'Построить схемы', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Перестроить схемы' })).toBeVisible();
  expect(app.calls.filter((call) => call === 'Graph')).toHaveLength(3);

  const diagrams = page.getByRole('region', { name: 'Схемы AS-IS и TO-BE' });
  await expect(diagrams.locator('.flow-llm-review')).toHaveCount(0);
  await diagrams.getByRole('button', { name: 'TO-BE', exact: true }).click();
  await expect(diagrams.getByRole('button', { name: /Проверка LLM: номер заявки и код/ })).toBeVisible();
  await expect(diagrams.getByRole('button', { name: /Внести поля в журнал.*Координатор/ })).toHaveClass(/changing-task/);
  await expect(diagrams.locator('.process-return-edge path')).toHaveAttribute('stroke-dasharray', '5 4');
  const condition = diagrams.getByRole('button', { name: /Оба поля заполнены/ });
  const detail = diagrams.getByRole('complementary', { name: 'Подробности действия' });
  await condition.click();
  await expect(diagrams.locator('.process-edges-focused .process-route-active')).toHaveCount(3);
  await expect(diagrams.locator('.process-edges-focused .process-route:not(.process-route-active)').first()).toHaveCSS('opacity', '0.25');
  await expect(detail.getByRole('heading', { name: 'Исходы условия' })).toBeVisible();
  await expect(detail.getByText('Нужна доработка →')).toBeVisible();
  await expect(detail.getByText('Проверка пройдена →')).toBeVisible();
  await detail.getByRole('button', { name: 'Внести поля в журнал', exact: true }).click();
  await expect(detail.getByText(/Координатор/).first()).toBeVisible();
  await condition.click();
  await detail.getByRole('button', { name: 'Принять заявку в работу', exact: true }).click();
  await expect(detail.getByText(/Инженер/).first()).toBeVisible();

  const href = await diagrams.getByRole('link', { name: 'Скачать BPMN' }).getAttribute('href');
  const bpmn = await page.request.get(new URL(href, app.url).href);
  expect(bpmn.ok()).toBe(true);
  expect(await bpmn.text()).toContain('sourceRef="Node_decision" targetRef="Node_step-1" name="Нужна доработка"');
  await page.reload();
  await diagrams.getByRole('button', { name: 'TO-BE', exact: true }).click();
  await expect(diagrams.locator('.process-return-edge')).toHaveCount(1);
  await page.getByRole('button', { name: 'Сиреневая тема', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 900 });
  const viewport = diagrams.getByRole('region', { name: /^TO-BE:/ });
  await expect.poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(viewport.locator('.process-return-edge path')).toHaveCSS('stroke', 'rgb(239, 166, 205)');
  const originalHeight = await viewport.evaluate((element) => element.clientHeight);
  await diagrams.getByRole('button', { name: 'Развернуть схему' }).click();
  await expect(diagrams.getByRole('button', { name: 'Свернуть схему' })).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => viewport.evaluate((element) => element.clientHeight)).toBeGreaterThan(originalHeight);
  await expect.poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await diagrams.getByRole('button', { name: 'Свернуть схему' }).click();
  await expect.poll(() => viewport.evaluate((element) => element.clientHeight)).toBe(originalHeight);
});

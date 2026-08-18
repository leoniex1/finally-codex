import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toContainText(/FinAlly/i);
});

test('fresh workstation streams prices and shows the seeded balance', async ({ page }) => {
  await expect(page.getByText(/\$10,?000(?:\.00)?/).first()).toBeVisible();
  await expect(page.getByText('AAPL', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/connected/i).first()).toBeVisible();
});

test('watchlist supports adding and removing a ticker', async ({ page }) => {
  const addInput = page.getByPlaceholder(/add.*ticker|symbol/i).first();
  await addInput.fill('IBM');
  await addInput.press('Enter');
  await expect(page.getByText('IBM', { exact: true }).first()).toBeVisible();

  await page.getByLabel('Remove IBM').click();
  await expect(page.getByText('IBM', { exact: true })).toHaveCount(0);
});

test('a buy and full sell update cash and positions', async ({ page }) => {
  const ticker = page.getByLabel(/trade ticker|ticker/i).last();
  const quantity = page.getByLabel(/quantity/i);
  await ticker.fill('AAPL');
  await quantity.fill('1');
  await page.getByRole('button', { name: /^buy$/i }).click();
  const positions = page.getByText(/open positions/i).locator('..');
  await expect(positions).toContainText('AAPL');

  await page.getByRole('button', { name: /^sell$/i }).click();
  await expect(positions).not.toContainText('AAPL');
});

test('an unaffordable trade is rejected inline', async ({ page }) => {
  await page.getByLabel(/trade ticker|ticker/i).last().fill('AAPL');
  await page.getByLabel(/quantity/i).fill('1000000');
  await page.getByRole('button', { name: /^buy$/i }).click();
  await expect(page.getByText(/insufficient cash/i)).toBeVisible();
});

test('an untracked ticker cannot receive a phantom zero-price fill', async ({ page }) => {
  await page.getByLabel(/trade ticker/i).fill('ZZZZZ');
  await page.getByLabel(/quantity/i).fill('1');
  await page.getByRole('button', { name: /^buy$/i }).click();
  await expect(page.getByText(/no price available/i)).toBeVisible();
});

test('the selected detail chart is backfilled after reload', async ({ page }) => {
  await page.getByText('AAPL', { exact: true }).first().click();
  await page.reload();
  await expect(page.getByText(/\d+ ticks/)).not.toHaveText('0 ticks');
});

test('mock chat reports execution results', async ({ page }) => {
  const chat = page.getByPlaceholder(/ask|message/i);
  await chat.fill('Buy one share of AAPL');
  await page.getByRole('button', { name: /send to finally/i }).click();
  await expect(page.getByText(/applied|bought|placing/i).last()).toBeVisible();
});

test('mock chat exposes failed action reasons', async ({ page }) => {
  const chat = page.getByPlaceholder(/ask|message/i);
  await chat.fill('Buy an unaffordable amount');
  await page.getByRole('button', { name: /send to finally/i }).click();
  await expect(page.getByText(/failed/i).last()).toBeVisible();
  await expect(page.getByText(/insufficient cash/i).last()).toBeVisible();
});

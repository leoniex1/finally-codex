import { expect, test } from '@playwright/test';

test('live chat returns a visible assistant response promptly', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('main')).toBeVisible();

  const startedAt = Date.now();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/chat') && response.request().method() === 'POST',
  );

  await page.getByLabel('Message FinAlly').fill('Analyze my portfolio');
  await page.getByRole('button', { name: 'SEND TO FINALLY' }).click();

  const response = await responsePromise;
  const body = await response.json();
  const elapsedMs = Date.now() - startedAt;

  expect(response.status()).toBe(200);
  expect(body.message).toEqual(expect.any(String));
  expect(body.message.length).toBeGreaterThan(0);
  await expect(page.getByText(body.message, { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(elapsedMs).toBeLessThan(15_000);

  console.log(
    JSON.stringify({
      result: 'PASS',
      status: response.status(),
      elapsedMs,
      assistantResponse: body.message,
    }),
  );
});

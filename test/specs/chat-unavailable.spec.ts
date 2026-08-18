import { expect, test } from '@playwright/test';

test('chat 503 stays rendered and reports the backend error', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  await expect(page.locator('main')).toBeVisible();

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/chat') && response.request().method() === 'POST',
  );
  await page.getByLabel('Message FinAlly').fill('Analyze my portfolio');
  await page.getByRole('button', { name: 'SEND TO FINALLY' }).click();
  const response = await responsePromise;
  const responseBody = await response.text();

  console.log(
    JSON.stringify({
      chatStatus: response.status(),
      chatBody: responseBody,
      pageErrors,
      consoleErrors,
    }),
  );

  expect(response.status()).toBe(503);
  await expect(page.locator('main')).toBeVisible();
  await expect(page.getByText(/Chat unavailable:/)).toBeVisible();
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes('the server responded with a status of 503'),
    ),
  ).toEqual([]);
});

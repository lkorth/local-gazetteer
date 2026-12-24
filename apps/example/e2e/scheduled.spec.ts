import { expect, test } from '@playwright/test';

// Cloudflare calls the scheduled handler once an hour. Wrangler only calls it on request.
test('the scheduled job runs in the Worker of the instance', async ({ request }) => {
  const response = await request.get('/cdn-cgi/local/scheduled?format=json');
  expect(await response.json()).toMatchObject({ outcome: 'ok' });
});

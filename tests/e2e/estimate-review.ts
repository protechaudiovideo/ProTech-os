import { expect, type Browser, type Page } from '@playwright/test';
import { login } from './login';

// Keep the designer signed in while a proposal manager answers that quote's Inbox item.
export async function reviewEstimate(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
  quoteId: string,
  checked: string,
) {
  const present = page.getByRole('button', { name: /Mark as presented/ }).first();
  await expect(present).toBeDisabled();
  await page.getByRole('button', { name: 'Request estimate review' }).click();
  await expect(page.getByText('A proposal manager must resolve the review in Inbox.')).toBeVisible();
  const history = await (await page.request.get('/api/proposals/proposals?quoteId=' + quoteId)).json();
  expect(history).toMatchObject({ quoteStatus: 'open', estimateReview: 'pending' });
  const manager = await browser.newPage({ baseURL });
  try {
    await login(manager, 'admin@e2e.test');
    const inbox = await (await manager.request.get('/api/inbox?status=open')).json();
    const item = inbox.items.find(
      (i: { evidenceUrl: string; title: string }) =>
        i.evidenceUrl === '/proposals/quotes/' + quoteId && i.title.startsWith('Review incomplete estimate '),
    );
    expect(item).toBeTruthy();
    const decision = await manager.request.post('/api/inbox/' + item.id + '/answer', {
      headers: { Origin: baseURL! },
      data: { answer: 'Resolved ' + checked },
    });
    expect(decision.status()).toBe(200);
  } finally {
    await manager.close();
  }
  await page.getByRole('button', { name: 'Check review status' }).click();
  await expect(present).toBeEnabled();
  const reviewed = await (await page.request.get('/api/proposals/proposals?quoteId=' + quoteId)).json();
  expect(reviewed).toMatchObject({ quoteStatus: 'open', estimateReview: 'reviewed' });
}

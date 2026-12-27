import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { login } from './login';
import { E2E_DB } from '../../playwright.config';

// Exercise the real estimate lookup and review Inbox on a synthetic draft.
async function draft(page: Page, name: string, status = 'review') {
  const source = randomUUID(), request = randomUUID();
  const workspace = '/api/proposals/workspace';
  const headers = { Origin: new URL(page.url()).origin };
  async function save(command: object, requestId?: string) {
    const { revision } = await (await page.request.get(workspace)).json();
    const res = await page.request.post(workspace, { headers, data: { command, revision, requestId } });
    expect(res.status()).toBe(200);
    return (await res.json()).selectedId as string;
  }
  const clientId = await save({ type: 'client.save', client: { name } });
  const opportunityId = await save({ type: 'opportunity.create', clientId, name: 'Family room' });
  const quoteId = await save({ type: 'quote.create', opportunityId, title: 'Theater and audio', constructionType: 'existing' }, 'cns:' + source + ':' + request + ':new');
  await save({ type: 'quote.save', quoteId, patch: {
    lines: [{ id: 'speaker', name: 'Bookshelf speaker', sku: 'AV-12', priceCents: 15000, quantity: 2 }],
  } });
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const report = { commercial: { construction: null, scheduleBps: [5000, 4000, 1000] }, completeness: { status } };
    await db.query(`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id,status,report)
      values ('protech','native',$1,$2,'completed',$3::jsonb)`, [source, request, JSON.stringify(report)]);
  } finally { await db.end(); }
  return quoteId;
}

test('a standard schedule on an estimate with unknown construction needs manager review', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const id = await draft(page, `Existing home ${info.project.name} ${Date.now()}`);
  const history = async () => (await page.request.get('/api/proposals/proposals?quoteId=' + id)).json();
  expect(await history()).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  await page.goto(`/proposals/quotes/${id}/preview`);
  await expect(page.getByText('Presentation on hold')).toBeVisible();
  await page.getByRole('link', { name: /Confirm an existing home in Review/ }).click();
  const present = page.getByRole('button', { name: /Mark as presented/ });
  await expect(present).toBeDisabled();
  await expect(page.getByText(/Standard terms assume an existing home/)).toBeVisible();
  await page.getByRole('button', { name: 'Request estimate review' }).click();
  await expect(page.getByText('Review requested in Inbox')).toBeVisible();
  await expect(page.getByText('Awaiting existing home confirmation.')).toBeVisible();
  await expect(present).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Edit terms' })).toHaveAttribute('href', `/proposals/quotes/${id}?tab=terms`);
  await page.getByRole('button', { name: 'Check review status' }).click();
  await expect(page.getByText('Still waiting for home confirmation.')).toBeVisible();
  const pending = await history();
  expect(pending).toMatchObject({ estimateReview: 'pending', confirmExistingHome: true, publications: [] });
  await expect(page.getByRole('link', { name: 'Open review' })).toHaveAttribute('href', '/inbox?item=' + pending.reviewInboxItemId);
  const answer = await page.request.post(`/api/inbox/${pending.reviewInboxItemId}/answer`, {
    headers: { Origin: new URL(page.url()).origin }, data: { answer: 'Resolved existing home' },
  });
  expect(answer.status()).toBe(200);
  await page.getByRole('button', { name: 'Check review status' }).click();
  await expect(page.getByText('Estimate review complete')).toBeVisible();
  await expect(present).toBeEnabled();
  const reviewed = await history();
  expect(reviewed).toMatchObject({ quoteStatus: 'open', estimateReview: 'reviewed', publications: [] });
  expect(reviewed.confirmExistingHome).toBeUndefined();
});

test('changing a new build’s payment schedule keeps the other estimate checks', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const id = await draft(page, `New build ${info.project.name} ${Date.now()}`, 'incomplete');
  const url = `/proposals/quotes/${id}?tab=review`;
  await page.goto(url);
  await expect(page.getByRole('link', { name: 'Engineering', exact: true })).toBeVisible();
  await page.getByRole('link', { name: /New build/ }).click();
  const schedule = page.getByRole('region', { name: 'Payment schedule' });
  await schedule.getByRole('button', { name: 'Edit payment schedule' }).click();
  await schedule.getByLabel('Use a payment option').selectOption('rules-newConstruction');
  await expect(schedule.getByLabel('When it is due')).toHaveCount(4);
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('All changes saved').first()).toBeAttached();
  await page.goto(url);
  await expect(page.getByText(/A manager needs to review this estimate/)).toBeVisible();
  await expect(page.getByRole('link', { name: /New build/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request estimate review' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Mark as presented/ })).toBeDisabled();
});

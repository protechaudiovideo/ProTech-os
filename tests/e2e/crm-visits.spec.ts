import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { easternDate } from '../../shared/today';
import type { CallPage } from '../../shared/calls';
import { login } from './login';
import { shoreHouseClient } from './crm-sections';

test('review a consultation, resolve the site, keep a missed visit open and record a new appointment', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: isMobile ? 852 : 950 });
  await login(page, 'admin@e2e.test');
  const headers = { Origin: new URL(page.url()).origin };
  const { id } = await shoreHouseClient(page);
  const lead = await page.request.post('/api/crm/leads', { headers, data: {
    title: 'Audio consultation ' + info.project.name, customerId: id,
  } });
  expect(lead.status()).toBe(201);
  const leadId = (await lead.json()).id;
  const calls = await page.request.get('/api/crm/calls?leadId=' + leadId);
  expect(calls.status()).toBe(200);
  const { items } = await calls.json() as CallPage;
  const request = items.find((item) => item.id === leadId)?.call;
  expect(request?.customerId).toBe(id);
  const property = request?.sites.find((site) => site.address.startsWith('4 Beach Ave'));
  expect(property).toBeDefined();
  const requestId = randomUUID();
  const booked = await page.request.post('/api/crm/leads/' + leadId + '/call', { headers, data: {
    outcome: 'booked', requestId, expectedVersion: request!.version, bookingReviewed: true, newOpportunity: true,
  } });
  expect(booked.status()).toBe(200);
  const { opportunityId } = await booked.json();
  const opportunity = '/proposals/opportunities?focus=' + encodeURIComponent(opportunityId);
  const readVisit = async () => {
    const response = await page.request.get('/api/crm/visits/' + encodeURIComponent(opportunityId));
    expect(response.status()).toBe(200);
    return response.json();
  };
  await page.goto(opportunity);
  const dialog = page.getByRole('dialog').filter({ hasText: 'Audio consultation ' + info.project.name });
  const showVisit = dialog.getByRole('button', { name: 'Consultation', exact: true });
  await expect(dialog.getByRole('link', { name: 'View client' })).toHaveAttribute('href', '/customers/' + id);
  await showVisit.click();
  const visit = dialog.getByRole('region', { name: 'Consultation' });
  const choice = visit.getByLabel('Update consultation');
  const save = visit.getByRole('button', { name: 'Save visit update' });
  await expect(visit).toContainText('No calendar appointment linked');
  await expect(dialog).toContainText('Review site');
  await choice.selectOption('site');
  await expect(save).toBeDisabled();
  await visit.getByLabel('Project site').selectOption(property!.id);
  await save.click();
  await expect(dialog).toContainText('4 Beach Ave');
  await expect(dialog).not.toContainText('12 Oak Street');
  await choice.selectOption('missed');
  await save.click();
  await expect(visit).toContainText('Next review');
  await expect(visit).toContainText('Missed appointment');
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    const result = await client.query(`update core.consultation_updates set created_at=now()-interval '2 days'
      where booking_id=$1 and action='missed'`, [requestId]);
    expect(result.rowCount).toBe(1);
  } finally {
    await client.end();
  }
  expect(await readVisit()).toMatchObject({ opportunityId, propertyId: property!.id, recovery: { status: 'draft' } });
  await page.goto('/');
  const reviews = page.getByTestId('card-today-visit-reviews');
  await expect(reviews).toBeVisible();
  const reminder = page.getByTestId('today-item-visit-reviews-' + opportunityId);
  const reviewCount = reviews.getByTestId('text-today-count-visit-reviews');
  const count = Number(await reviewCount.textContent());
  if (count > 5 && !(await reminder.count())) {
    // Today previews five visits. The exact opportunity still owns the draft.
    await expect(reviews.locator('li[data-testid]')).toHaveCount(5);
    await page.goto(opportunity);
  } else {
    await expect(reminder).toContainText('Review a private draft');
    await reminder.getByRole('link').click();
  }
  await showVisit.click();
  await expect(visit).toContainText('Draft for review · Unsent');
  await expect(visit.getByRole('button', { name: /send/i })).toHaveCount(0);
  await choice.selectOption('reviewed');
  await save.click();
  await expect(visit).toContainText('Next review');
  await choice.selectOption('date');
  await visit.getByLabel('Visit date').fill(easternDate(new Date(Date.now() + 864e5)));
  await save.click();
  await expect(visit).toContainText('No calendar appointment linked');
  await expect(visit).not.toContainText('Next review');
  await expect(dialog.getByLabel('Target decision date')).toHaveCount(0);
  const { opportunities } = await (await page.request.get('/api/proposals/workspace')).json();
  expect(opportunities.find((o: { id: string }) => o.id === opportunityId)?.targetDate).toBe('');
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.reload();
  await showVisit.click();
  await expect(visit).toContainText('No calendar appointment linked');
  await expect(visit).not.toContainText('Missed appointment');
  await expect(dialog).toContainText('4 Beach Ave');
  expect((await readVisit()).recovery).toBeNull();
  await page.goto('/');
  await expect(page.getByTestId('card-today-calls-to-make')).toBeVisible();
  await expect(reminder).toHaveCount(0);
  // Prove that this review left Today even if its row was below the preview.
  if (count > 1) await expect(reviewCount).toHaveText(String(count - 1));
  else await expect(reviews).toHaveCount(0);
});

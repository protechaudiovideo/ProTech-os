import { expect, test } from '@playwright/test';
import { login } from './login';

test('opportunities show the client first and open versions without editing or changing data', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 320 : 820, height: 820 });
  await login(page, 'pm@e2e.test');
  const path = '/api/proposals/workspace';
  const workspace = async () => (await page.request.get(path)).json();
  async function save(command: object) {
    const response = await page.request.post(path, {
      headers: { Origin: new URL(page.url()).origin }, data: { revision: (await workspace()).revision, command },
    });
    await expect(response).toBeOK();
    return (await response.json()).selectedId as string;
  }

  const name = 'Sam Bennett ' + info.project.name;
  const job = 'Whole-home network ' + info.project.name;
  const clientId = await save({ type: 'client.save', client: { name } });
  const opportunityId = await save({ type: 'opportunity.create', clientId, name, notes: 'Keep private', targetDate: '2027-06-16' });
  const first = await save({ type: 'quote.create', opportunityId, title: 'Quote' });
  const latest = await save({ type: 'quote.create', opportunityId, title: job });
  const { revision, clients } = await workspace();
  const customerId = clients.find((c: { id: string }) => c.id === clientId).customerId;
  expect(customerId).toBeTruthy();
  await page.goto('/proposals/opportunities');
  await page.getByLabel('Search opportunities').fill(job);
  const card = page.locator('.opp-card-main:visible');
  await expect(card).toHaveCount(1);
  await expect(card.locator('> span').first()).toHaveText(name);
  await expect(card.locator('> span').nth(1)).toHaveText(job);
  expect(await page.locator('.board').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await card.getByText(name, { exact: true }).click();
  const detail = page.getByRole('dialog', { name });
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(job);
  await expect(detail.locator('input,textarea,select,[contenteditable=true]')).toHaveCount(0);
  await expect(detail).not.toContainText(/Mark lost|Decision|Notes|Keep private/i);
  await expect(detail.getByRole('link', { name: 'View client' })).toHaveAttribute('href', '/customers/' + customerId);
  const versions = detail.getByRole('listitem');
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toContainText('v2');
  await expect(versions.last()).toContainText('v1');
  await expect(versions.last().getByRole('link')).toHaveAttribute('href', '/proposals/quotes/' + first);
  for (const el of [page.locator('html'), detail, detail.locator('.fl-pane-body')]) {
    expect(await el.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect((await workspace()).revision).toBe(revision);
  await versions.first().getByRole('link').click();
  await expect(page).toHaveURL('/proposals/quotes/' + latest);

  await page.goto('/proposals/opportunities?focus=' + opportunityId);
  await expect(detail.getByRole('textbox')).toHaveCount(0);
  await detail.getByRole('button', { name: 'Edit opportunity' }).click();
  await page.getByLabel('Opportunity name').fill('Guest house network');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(detail).toContainText('Guest house network');
  const edited = (await workspace()).opportunities.find((o: { id: string }) => o.id === opportunityId);
  expect(edited).toMatchObject({ name: 'Guest house network', notes: 'Keep private', targetDate: '2027-06-16' });
  await detail.getByRole('button', { name: 'New proposal' }).click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/qt_/);
  const versionsNow = (await workspace()).quotes.filter((q: { opportunityId: string }) => q.opportunityId === opportunityId);
  expect(versionsNow).toHaveLength(3);
  expect(page.url()).toContain(versionsNow.find((q: { version: number }) => q.version === 3).id);
});

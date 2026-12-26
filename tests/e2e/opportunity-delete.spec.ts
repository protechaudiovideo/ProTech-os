import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function command(page: Page, command: object) {
  const result = await page.evaluate(async command => {
    const url = '/api/proposals/workspace';
    const { revision } = await (await fetch(url)).json();
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, revision }),
    });
    return { status: response.status, id: (await response.json()).selectedId as string };
  }, command);
  expect(result.status).toBe(200);
  return result.id;
}

test('admin previews and cancels before deleting one opportunity and its drafts, keeping the client', async ({ page, isMobile }, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
  await login(page, 'admin@e2e.test');
  const name = 'Media room ' + info.project.name + '-' + info.retry;
  const client = 'Removal test ' + name;
  const clientId = await command(page, { type: 'client.save', client: { name: client } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name });
  const quoteId = await command(page, { type: 'quote.create', opportunityId });
  const calls: { opportunityId: string; expectedRev: number; confirmation?: string }[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/agent/tools/proposals_delete_opportunity')) calls.push(req.postDataJSON());
  });
  await page.goto('/proposals/opportunities?focus=' + opportunityId);
  const dialog = page.getByRole('dialog');
  const remove = dialog.getByRole('button', { name: 'Delete opportunity' });
  await remove.click();
  await expect(dialog.getByRole('heading', { name: 'Delete opportunity?' })).toBeVisible();
  await expect(dialog).toContainText(client);
  await expect(dialog).toContainText('1 proposal version');
  await expect(dialog).not.toContainText('D-Tools');
  expect(await dialog.evaluate(d => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.getByRole('button', { name: 'Edit opportunity' })).toBeVisible();
  expect(calls).toEqual([{ opportunityId, expectedRev: expect.any(Number) }]);

  await remove.click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  const readback = page.waitForResponse(r => r.url().endsWith('/api/proposals/workspace') && r.request().method() === 'GET');
  await remove.click();
  await expect(page.getByText('Opportunity deleted', { exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/proposals\/opportunities$/);
  const workspace = await (await readback).json();
  expect(workspace.opportunities).not.toContainEqual(expect.objectContaining({ id: opportunityId }));
  expect(workspace.quotes).not.toContainEqual(expect.objectContaining({ id: quoteId }));
  expect(workspace.clients).toContainEqual(expect.objectContaining({ id: clientId }));
  expect(calls).toEqual([calls[0], calls[0], { ...calls[0], confirmation: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
});

test('imported opportunities explain sync behavior, surface a blocked preview and protect accepted work', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const clientName = 'Casey Anderson';
  const name = 'Whole-home audio';
  await page.route('**/api/proposals/workspace', async route => {
    const ws = await (await route.fetch()).json();
    const opportunities = ['imported', 'accepted', 'won', 'project'].map(id => ({
      id, name, clientId: 'client', rev: 21, stage: id === 'won' ? 'won' : 'new', importedFrom: 'dtools',
    }));
    const quotes = [{ id: 'saved', title: name, opportunityId: 'accepted', status: 'accepted', version: 1, original: { totalCents: 400000 } }];
    await route.fulfill({ json: { ...ws, opportunities, quotes, clients: [{ id: 'client', name: clientName }],
      projects: [{ id: 'job', opportunityId: 'project', number: 'P-1' }] } });
  });
  const tool = '**/api/agent/tools/proposals_delete_opportunity';
  await page.route(tool, route => route.fulfill({ status: 409, json: { error: 'This opportunity is linked to project work.' } }), { times: 1 });
  await page.goto('/proposals/opportunities?focus=imported');
  const dialog = page.getByRole('dialog');
  const remove = dialog.getByRole('button', { name: 'Delete opportunity' });
  await remove.click();
  await expect(dialog).toContainText('This opportunity is linked to project work.');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await page.route(tool, route => route.fulfill({ json: { result: {
    name, clientName, versions: 3, imported: true, confirmation: 'a'.repeat(64), deleted: false,
  } } }));
  await remove.click();
  await expect(dialog).toContainText('3 proposal versions');
  await expect(dialog).toContainText('D-Tools keeps the original');
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button', { name: 'Edit opportunity' })).toBeVisible();
  for (const id of ['accepted', 'won', 'project']) {
    await page.goto('/proposals/opportunities?focus=' + id);
    await expect(dialog.getByRole('heading', { name: clientName })).toBeVisible();
    await expect(remove).toHaveCount(0);
  }
});

test('project managers have no delete control', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const name = 'PM access ' + info.project.name + '-' + info.retry;
  const clientId = await command(page, { type: 'client.save', client: { name } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: 'Wi-Fi upgrade' });
  await page.goto('/proposals/opportunities?focus=' + opportunityId);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete opportunity' })).toHaveCount(0);
});

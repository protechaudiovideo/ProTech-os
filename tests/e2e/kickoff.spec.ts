import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function sellJob(page: Page, label: string) {
  await login(page, 'admin@e2e.test');
  const headers = { Origin: new URL(page.url()).origin };
  async function post(path: string, data: object) {
    const response = await page.request.post(path, { headers, data });
    await expect(response).toBeOK();
    return response.json();
  }
  const customer = await post('/api/crm/customers', {
    displayName: 'Lakeview Residence', firstName: 'Sam', email: 'lakeview-pm-' + label + '@example.test',
    property: { address1: '5 Pine Road', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id, name: 'Theater and patio audio',
  });
  const { revision } = await (await page.request.get('/api/proposals/workspace')).json();
  const patch = {
    lines: [
      { id: 'ln_tv', name: 'Wall display', manufacturer: 'Vista', model: 'T75', sku: 'T75', quantity: 1, priceCents: 300000, costCents: 160000, laborHours: 2, location: 'Theater', system: 'Video' },
      { id: 'ln_arc', name: 'Patio speakers', manufacturer: 'Atlas', model: 'S5', sku: 'S5', quantity: 2, priceCents: 30000, costCents: 15000, laborHours: 1, location: 'Patio', system: 'Audio' },
    ],
    scope: 'Theater: Mount the display above the fireplace.\nPatio: Give the outdoor speakers separate volume control.',
    exclusions: 'Patching and painting are by others.',
  };
  await post('/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch }, revision });
  const expectedFingerprint = (await (await page.request.get('/api/proposals/proposals?quoteId=' + quoteId)).json()).current.fingerprint;
  const { publication } = await post('/api/proposals/proposals', { quoteId, expectedFingerprint, action: 'present' });
  const accept = () => post('/api/proposals/proposals/' + publication.id + '/accept', {
    expectedFingerprint, approverName: 'Sam Rivers', note: 'Approved by phone', acknowledgeOffline: true,
  });
  const accepted = await accept();
  const jobs = async () => {
    const { projects } = await (await page.request.get('/api/crm/customers/' + customer.id)).json();
    return projects.map((row: { id: string }) => row.id) as string[];
  };
  const ids = await jobs();
  expect(ids).toHaveLength(1);
  return { id: ids[0]!, quoteId, lines: patch.lines, jobs, post, accept, accepted };
}

test('02 · replaying acceptance keeps one job, equipment list and deposit request', async ({ page }, info) => {
  const { id, quoteId, jobs, accept, accepted } = await sellJob(page, 'replay-' + info.project.name);
  expect(accepted.replayed).toBe(false);
  expect(await accept()).toMatchObject({ replayed: true, acceptance: accepted.acceptance });
  expect(await jobs()).toEqual([id]);
  await page.goto('/proposals/quotes/' + quoteId + '?tab=protech');
  await expect(page.getByTestId('text-handoff')).toContainText('2 equipment lines');
  await expect(page.getByTestId('link-open-job')).toHaveAttribute('href', '/projects/' + id);
  await expect(page.getByTestId('table-milestones').getByRole('row').filter({ hasText: 'Deposit' })).toHaveCount(1);
  await page.goto('/projects/' + id + '?tab=equipment');
  await expect(page.locator('[data-testid^="link-open-materials-"]')).toHaveCount(1);
  const rows = page.locator('[data-testid^="row-equipment-"]');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Wall display' }).getByRole('cell').nth(2)).toHaveText('1');
  await expect(rows.filter({ hasText: 'Patio speakers' }).getByRole('cell').nth(2)).toHaveText('2');
  await page.goto('/inbox');
  const approval = page.locator('a[href="/projects/' + id + '?tab=invoices"]');
  await expect(approval).toHaveCount(1);
  await approval.click();
  await expect(page.getByTestId('card-milestone-1')).toContainText('Deposit');
  await expect(page.getByTestId('text-approval-1')).toContainText('Waiting');
  await expect(page.locator('[data-testid^="text-approval-"]')).toHaveCount(1);
  await expect(page.getByTestId('list-billing-invoices').locator('[data-testid^="row-invoice-"]')).toHaveCount(1);
});

test('03 · an accepted quantity increase keeps the populated list intact and shows what needs review', async ({ page }, info) => {
  const { id, quoteId, post, lines } = await sellJob(page, 'stale-' + info.project.name);
  const equipment = '/api/jobs/' + id + '/equipment';
  const original = await (await page.request.get(equipment)).json();
  expect(original.items).toHaveLength(2);
  const workspace = async () => (await page.request.get('/api/proposals/workspace')).json();
  const command = async (command: object) => {
    const { revision } = await workspace();
    return (await post('/api/proposals/workspace', { command, revision })).selectedId;
  };
  const projectId = (await workspace()).projects.find((p: { quoteId: string }) => p.quoteId === quoteId).id;
  const changeOrderId = await command({ type: 'changeOrder.create', projectId, title: 'Add a second display' });
  const patch = { lines: lines.map(line => line.id === 'ln_tv' ? { ...line, quantity: 2 } : line) };
  await command({ type: 'changeOrder.save', changeOrderId, patch });
  for (const to of ['presented', 'accepted']) await command({ type: 'changeOrder.transition', changeOrderId, to });
  await command({ type: 'changeOrder.apply', changeOrderId });
  expect(await post('/api/proposals/os/projects/' + projectId + '/handoff', {})).toMatchObject({
    created: false, coreProjectId: id, equipmentLines: 2,
  });
  await page.goto('/projects/' + id + '?tab=kickoff');
  const theater = page.getByTestId('kickoff-room').filter({ hasText: 'Theater' });
  await expect(theater.getByText('Check list')).toBeVisible();
  await theater.locator('summary').click();
  await expect(theater.getByText('2 × Wall display · Vista T75', { exact: true })).toBeVisible();
  await expect(theater.getByText(/T75 · 2 accepted, 1 listed/)).toBeVisible();
  await page.goto('/projects/' + id + '?tab=equipment');
  const display = page.locator('[data-testid^="row-equipment-"]').filter({ hasText: 'Wall display' });
  await expect(display.getByRole('cell').nth(2)).toHaveText('1');
  expect((await (await page.request.get(equipment)).json()).items).toEqual(original.items);
  for (const { url, link, label } of [
    { url: '/proposals/quotes/' + quoteId + '?tab=protech', link: 'link-open-job', label: 'stale-handoff' },
    { url: '/proposals/projects/' + projectId, link: 'link-project-job', label: 'stale-project' },
  ]) {
    await page.goto(url);
    const openJob = page.getByTestId(link);
    await expect(openJob).toHaveAttribute('href', '/projects/' + id);
    const handoff = page.getByTestId('text-handoff');
    if (process.env.KICKOFF_PROOF) {
      await page.evaluate(() => document.fonts.ready);
      const target = link === 'link-project-job' ? openJob : handoff;
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({
        path: process.env.KICKOFF_PROOF + '/' + label + '-' + info.project.name + '.png', scale: 'css', animations: 'disabled',
      });
    }
    const review = handoff.filter({ hasText: 'Review the equipment list' });
    await expect.soft(review.filter({ hasText: /T75[\s\S]*2 approved, 1 listed/ }), label).toBeVisible();
    const cleared = page.getByText(/Purchasing can go ahead|reconciled from (this|the accepted) proposal/i);
    await expect.soft(cleared, label).toHaveCount(0);
  }
});

test('a proposal change order requires actual staffing and bills no more than two technicians', async ({ page }, info) => {
  const { quoteId, post, lines } = await sellJob(page, 'staffing-' + info.project.name);
  const workspace = async () => (await page.request.get('/api/proposals/workspace')).json();
  const { projects, revision } = await workspace();
  const projectId = projects.find((p: { quoteId: string }) => p.quoteId === quoteId).id;
  const title = 'Add a patio speaker';
  const { selectedId } = await post('/api/proposals/workspace', {
    command: { type: 'changeOrder.create', projectId, title }, revision,
  });
  await page.goto('/proposals/projects/' + projectId);
  const open = () => page.getByText(title, { exact: true }).click();
  await open();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save draft' });
  const staffing = dialog.getByLabel('Technicians for Additional crew labor');
  await dialog.getByRole('button', { name: 'Add labor hours' }).click();
  await expect(staffing).toHaveValue('');
  const line = dialog.getByLabel('Hours for Additional crew labor').locator('xpath=ancestor::tr');
  await expect(line).toBeVisible();
  expect(await line.evaluate(row => {
    const host = row.closest('.table-wrap')!;
    return host.scrollWidth - host.clientWidth;
  })).toBeLessThanOrEqual(1);
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Mark presented' })).toBeDisabled();
  await expect(dialog.getByLabel('Unit price for Additional crew labor')).toHaveCount(0);
  for (const count of [1, 2, 3]) {
    await staffing.click();
    await page.getByRole('listbox').getByText(new RegExp('^' + count + ' tech')).click();
    await expect(dialog).toContainText(count === 1 ? '+$125.00' : '+$250.00');
  }
  await save.click();
  await expect(page.getByText(/^CO-\d+ saved$/)).toBeVisible();
  await expect(save).toBeDisabled();
  await page.reload();
  await open();
  await expect(staffing).toHaveValue('3');
  await expect(dialog).toContainText('+$250.00');
  const saved = (await workspace()).changeOrders.find((c: { id: string }) => c.id === selectedId);
  expect(saved.proposed.lines.slice(0, 2)).toEqual(saved.baseLines);
  expect(saved.proposed.lines[2]).toMatchObject({ changeOrderTechnicians: 3, changeOrderCrewRateCents: 25000, priceCents: 25000 });

  // Catalog equipment keeps its sale price and independently prices its installation.
  await page.route('**/api/proposals/catalog?**', route => route.fulfill({ json: { products: [{
    ...lines[1], id: 'item', name: 'Extra speaker', category: 'Audio', pricingStatus: 'verified',
  }] } }));
  await dialog.getByRole('button', { name: 'Add from catalog' }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(save).toBeDisabled();
  const install = dialog.getByLabel('Technicians for Extra speaker');
  await install.selectOption('1');
  await expect(dialog).toContainText('+$675.00');
  await install.selectOption('3');
  await expect(dialog).toContainText('+$800.00');
  await expect(dialog.getByLabel('Unit price for Extra speaker')).toHaveValue('300.00');
});

test('a project manager reviews a sold job at kickoff', async ({ page }, info) => {
  test.setTimeout(90000);
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const { id } = await sellJob(page, info.project.name);
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  await login(page, 'pm@e2e.test');
  await page.goto('/projects/' + id + '?tab=readiness');
  const card = page.getByTestId('card-kickoff');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('list-readiness-lines')).toContainText('Patio speakers');
  await page.evaluate(() => document.fonts.ready);
  await card.evaluate(el => el.scrollIntoView({block:'center'}));
  const capture = async (name:string) => {
    const file = name + '-' + info.project.name + '.png';
    await page.screenshot({
      path: process.env.KICKOFF_PROOF ? process.env.KICKOFF_PROOF + '/' + file : info.outputPath(file),
      scale:'css',animations:'disabled',
    });
  };
  await capture('after');
  await page.getByTestId('open-kickoff').click();
  const pkg = page.getByTestId('kickoff-package');
  const dialog = page.getByRole('dialog');
  const next = page.getByTestId('kickoff-next');
  const submit = async () => {
    await dialog.getByTestId('kickoff-confirm').click();
    await expect(dialog).toBeHidden();
  };
  const focus = () => pkg.evaluate(el => el.scrollIntoView({block:'start'}));
  const fit = async () => {
    expect(await pkg.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth)).toEqual(true);
  };
  await expect(pkg).toBeVisible();
  await expect(page).toHaveURL(/tab=kickoff/);
  await expect(pkg).toContainText('Patching and painting');
  await expect(pkg).toContainText('separate volume');
  await expect(next).toHaveText('Assign manager');
  await next.click();
  await dialog.getByLabel('Project manager').selectOption({label:'Pat Manager'});
  await submit();
  await expect(next).toHaveText('Review package');
  await fit();
  await focus();
  await capture('package');
  await pkg.getByRole('button',{name:'Return question'}).click();
  await dialog.getByLabel('Affected area').selectOption({label:'Patio'});
  await dialog.getByLabel('Decision owner').selectOption({label:'Ada Admin'});
  const date = await page.evaluate(() => new Date().toLocaleDateString('en-CA',{ timeZone:'America/New_York' }));
  const due = new Date(date + 'T12:00:00Z');
  due.setUTCDate(due.getUTCDate() + 3);
  await dialog.getByLabel('Decision due').fill(due.toISOString().slice(0, 10));
  await dialog.getByLabel('Waiting on (optional)').fill('Builder');
  await dialog.getByLabel('What needs a decision?').fill('Confirm the wall closing date before mounting the control.');
  await capture('return');
  await submit();
  await expect(next).toBeDisabled();
  const questions = page.getByTestId('kickoff-decisions');
  await expect(questions).toContainText('Ada Admin');
  await expect(questions).toContainText('Waiting on Builder');
  await questions.evaluate(el => el.scrollIntoView({block:'center'}));
  await capture('question');
  const today = async () => {
    const response = await page.request.get('/api/today');
    await expect(response).toBeOK();
    const card = (await response.json()).cards.find((c: {id:string}) => c.id === 'kickoff-decisions');
    return card?.items.filter((item: {href:string}) => item.href === '/projects/' + id + '?tab=kickoff') ?? [];
  };
  expect(await today()).toEqual([]);
  await page.goto('/');
  await expect(page.getByTestId('grid-today')).toBeVisible();
  await expect(page.locator('a[href="/projects/' + id + '?tab=kickoff"]')).toHaveCount(0);
  await capture('today-waiting');
  await page.goto('/projects/' + id + '?tab=kickoff');
  await questions.getByRole('button',{name:'Record reply'}).click();
  await expect(dialog).toContainText('The hold stays in place');
  await dialog.getByLabel('Who replied and what did they say?').fill('The builder proposed Friday and asked us to verify the cable route.');
  await submit();
  await expect(next).toBeDisabled();
  await expect(questions).toContainText('Review reply');
  await expect(questions).toContainText('Recorded by Pat Manager');
  await expect(questions).toContainText('verify the cable route');
  await questions.evaluate(el => el.scrollIntoView({block:'center'}));
  await capture('reply');
  await fit();
  const items = await today();
  expect(items).toMatchObject([{badge:'Reply', subtitle:expect.stringContaining('Review reply')}]);
  await page.goto('/');
  const board = page.getByTestId('card-today-kickoff-decisions');
  const item = page.getByTestId('today-item-kickoff-decisions-' + items[0].id);
  await expect(board).toBeVisible();
  if (!await item.count()) await board.getByRole('button', {name:/Show .* more/}).click();
  await expect(item).toContainText('Confirm the wall closing date');
  await expect(item).not.toContainText('verify the cable route');
  await item.scrollIntoViewIfNeeded();
  await capture('today-reply');
  await item.getByRole('link').click();
  await expect(questions).toContainText('Review reply');
  await expect(next).toBeDisabled();
  await questions.getByRole('button',{name:'Record decision'}).click();
  await dialog.getByLabel('What was confirmed and how?').fill('The builder confirmed the wall closes on Friday.');
  await submit();
  await expect(next).toBeEnabled();
  await next.click();
  const checks = dialog.getByRole('checkbox');
  await expect(checks).toHaveCount(3);
  for (const checkbox of await checks.all()) await checkbox.click();
  await dialog.getByLabel('Why is no rack required?').fill('Wall mounted equipment only.');
  await submit();
  await expect(next).toHaveText('Record meeting');
  await next.click();
  await expect(dialog).toContainText('with the company owner');
  await expect(dialog.getByLabel('Reviewed with').getByRole('option')).toHaveText(['Choose a person', 'Ada Admin']);
  await expect(dialog.getByTestId('kickoff-confirm')).toBeDisabled();
  await dialog.getByLabel('Reviewed with').selectOption({label:'Ada Admin'});
  await capture('meeting');
  await dialog.getByLabel('What was agreed?').fill('Confirmed the locations and outdoor controls with the designer.');
  await submit();
  await expect(next).toHaveText('Accept package');
  await next.click();
  await submit();
  const status = page.getByTestId('kickoff-status');
  await expect(status).toHaveText('Accepted');
  await page.reload();
  await expect(status).toHaveText('Accepted');
  await expect(pkg).toContainText('Pat Manager and Ada Admin');
  await focus();
  await fit();
  await capture('accepted');
  await test.step('07 · a completed handoff cannot stand in for an Engineering review', async () => {
    const engineering = page.getByTestId('kickoff-engineering');
    await expect(engineering.getByText('Unreviewed', { exact: true })).toBeVisible();
    await expect(engineering).toContainText('No saved review.');
    await expect(pkg.getByText(/Engineering · unreviewed/)).toBeVisible();
    await page.goto('/projects/' + id + '?tab=readiness');
    await page.getByTestId('button-stage-details').click();
    await expect(page.getByTestId('list-stage-details')).toContainText('Engineering review · unreviewed');
    await expect(page.getByTestId('stage-ready')).toHaveAttribute('data-done', 'false');
    await expect(page.getByTestId('button-confirm-stage-ready')).toHaveCount(0);
    await page.getByTestId('open-kickoff').click();
    await expect(status).toHaveText('Accepted');
  });
  await page.setViewportSize({width:phone?320:820,height:850});
  await page.emulateMedia({ colorScheme:'dark', reducedMotion:'reduce' });
  await fit();
  await pkg.getByRole('button',{name:'Crew notes'}).first().click();
  await dialog.getByLabel('Installation or programming steps').fill('Place the outdoor volume control by the door.');
  await dialog.getByLabel('Feature test and expected result').fill('Adjust the outside volume without changing the theater.');
  await dialog.getByLabel('Private IP assignments').fill('Patio controller = 192.168.1.20');
  await submit();
  await expect(status).toHaveText('Review changes');
  await expect(page.getByTestId('kickoff-differences')).toContainText('outside volume');
  await expect(page.getByTestId('kickoff-differences')).toContainText('192.168.1.20');
  await fit();
  await pkg.getByRole('button',{name:'Return question'}).click();
  await dialog.getByLabel('Affected area').selectOption({label:'Patio'});
  await dialog.getByLabel('Decision owner').selectOption({label:'Terry Tech'});
  await dialog.getByLabel('Decision due').fill(date);
  await dialog.getByLabel('What needs a decision?').fill('Measure the speaker cable route.');
  await submit();
  const headers = { Origin:new URL(page.url()).origin };
  await page.request.post('/api/auth/logout', { headers });
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/projects/' + id + '?tab=kickoff');
  const assigned = page.getByTestId('kickoff-assigned');
  await expect(assigned).toContainText('Measure the speaker cable route.');
  await expect(pkg).toHaveCount(0);
  await expect(assigned).not.toContainText('Ada Admin');
  await expect(assigned).not.toContainText('verify the cable route');
  await expect(assigned).not.toContainText('192.168.1.20');
  await assigned.getByRole('button',{name:'Record answer'}).click();
  await assigned.getByLabel('What did you confirm and how?').fill('Measured a 60 foot route to the patio.');
  await assigned.getByRole('button',{name:'Save answer'}).click();
  await expect(assigned).toContainText('No questions left for you.');
  await page.request.post('/api/auth/logout', { headers });
  await page.context().clearCookies();
  await login(page, 'pm@e2e.test');
  await page.goto('/projects/' + id + '?tab=kickoff');
  await expect(questions).toContainText('Measured a 60 foot route to the patio.');
  await expect(status).toHaveText('Review changes');
});

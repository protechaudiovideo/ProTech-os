import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function fit(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  for (const dialog of await page.getByRole('dialog').all()) {
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
}
async function capture(page: Page, name: string) {
  const dir = process.env.PROTECH_HANDOVER_PROOF_DIR;
  if (!dir) return;
  await expect(page.locator('[toast-close]')).toHaveCount(0, { timeout: 10000 });
  await page.screenshot({ path: path.resolve(dir, name + '.png'), animations: 'disabled' });
}
async function isolatedJob() {
  const pgClient = new pg.Client({ connectionString: E2E_DB });
  await pgClient.connect();
  try {
    const customer = (await pgClient.query("insert into core.customers(display_name) values ('Practice home') returning id")).rows[0]!.id;
    const site = (await pgClient.query("insert into core.properties(customer_id, label, address1) values ($1, 'Example property', '7 Example Road') returning id", [customer])).rows[0]!.id;
    const id = (await pgClient.query("insert into core.projects(name, customer_id, property_id) values ('Media room', $1, $2) returning id", [customer, site])).rows[0]!.id;
    await pgClient.query("insert into core.job_billing_evidence(job_id, first_install_on) values ($1, (now() at time zone 'America/New_York')::date - 1)", [id]);
    const list = (await pgClient.query("insert into projects.projects(name, core_project_id) values ('Media room', $1) returning id", [id])).rows[0]!.id;
    await pgClient.query("insert into projects.items(project_id, item_name, qty_required, qty_installed, installed) values ($1, 'Receiver', 1, 1, 'Yes')", [list]);
    await pgClient.query("insert into core.invoice_schedules(job_id, terms, terms_name, total_cents, total_source, auto_invoice) values ($1, 'custom', 'Sample agreement', 1250000, 'manual', false)", [id]);
    await pgClient.query("insert into core.invoice_milestones(job_id, seq, label, percent, trigger, amount_cents, scheduled_cents, paid_cents, paid_at, paid_source) values ($1, 1, 'Sample', 100, 'acceptance', 1250000, 1250000, 1250000, now(), 'manual')", [id]);
    return id as string;
  } finally { await pgClient.end(); }
}

test('handover records real proof, keeps the return visible and opens the private review only on request', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 970 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const { items } = await (await page.request.get('/api/crm/projects?q=Theater&status=all')).json();
  const original = items.find((r: { name: string }) => r.name === 'Theater').id;
  const privateReads: string[] = [];
  page.on('request', request => { if (request.url().includes('/profitability')) privateReads.push(request.url()); });
  await page.goto('/projects/' + original + '?tab=closeout');
  await expect(page.getByTestId('job-handover')).toBeVisible();
  await page.getByTestId('tab-closeout').evaluate(e => e.scrollIntoView({ block: 'start' }));
  await capture(page, 'after-' + info.project.name);
  await fit(page);
  const id = await isolatedJob();
  await page.goto('/projects/' + id + '?tab=closeout');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByTestId('handover-dialog');
  const action = async (name: string, note: string) => {
    await button(name).click();
    await dialog.locator('textarea').fill(note);
    await fit(page);
    await dialog.getByTestId('save-handover-event').click();
    await expect(dialog).toBeHidden();
  };
  await expect(button('Record handover')).toBeDisabled();
  await action('Record programming check', 'Verified audio and picture settings.');
  await action('Record client training', 'Showed the client how to switch sources.');
  await button('Report unusable system').click();
  await expect(dialog).toContainText('Assign recovery');
  await dialog.locator('textarea').fill('Restore the picture and retest both sources');
  await dialog.getByLabel('Return date').fill('2030-04-20');
  await dialog.getByTestId('save-handover-event').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Return owner')).toHaveValue('');
  await dialog.getByLabel('Return owner').selectOption({ label: 'Terry Tech' });
  await fit(page);
  await dialog.getByTestId('save-handover-event').click();
  await expect(dialog).toBeHidden();
  await expect(button('Record handover')).toBeDisabled();
  await expect(page.getByTestId('job-handover')).toContainText('Blocked');
  await expect(page.getByTestId('handover-punch')).toContainText('Blocks use');
  await expect(page.getByTestId('handover-punch')).toContainText('Terry Tech');
  await action('Resolve', 'Restored the picture and confirmed both inputs.');
  await expect(button('Record handover')).toBeEnabled();
  await button('Add item').click();
  await dialog.locator('textarea').fill('Straighten the wall plate');
  await dialog.getByLabel('Return owner').selectOption({ label: 'Terry Tech' });
  await dialog.getByLabel('Return date').fill('2030-04-22');
  await fit(page);
  await dialog.getByTestId('save-handover-event').click();
  await expect(dialog).toBeHidden();
  await button('Record handover').click();
  await dialog.locator('textarea').fill('Client played music and switched back to the TV.');
  await expect(dialog.getByTestId('save-handover-event')).toBeDisabled();
  await dialog.getByRole('checkbox').click();
  await dialog.getByTestId('save-handover-event').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('job-handover')).toContainText('Handed over');
  await expect(page.getByTestId('handover-punch')).toContainText('Terry Tech');
  await page.getByTestId('job-handover').evaluate(e => e.scrollIntoView({ block: 'start' }));
  await capture(page, 'completed-' + info.project.name);
  expect(privateReads).toHaveLength(0);
  await button('Review job profit').click();
  const profit = page.getByTestId('profit-review');
  await expect(profit).toContainText('Provisional');
  await fit(page);
  const values = {
    'Estimated sales before tax': '12000', 'Estimated equipment cost': '5300', 'Estimated labor cost': '1500.75',
    'Equipment and materials': '5500', 'Direct labor': '1700', 'Inbound freight': '115', 'Other direct costs': '0',
    'Return shipping and fees': '0', 'Vendor credits received': '0', 'Number of extra visits': '1',
    'Sales tax in recorded sales': '500', 'Extra trip expenses': '35',
    'Records checked': 'Sample supplier and project statements',
    'Why did profit change?': 'An extra amplifier required a second visit.',
    'What to allow for in future estimates': 'Check amplifier capacity before installation.',
  };
  for (const [label, text] of Object.entries(values)) await profit.getByLabel(label, { exact: true }).fill(text);
  await button('Save private draft').click();
  await expect(profit).toBeHidden();
  await button('Review job profit').click();
  await expect(profit.getByLabel('Estimated labor cost')).toHaveValue('1500.75');
  await page.keyboard.press('Escape');
  await expect(profit).toBeHidden();
  await action('Resolve', 'Aligned and secured the plate.');
  await button('Finish punch work').click();
  await dialog.getByTestId('save-handover-event').click();
  await expect(page.getByTestId('handover-punch')).toContainText('Completed');
  await button('Review job profit').click();
  await expect(profit).toContainText('Records changed');
  await profit.getByRole('checkbox').click();
  await button('Reconcile review').click();
  await expect(profit).toBeHidden();
  await button('Review job profit').click();
  await expect(profit).toContainText('Reconciled');
  await expect(profit).toContainText('An extra amplifier required a second visit.');
  await expect(profit).toContainText('$4,650');
  await fit(page);
  await capture(page, 'owner-' + info.project.name);
});

test('field team sees no private review or request and the closeout fits small screens', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 832 } : { width: 820, height: 932 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await login(page, 'tech@e2e.test');
  const id = await isolatedJob();
  let requested = false;
  page.on('request', request => { if (request.url().includes('/profitability')) requested = true; });
  await page.goto('/projects/' + id + '?tab=closeout');
  await expect(page.getByTestId('job-handover')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review job profit' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record handover' })).toHaveCount(0);
  expect(requested).toBe(false);
  await fit(page);
  expect((await page.request.get('/api/money/jobs/' + id + '/profitability')).status()).toBe(403);
});

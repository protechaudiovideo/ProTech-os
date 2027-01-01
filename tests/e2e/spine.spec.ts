import { revealCrmControl } from './crm-sections';
// The job spine in the browser (docs/features/platform-spine.md): the CRM job hub with its tabs and the
// "Job: <name> · <customer>" link on a module's project page, and Admin → Business rules.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function theaterJobId(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as Array<{ id: string; name: string }>).find((p) => p.name === 'Theater')!.id;
}

test('the job hub shows a linked materials list, and the list links back to its job', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const jobId = await theaterJobId(page);
  const name = `Theater materials ${info.project.name}`;
  const created = await page.request.post('/api/projects/projects', { data: { name } });
  expect(created.status()).toBe(201);
  const list = await created.json();
  expect((await page.request.post(`/api/projects/projects/${list.id}/items`, { data: { itemName: `Sonos Amp ${info.project.name}`, qtyRequired: 2, location: 'Basement Rack', lastUpdatedStatus1: 'NextFab' } })).status()).toBe(201);
  expect((await page.request.post(`/api/projects/projects/${list.id}/items`, { data: { itemName: 'Screen', qtyRequired: 1, location: 'Theater' } })).status()).toBe(201);
  expect((await page.request.put(`/api/jobs/links/projects/${list.id}`, { data: { coreProjectId: jobId } })).ok()).toBe(true);

  await page.goto(`/projects/${jobId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');
  await expect(page.getByTestId(`link-module-projects-${list.id}`)).toBeVisible();
  await expect(page.getByText('$25,499.99')).toBeVisible(); // admins see the price
  await revealCrmControl(page, 'tab-job-equipment');
  await page.getByTestId('tab-job-equipment').click();
  const row = page.locator('tr', { hasText: `Sonos Amp ${info.project.name}` });
  await expect(row).toBeVisible();
  await expect(row.getByText('NextFab')).toBeVisible();
  for (const tab of ['time', 'packages', 'documents']) {
    await revealCrmControl(page, `tab-job-${tab}`);
    await expect(page.getByTestId(`tab-job-${tab}`)).toBeVisible();
  }
  await revealCrmControl(page, 'tab-job-documents');
  await page.getByTestId('tab-job-documents').click();
  await expect(page.getByText('Sign documents', { exact: true })).toBeVisible();
  const documents = await page.request.get(`/api/jobs/${jobId}/documents`);
  expect(documents.ok()).toBe(true);
  const { sign } = await documents.json() as { sign: Array<{ id: string }> };
  expect(Array.isArray(sign)).toBe(true);
  const noDocuments = page.getByText('No Sign documents linked to this job.', { exact: true });
  if (sign.length === 0) await expect(noDocuments).toBeVisible();
  else await expect(noDocuments).toHaveCount(0);
  await expect(page.locator('a[href^="/sign/documents/"]')).toHaveCount(sign.length);
  for (const doc of sign) await expect(page.locator(`a[href="/sign/documents/${doc.id}"]`)).toBeVisible();

  // Into the module and back: the materials list shows its job.
  await revealCrmControl(page, 'tab-job-equipment');
  await page.getByTestId('tab-job-equipment').click();
  await page.getByTestId(`link-open-materials-${list.id}`).click();
  await expect(page.getByTestId('link-job')).toHaveText('Project Details');
  await expect(page.getByTestId('button-change-job')).toBeVisible();
  await expect(page.getByTestId('link-project-photos')).toHaveAttribute('href', `/photos/job-${jobId}`);
  await expect(page.getByTestId('link-rack-layout')).toHaveAttribute('href', '/rack-builder/jobs/' + jobId);
  await expect(page.getByRole('button', { name: 'Network Planner' })).toHaveCount(0);
  const materials = page.url();
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  const room = page.getByTestId('project-rooms').getByRole('button', { name: /Basement Rack/ });
  await room.click();
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('link-project-photos').click();
  await expect(page.getByTestId('photo-project-page')).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(materials);
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await page.goForward();
  await expect(page.getByTestId('photo-project-page')).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(materials);
  // This link signals a push with a synthetic popstate. It should also lead back here.
  await page.getByTestId('link-job').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${jobId}$`));
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');

  await back.click();
  await expect(page).toHaveURL(materials);
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${jobId}(?:[?].*)?$`));
  // No horizontal scroll on the hub (phone-first).
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('a technician sees the job hub without prices and cannot change job links', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const jobId = await theaterJobId(page);
  await page.goto(`/projects/${jobId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');
  await expect(page.getByText('$25,499.99')).toHaveCount(0);
  await revealCrmControl(page, 'tab-job-equipment');
  await expect(page.getByTestId('tab-job-equipment')).toBeVisible();
  await expect(page.getByTestId('tab-crm-job-links')).toHaveCount(0);
});

test('an admin edits a business rule and puts it back to the default', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/business-rules');
  await expect(page.getByTestId('text-page-title')).toHaveText('Business rules');
  const labor = page.getByTestId('card-rule-laborRates');
  await expect(labor.getByTestId('rule-value-withAlmanCents')).toHaveText('$295');
  await expect(labor.getByTestId('rule-value-changeOrderTechnicianCents')).toHaveText('$125/hr per tech · max 2');
  await expect(labor.getByTestId('rule-value-changeOrderPerTechCents')).toHaveText('$125');
  await labor.getByTestId('button-edit-rule-laborRates').click();
  const fixedRate = labor.locator('#rule-changeOrderTechnicianCents');
  await expect(fixedRate).toHaveValue('$125/hr per tech · max 2');
  await expect(fixedRate).not.toBeEditable();
  await labor.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('card-rule-shipTo').getByText('1800 N American St')).toBeVisible();

  const card = page.getByTestId('card-rule-cardSplit');
  await card.getByTestId('button-edit-rule-cardSplit').click();
  await card.getByTestId('input-thresholdCents').fill(info.project.name === 'phone' ? '6500' : '6000');
  await card.getByTestId('button-save-rule-cardSplit').click();
  await expect(card.getByTestId('rule-value-thresholdCents')).toHaveText(info.project.name === 'phone' ? '$6,500' : '$6,000');
  await card.getByTestId('button-edit-rule-cardSplit').click();
  await card.getByRole('button', { name: 'Use default' }).click();
  await expect(card.getByTestId('rule-value-thresholdCents')).toHaveText('$5,000');
});

test('business rules are admin only', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/admin/business-rules');
  await expect(page.getByTestId('button-sidebar-toggle')).toBeVisible();
  await expect(page.getByTestId('card-rule-laborRates')).toHaveCount(0);
});

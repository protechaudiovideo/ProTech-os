import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({ locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce' });
const base = '/api/crm/inquiries';
const fits = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
};

test('checks source gaps, reviews conflicting identities and a separate property, and keeps the original after refresh', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const name = 'Jordan Reed ' + info.project.name;
  const email = info.project.name + '@reed.fixture';
  const tel = phone ? '2675550172' : '2675550171';
  const requestId = 'review-' + info.project.name;
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 960 });
  await login(page, 'admin@e2e.test');
  const headers = { Origin: new URL(page.url()).origin };
  const capture = async (sourceId: string, channel: string, facts: object) => {
    const saved = await page.request.post(base, {
      headers,
      data: { channel, sourceId, receivedAt: new Date().toISOString(), facts },
    });
    expect(saved.status()).toBe(201);
    return saved.json();
  };
  const linked = await capture(requestId + '-form', 'website', {
    name,
    email,
    phone: tel,
    work: 'Network and shades',
    address1: '20 ' + info.project.name + ' Road',
  });
  const review = await capture(requestId, 'email', {
    name,
    email,
    address1: '25 ' + info.project.name + ' Road',
    message: 'Different property. Please call.',
  });
  expect(review.state).toBe('review');
  await page.goto('/pipeline');
  const status = page.getByTestId('inquiry-status');
  await expect(status).toContainText('0 of 4 sources connected');
  await page.getByTestId('inquiry-sources-link').click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Inquiry sources');
  await expect(page.getByTestId('inquiry-source-email')).toContainText('Never');
  await page.getByRole('button', { name: 'Set up Sales email' }).click();
  await expect(page.getByRole('button', { name: 'Enable source' })).toBeDisabled();
  await page.getByLabel('Gmail label').fill('Fixture sales');
  await expect(page.getByRole('button', { name: 'Preview recent mail' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'All inquiries' }).click();
  await page.getByRole('button', { name: 'Needs review' }).click();
  await page.getByLabel('Filter by source').selectOption('email');
  await page.getByTestId('inquiry-' + review.id).click();
  await expect(page.getByText('Different property. Please call.')).toBeVisible();
  await fits(page);
  await page.getByLabel('Next step').selectOption('new_lead');
  await expect(page.getByRole('button', { name: 'Create lead' })).toBeDisabled();
  await page.getByLabel('Contact', { exact: true }).selectOption(linked.customerId);
  await page.getByRole('button', { name: 'Create lead' }).click();
  await expect(page.getByText('Where does this belong?')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Different property. Please call.')).toBeVisible();
  const checked = await (await page.request.get(base + '/' + review.id)).json();
  expect(checked.leadId).toBeTruthy();
  expect(checked.leadId).not.toBe(linked.leadId);
  expect(checked.customerId).toBe(linked.customerId);
  expect(checked.state).toBe('lead');
  await fits(page);
});

test('records a manual message, resolves it to an existing lead and shows the related request', async ({
  page,
}, info) => {
  const tag = info.project.name;
  await login(page, 'va@e2e.test');
  const email = tag + '@channel.fixture';
  const headers = { Origin: new URL(page.url()).origin };
  const saved = await page.request.post(base, {
    headers,
    data: {
      channel: 'website',
      sourceId: 'first-' + tag,
      receivedAt: new Date().toISOString(),
      facts: { name: 'Cam Reed ' + tag, email, work: 'Outdoor audio' },
    },
  });
  const { customerId, leadId, id } = await saved.json();
  await page.goto('/pipeline?inquiries=all');
  await page.getByRole('button', { name: 'Log inquiry' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Source', { exact: true }).selectOption('email');
  await form.getByLabel('Original message ID').fill('mail-' + tag);
  await form.getByLabel('Email', { exact: true }).fill('another-' + email);
  await form.getByLabel('Original request').fill('Please call about the outdoor speakers.');
  await form.getByRole('button', { name: 'Save inquiry' }).click();
  await page.getByLabel('Next step').selectOption('attach');
  await page.getByText('Find another contact').click();
  await page.getByLabel('Search by name, email or phone').fill(email);
  await page.getByText('Cam Reed ' + tag, { exact: true }).click();
  await expect(page.getByLabel('Contact', { exact: true })).toHaveValue(customerId);
  await page.getByLabel('Open lead').selectOption(leadId);
  await page.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByText('Requests for this work')).toBeVisible();
  await page.getByTestId('inquiry-' + id).click();
  await expect(page.getByText('Outdoor audio', { exact: true })).toBeVisible();
  await fits(page);
  for (const width of [320, 820]) {
    await page.setViewportSize({ width, height: 830 });
    await page.goto('/pipeline?inquiries=sources');
    await expect(page.getByTestId('inquiry-source-website')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set up Website' })).toHaveCount(0);
    await fits(page);
  }
});

test('Route to Service links a repeat text to the same open ticket as the original email', async ({ page, isMobile }, info) => {
  await login(page, 'admin@e2e.test');
  const tag = info.project.name;
  const name = 'Service review ' + tag;
  const phone = isMobile ? '2675550142' : '2675550141';
  const email = 'help-' + tag + '@service.fixture';
  const message = 'The kitchen speakers stopped working.';
  const receivedAt = new Date().toISOString();
  const headers = { Origin: new URL(page.url()).origin };
  const create = async (path: string, data: object) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const site = '17 Sample Road';
  const client = await create('/api/crm/customers', { displayName: name, email, phone, property: { address1: site } });
  const first = await create(base, { channel: 'email', sourceId: 'help-' + tag, receivedAt, facts: { email, message } });
  const repeat = await create(base, {
    channel: 'text',
    sourceId: 'repeat-' + tag,
    receivedAt,
    facts: { name, phone, message, intent: 'unknown' },
  });
  expect(first.ticketId).toBeTruthy();
  expect(repeat.state).toBe('review');
  await page.goto('/pipeline?inquiry=' + repeat.id);
  await page.getByLabel('Next step').selectOption({ label: 'Route to Service' });
  const submit = page.getByRole('button', { name: 'Route to Service', exact: true });
  await expect(submit).toBeDisabled();
  await expect(page.getByText('Service reuses a matching open ticket or creates a new one.')).toBeVisible();
  await page.getByLabel('Contact', { exact: true }).selectOption(client.id);
  await expect(submit).toBeDisabled();
  await page.getByLabel('Property', { exact: true }).selectOption({ label: site });
  await expect(submit).toBeEnabled();
  expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await fits(page);
  await submit.click();
  const ticket = page.getByRole('link', { name: 'Service ticket', exact: true });
  await expect(ticket).toHaveAttribute('href', '/service/tickets/' + first.ticketId);
  await page.reload();
  await expect(ticket).toHaveAttribute('href', '/service/tickets/' + first.ticketId);
  await expect(page.getByTestId('inquiry-' + first.id)).toBeVisible();
  await expect(page.getByTestId('inquiry-' + repeat.id)).toBeVisible();
  await fits(page);
});

test('field viewers cannot see the original inbox or configure a source', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/pipeline');
  await expect(page.getByTestId('board-pipeline')).toBeVisible();
  await expect(page.getByTestId('inquiry-status')).toHaveCount(0);
  await page.goto('/pipeline?inquiries=all');
  await expect(page.getByRole('alert')).toContainText('access to inquiries');
  expect((await page.request.get(base + '/status')).status()).toBe(403);
});

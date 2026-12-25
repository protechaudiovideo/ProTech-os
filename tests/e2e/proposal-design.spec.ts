// Exercise the client reader and staff presentation on both devices. Link-only publication never emails a client.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function publish(staff: Page, run: string) {
  const headers = { Origin: new URL(staff.url()).origin };
  async function post(path: string, data: object) {
    const response = await staff.request.post(path, { headers, data });
    await expect(response).toBeOK();
    return response.json();
  }
  const made = await post('/api/crm/customers', {
    displayName: 'Lakeview Residence', email: `lakeview-${run}@example.test`,
    property: { address1: '5 Pine Rd', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: made.id ?? made.customer.id, name: 'Home theater and family room audio',
    crew: 'with_alman', paymentTermsKey: 'standard',
  });
  const { revision } = await (await staff.request.get('/api/proposals/workspace')).json();
  const lines = [
    { id: 'ln_tv', imageUrl: '', name: '77 inch OLED TV', manufacturer: 'LG', model: 'OLED77', quantity: 1, priceCents: 300_000, costCents: 220_000, laborHours: 2, location: 'Family room', system: 'Video' },
    { id: 'ln_arc', name: 'Sonos Arc soundbar', manufacturer: 'Sonos', model: 'ARC', quantity: 1, priceCents: 99_900, costCents: 75_000, laborHours: 1, location: 'Family room', system: 'Audio', optional: true, selected: false },
    { id: 'ln_setup', kind: 'labor', name: 'System setup and walkthrough', quantity: 1, priceCents: 29_500, taxable: false },
  ];
  const patch = {
    lines, scope: 'Project Overview\n\nMount the display above the family room fireplace.',
  };
  await post('/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch }, revision });
  await post(`/api/proposals/os/quotes/${quoteId}/apply-rules`, {});
  const { url, sends } = await post(`/api/client-portal/proposals/${quoteId}/link`, {});
  expect(sends).toEqual([]);
  return { path: new URL(url).pathname, quoteId: quoteId as string };
}

test('a sent link scrolls, while the presenter can navigate privately between sections', async ({ browser, page }, info) => {
  const staff = await browser.newPage({ viewport: page.viewportSize()! });
  try {
    await login(staff, 'admin@e2e.test');
    const {path,quoteId} = await publish(staff, info.project.name);
    await page.goto(path);
    const cover = page.getByTestId('section-cover');
    await expect(cover).toBeVisible();
    await cover.locator('img.is-current').evaluate((img: HTMLImageElement) => img.decode());
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path: info.outputPath('client.png'), animations:'disabled', scale:'css'});
    await expect(page.getByTestId('button-review-sign')).toHaveText('Accept & Pay');
    await expect(page.getByTestId('card-included')).not.toContainText(/Mobilization|Project management/i);
    await page.getByTestId('card-included').evaluate(el=>el.scrollIntoView());
    await page.screenshot({path: info.outputPath('products.png'), animations:'disabled', scale:'css'});
    await page.getByRole('button', {name:'View pricing'}).click();
    const summary = page.getByTestId('card-investment');
    await expect(summary).toBeInViewport();
    await expect(summary).toContainText('Project Mobilization, Logistics & Closeout');
    await expect(page.locator('#pdoc-investment')).toBeInViewport();
    await page.screenshot({path: info.outputPath('pricing.png'), animations:'disabled', scale:'css'});
    await expect(summary.getByRole('rowheader').nth(1)).toHaveText('Installation & labor');
    await expect(page.getByTestId('summary-plan')).toContainText('Recommended · Not selected');
    const total = await page.getByTestId('text-total').innerText();
    const priority = page.getByTestId('plan-p1');
    const none = page.getByTestId('plan-none');
    const frequency = page.getByLabel('Support billing frequency');
    await expect(none).toHaveAttribute('tabindex', '0');
    await priority.click();
    await expect(page.getByTestId('text-total-updated')).toBeVisible();
    await expect(page.getByTestId('summary-plan')).toContainText('$1,825.20/year');
    await frequency.selectOption('monthly');
    await expect(page.getByTestId('text-total-updated')).toBeVisible();
    await expect(page.getByTestId('summary-plan')).toContainText('$169.00/month');
    await priority.press('Space');
    await expect(frequency).toHaveValue('monthly');
    await priority.click();
    await expect(frequency).toHaveValue('monthly');
    await priority.press('End');
    await expect(none).toBeFocused();
    await expect(none).toHaveAttribute('aria-checked', 'true');
    await expect(frequency).toBeHidden();
    await none.press('ArrowDown');
    await expect(page.getByTestId('plan-p0')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(priority).toBeFocused();
    await expect(priority).toHaveAttribute('aria-checked', 'true');
    await expect(none).toHaveAttribute('tabindex', '-1');
    await expect(frequency).toHaveValue('annual');
    await expect(page.getByTestId('text-total-updated')).toBeVisible();
    await expect(page.getByTestId('text-total')).toHaveText(total);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await staff.goto('/proposals/quotes/'+quoteId+'?tab=overview');
    await staff.getByRole('button', {name:'Present', exact:true}).click();
    await expect(staff).toHaveURL('/proposals/quotes/'+quoteId+'/preview?present=scroll');
    await expect(staff.getByRole('main', {name:'Scrolling proposal'})).toBeVisible();
    await expect(staff.getByTestId('bar-accept')).toHaveCount(0);
    await staff.getByRole('button',{name:'Switch to animated slides'}).click();
    await staff.getByRole('button',{name:'Explore proposal'}).click();
    await expect(staff.getByRole('button',{name:'Next section'})).toBeVisible();
    await expect(staff.locator('[data-chapter]')).toHaveCount(1);
    await staff.getByRole('button',{name:'Contents', exact:true}).click();
    const contents = staff.getByRole('dialog', { name: 'Proposal contents' });
    await expect(contents).toHaveCSS('background-color', /^rgb\(/);
    await expect(contents).toHaveCSS('backdrop-filter', 'none');
    await contents.getByRole('button',{name:/Products/}).click();
    await expect(staff.getByTestId('card-included')).toBeVisible();
    await expect(staff.getByTestId('bar-accept')).toHaveCount(0);
    await staff.locator('[data-chapter] header img').evaluate((img: HTMLImageElement) => img.decode());
    await staff.screenshot({path: info.outputPath('slides.png'), animations:'disabled', scale:'css'});
    await staff.keyboard.press('Escape');
    await expect(staff.getByRole('link',{name:'Back to editor'})).toBeVisible();
  } finally { await staff.close(); }
});

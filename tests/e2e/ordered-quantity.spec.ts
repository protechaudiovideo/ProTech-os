import { expect } from '@playwright/test';
import { login } from './login';
import { siteTest } from './schedule-sites';

siteTest('PRJ-054 saves partial orders, zero and untouched defaults from Item Details', async ({ page, sites, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: isMobile ? 852 : 940 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'pm@e2e.test');
  const projects = await (await page.request.get('/api/projects/projects')).json();
  const project = projects.find((p: { coreProjectId: string }) => p.coreProjectId === sites.confirmed);
  const options = '/api/projects/dropdown-options';
  const statuses = await (await page.request.get(options)).json();
  const hasOrdered = statuses.some((o: { type: string; value: string; isActive: boolean }) =>
    o.type === 'status' && o.value === 'Ordered' && o.isActive);
  const added = !hasOrdered && await (await page.request.post(options, { data: { type: 'status', value: 'Ordered' } })).json();
  try {
    for (const [ordered, required] of [[2, 5], [0, 5], [undefined, 5], [undefined, 7]] as const) {
      const result = await page.request.post(`/api/projects/projects/${project.id}/items`, {
        data: { itemName: 'Ceiling speaker', system: 'Audio', location: 'Den', qtyRequired: 5, qtyOrdered: 0, lastUpdatedStatus1: 'Not Ordered' },
      });
      expect(result.status()).toBe(201);
      const { id } = await result.json();
      await page.goto('/jobs/projects/' + project.id);
      if (isMobile) await page.getByTestId('button-view-' + id).filter({ visible: true }).click();
      else {
        await page.getByTestId('button-item-menu-' + id).click();
        await page.getByRole('menuitem', { name: 'View Details' }).click();
      }
      const drawer = page.getByRole('dialog');
      const qty = drawer.getByTestId('input-qty-ordered');
      await expect(drawer.getByTestId('input-qty-required')).toHaveValue('5');
      if (required !== 5) await drawer.getByTestId('input-qty-required').fill(String(required));
      await qty.focus();
      if (ordered !== undefined) {
        await qty.clear();
        await qty.fill(String(ordered));
      }
      await drawer.getByTestId('select-status-1').click();
      await page.getByTestId('option-ordered').click();
      const url = '/api/projects/items/' + id;
      const saved = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === 'PATCH');
      await drawer.getByTestId('button-save-item').click();
      const response = await saved;
      expect(response.status()).toBe(200);
      const stored = await (await page.request.get(url)).json();
      await expect(qty).toHaveValue(String(stored.qtyOrdered));
      if (ordered === 2 && process.env.ORDER_PROOF) {
        await page.evaluate(() => document.fonts.ready);
        await drawer.getByTestId('select-status-1').evaluate(el => el.scrollIntoView({ block: 'center' }));
        const path = process.env.ORDER_PROOF + '/' + info.project.name;
        await drawer.screenshot({ path: path + '-drawer.png', animations: 'disabled', scale: 'css' });
        await page.screenshot({ path: path + '.png', animations: 'disabled', scale: 'css' });
      }
      expect(response.request().postDataJSON().qtyOrdered).toBe(ordered);
      expect(stored).toMatchObject({ lastUpdatedStatus1: 'Ordered', qtyRequired: required, qtyOrdered: ordered ?? required });
      const readiness = await (await page.request.get(`/api/lifecycle/jobs/${sites.confirmed}/readiness`)).json();
      expect(readiness.lines).toContainEqual(expect.objectContaining({
        id, ready: false, inTransit: ordered ?? required, short: required - (ordered ?? required), verifyQuantity: ordered === 0,
      }));
    }
  } finally {
    if (added) expect((await page.request.delete(options + '/' + added.id)).ok()).toBe(true);
  }
});

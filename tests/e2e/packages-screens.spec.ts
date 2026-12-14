// Screenshots of the Packages module (ProTrack) for Ben (D-45 redesign): the list, a package, select mode and
// Returns on a phone (393×852 @2x) in light and dark, and the list and a package on desktop. Seeds eight realistic
// packages across statuses on the fresh e2e database first.
//
// PKG_SHOTS=after npx playwright test tests/e2e/packages-screens.spec.ts --project=desktop
// saves docs/design-system/screens/packages-after-*.png. Skipped unless PKG_SHOTS is set. (The packages-before-*
// shots were taken the same way from the card list before the redesign: its sheet, and long-press select.)
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

const MODE = process.env.PKG_SHOTS ?? '';
test.skip(!MODE, 'set PKG_SHOTS=after to save docs/design-system/screens/packages-after-*.png');
test.use({ timezoneId: 'America/New_York' });

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(`/api/protrack${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, path, body });
}

/** A cardboard-box photo drawn in the browser and saved on the package (the app's own upload path). */
async function addPhoto(page: Page, id: string | null, hue: number) {
  await page.evaluate(async ({ id, hue }) => {
    const c = document.createElement('canvas');
    c.width = 480; c.height = 360;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 480, 360);
    grad.addColorStop(0, `hsl(${hue} 45% 62%)`); grad.addColorStop(1, `hsl(${hue} 40% 42%)`);
    g.fillStyle = grad; g.fillRect(0, 0, 480, 360);
    g.fillStyle = 'hsl(30 30% 30% / .35)'; g.fillRect(0, 160, 480, 40);
    g.fillStyle = '#f4f1ea'; g.fillRect(300, 230, 140, 90);
    g.fillStyle = '#333'; for (let i = 0; i < 6; i++) g.fillRect(312, 244 + i * 11, 90 - i * 8, 4);
    const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
    const meta = await (await fetch('/api/protrack/uploads/request-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'box.png', size: blob.size, contentType: 'image/png' }) })).json();
    await fetch(meta.uploadURL, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/png' } });
    // No package: a received photo waiting to be linked.
    await fetch(id ? `/api/protrack/packages/${id}/photos` : '/api/protrack/unassigned-photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoUrl: meta.objectPath, notes: null }) });
  }, { id, hue });
}

const today = () => new Date().toISOString();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

/** Eight packages as ProTech has them, across statuses, plus one return. Returns their ids by name. */
async function seed(page: Page) {
  const ids: Record<string, string> = {};
  const snap = (await api(page, 'POST', '/labels', { name: 'Snap One', color: '#3b82f6' })).body;
  const adi = (await api(page, 'POST', '/labels', { name: 'ADI', color: '#f97316' })).body;
  const make = async (key: string, body: Record<string, unknown>, after: { status?: string; eta?: string; label?: string; photo?: number; location?: string; ship?: string } = {}) => {
    const p = (await api(page, 'POST', '/packages', body)).body;
    ids[key] = p.id;
    if (after.eta) await api(page, 'PATCH', `/packages/${p.id}`, { estimatedDelivery: after.eta });
    if (after.ship) await api(page, 'PATCH', `/packages/${p.id}`, { deliveryLocation: after.ship });
    if (after.label) await api(page, 'POST', `/packages/${p.id}/labels/${after.label}`);
    if (after.photo != null) await addPhoto(page, p.id, after.photo);
    if (after.status) await api(page, 'PATCH', `/packages/${p.id}/status`, { status: after.status, processedLocation: after.location });
    return p.id as string;
  };
  await make('amp', { trackingNumber: '1Z999AA10123456784', carrier: 'ups', name: 'Sonos Amp (2)', poNumber: 'Smith residence' }, { status: 'out_for_delivery', eta: today(), label: snap.id, ship: 'Staples' });
  await make('switch', { trackingNumber: '771234567890', carrier: 'fedex', name: 'Araknis AN-220 switch', poNumber: 'Hadley-Whitmore' }, { status: 'in_transit', eta: inDays(1), label: snap.id, ship: 'Staples' });
  await make('speakers', { trackingNumber: '9400111899223344556677', carrier: 'usps', name: 'Origin D69 in-ceiling speakers (8)', poNumber: 'Garcia' }, { status: 'in_transit', eta: inDays(2), ship: "Ben's House" });
  await make('screws', { trackingNumber: '1Z999AA10123456785', carrier: 'ups', name: 'Rack screws', poNumber: 'Business Expenses' }, {});
  await make('core', { trackingNumber: '771234567891', carrier: 'fedex', name: 'Control4 CORE 5 controller', poNumber: 'Smith residence' }, { status: 'delivered', label: adi.id, photo: 28, ship: 'Staples' });
  await make('plates', { trackingNumber: '1Z999AA10123456786', carrier: 'ups', name: 'Wall plates and keystones', poNumber: 'Garcia' }, { status: 'delivered', ship: 'On Site' });
  await make('episode', { trackingNumber: '771234567892', carrier: 'fedex', name: 'Episode 70V amp', poNumber: 'Lopez kitchen' }, { status: 'exception', ship: 'Staples' });
  await make('luma', { trackingNumber: '1Z999AA10123456787', carrier: 'ups', name: 'Luma 4K bullet camera', poNumber: 'Hadley-Whitmore' }, { photo: 34, status: 'processed', location: 'locker' });
  const ret = (await api(page, 'POST', '/packages', { trackingNumber: '1Z999AA10123456788', carrier: 'ups', name: 'Dented Sonos Port', poNumber: 'RMA-55120' })).body;
  await api(page, 'PATCH', `/packages/${ret.id}`, { deliveryLocation: 'Snap One' });
  await api(page, 'POST', `/packages/${ret.id}/return`, { isReturn: true });
  ids.ret = ret.id;
  await addPhoto(page, null, 22);
  return ids;
}

test('packages screens for Ben, phone light and dark, desktop', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run makes every size');
  test.setTimeout(300_000);
  const phone = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const desktop = { viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
  let ids: Record<string, string> = {};
  const runs: Array<{ size: 'phone' | 'desktop'; theme: 'light' | 'dark' }> = [
    { size: 'phone', theme: 'light' }, { size: 'phone', theme: 'dark' }, { size: 'desktop', theme: 'light' }, { size: 'desktop', theme: 'dark' },
  ];
  for (const run of runs) {
    const ctx = await browser.newContext({ ...(run.size === 'phone' ? phone : desktop), colorScheme: run.theme, timezoneId: 'America/New_York' });
    await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), run.theme);
    const page = await ctx.newPage();
    await login(page, 'tech@e2e.test');
    await page.goto('/protrack');
    if (!ids.amp) ids = await seed(page);
    await page.goto('/protrack');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(600);
    const name = (what: string) => `docs/design-system/screens/packages-${MODE}-${what}-${run.size}-${run.theme}.png`;
    const shot = (what: string) => page.screenshot({ path: name(what) });

    await shot('list');
    {
      await page.getByTestId(`list-row-package-${ids.core}`).click();
      await expect(page.getByTestId('text-detail-name')).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(700);
      await shot('detail');
      if (run.size === 'phone') {
        // The rest of the package, scrolled.
        await page.getByTestId('package-detail-scroll').evaluate((el) => el.scrollTo(0, 620));
        await page.waitForTimeout(300);
        await shot('detail-more');
      }
      await page.getByTestId('button-detail-back').click();
      await page.waitForTimeout(400);
      await page.getByTestId('button-select').click();
      await page.getByTestId(`list-row-package-${ids.switch}`).click();
      await page.getByTestId(`list-row-package-${ids.core}`).click();
      await page.waitForTimeout(300);
      await shot('select');
      await page.getByTestId('button-select-cancel').click();
    }
    await page.goto('/protrack/returns');
    await expect(page.getByTestId('text-returns-title')).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(400);
    await shot('returns');
    await page.goto('/protrack/photos');
    await expect(page.getByTestId('text-photos-title')).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(400);
    await shot('photos');
    await ctx.close();
  }
});

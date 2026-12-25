import { expect, test, type Page } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

const actions = [
  { tab: 'invoices', trigger: 'Send back', submit: 'Send back', path: '/api/money/milestones/m1/decide', decision: 'decline' },
  { tab: 'closeout', trigger: 'Client declined', submit: 'Record decline', path: '/api/money/jobs/demo/closeout/plan', decision: 'declined' },
  { tab: 'change-orders', trigger: 'Send back', submit: 'Send back', path: '/api/lifecycle/change-orders/co1/decline', decision: null },
];

// Even authentication is synthetic. Only static page resources can reach the server.
async function mockJob(page: Page, baseURL: string) {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'reviewer', name: 'Alex Park', email: 'reviewer@example.invalid', isAdmin: true, role: 'admin',
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const permissions = { approve: true, finances: true, runsJobs: true, money: true };
  const stage = { key: 'install', label: 'Installation', blockers: [] };
  const data: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/notifications': { items: [], unread: 0 }, '/api/inbox/count': { open: 0 },
    '/api/crm/projects/demo': { id: 'demo', name: 'Living room audio', customerName: 'Sample household' },
    '/api/jobs/demo/summary': { counts: { changeOrderLines: 1, invoiceMilestones: 1 } },
    '/api/lifecycle/jobs/demo': { permissions, projectStage: 'Installation', stages: [stage], current: stage, blocking: [] },
    '/api/lifecycle/jobs/demo/change-orders': { permissions, changeOrders: [{
      id: 'co1', seq: 1, status: 'ready', totalCents: 24000,
      lines: [{ id: 'line1', kind: 'equipment', description: 'Speaker brackets', quantity: 2, unitPriceCents: 12000, totalCents: 24000 }],
    }] },
    '/api/proposals/os/jobs/demo/change-order-proposals': { links: [] },
    '/api/money/jobs/demo/billing': { invoices: [], payments: [], totals: { invoicedCents: 0, paidCents: 0, balanceCents: 0, overdueCents: 0 } },
    '/api/money/jobs/demo/invoices': {
      permissions, sources: { proposalHasSchedule: true }, schedule: { termsName: 'On completion', totalCents: 240000, totalSource: 'proposal' },
      milestones: [{ id: 'm1', seq: 1, label: 'Installation', status: 'not_invoiced', approvalStatus: 'pending',
        amountCents: 240000, percent: 100, dueSource: 'On completion', reminders: [] }],
      checks: { m1: [{ key: 'evidence', ok: true, label: 'Installation', detail: 'Complete' }] },
    },
    '/api/money/jobs/demo/handover': { access: {}, punch: [], blockers: [], history: [] },
    '/api/service/guides/demo': { guide: { equipment: [] }, remaining: [] },
    '/api/money/jobs/demo/closeout': { permissions, racks: [], openChangeOrders: [], lines: [], steps: [
      { key: 'register', label: 'Update service register', done: true },
      { key: 'final_invoice', label: 'Final installment', detail: 'Waiting for handover' },
    ] },
  };
  const writes: { method: string; path: string; body: unknown }[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    const { pathname, origin } = new URL(req.url());
    if (origin !== new URL(baseURL).origin) return route.abort();
    if (req.method() !== 'GET') {
      writes.push({ method: req.method(), path: pathname, body: req.postDataJSON() });
      return route.fulfill({ json: { ok: true } });
    }
    return pathname.startsWith('/api/') ? route.fulfill({ json: data[pathname] ?? [] }) : route.continue();
  });
  return writes;
}

for (const action of actions) {
  test(action.tab + ': dismissing a draft never submits, confirming submits exactly once', async ({ page, baseURL, isMobile }) => {
    const writes = await mockJob(page, baseURL!);
    await page.goto('/projects/demo?tab=' + action.tab);
    const button = page.getByRole('button', { name: action.trigger, exact: true });
    const dialog = page.getByRole('dialog');
    const note = dialog.getByRole('textbox', { name: /optional/i });
    const activate = (target: typeof button) => isMobile ? target.tap() : target.click();
    async function open(keyboard = false) {
      if (keyboard) await button.press('Enter');
      else await activate(button);
      await expect(dialog).toBeVisible();
      await expect(note).toHaveValue('');
    }

    for (const dismiss of ['Cancel', 'Escape', 'outside', 'Close']) {
      await open(dismiss === 'Escape');
      // A real pointer interaction waits for the opening animation. fill() alone can race the overlay.
      if (dismiss === 'outside') await activate(note);
      await note.fill('Discard this draft');
      if (dismiss === 'Escape') await page.keyboard.press('Escape');
      else if (dismiss === 'outside') {
        if (isMobile) await page.touchscreen.tap(5, 5);
        else await page.mouse.click(5, 5);
      } else await activate(dialog.getByRole('button', { name: dismiss, exact: true }));
      await expect(dialog, 'Dismiss via ' + dismiss).toHaveCount(0);
      if (dismiss === 'Escape') await expect(button).toBeFocused();
      expect(writes, dismiss + ' must not submit a decision').toEqual([]);
    }

    // The mocked GETs keep the original item available for the second confirmation.
    const expected = [];
    for (const value of ['Please recheck the quantity.', '']) {
      await open();
      if (value) await note.fill(value);
      await activate(dialog.getByRole('button', { name: action.submit, exact: true }));
      await expect(dialog).toHaveCount(0);
      const body = action.decision ? { decision: action.decision, note: value } : { note: value };
      expected.push({ method: 'POST', path: action.path, body });
      await expect.poll(() => writes).toEqual(expected);
    }
  });
}

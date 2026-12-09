// Proposals (Fieldline) in the browser: Fieldline's own end-to-end walkthrough (scripts/e2e.mjs, steps 1–9),
// run inside ProTech OS as a project manager, plus the role checks ProTech OS adds.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

/** Fieldline's API from inside the page (same origin, signed-in session). */
function api(page: Page, path: string, opts: { method?: string; body?: unknown } = {}) {
  return page.evaluate(
    async ([p, o]) => {
      const r = await fetch(p, { method: o.method ?? (o.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    },
    [`/api/proposals${path.slice('/api'.length)}`, opts] as const,
  );
}

async function command(page: Page, cmd: object) {
  const revision = (await api(page, '/api/workspace')).body.revision;
  const r = await api(page, '/api/workspace', { body: { command: cmd, revision } });
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body.selectedId as string;
}

test.describe.configure({ mode: 'serial' });

test('Fieldline walkthrough inside ProTech OS', async ({ page }, info) => {
  test.setTimeout(240_000);
  const run = info.project.name; // both browser projects share one database
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url()} :: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  const ids: Record<string, string> = {};

  await test.step('sign in and open Proposals from the module grid', async () => {
    await login(page, 'pm@e2e.test');
    await page.getByTestId('card-module-proposals').click();
    await expect(page).toHaveURL(/\/proposals\/overview$/);
    await expect(page.getByText('Open pipeline').first()).toBeVisible();
    // The catalog the walkthrough uses (Fieldline's seed had these sample products).
    for (const [name, sku, price] of [['Sonos Amp', 'SONOS-AMP', 69_900], ['Sonos Era 100', 'SONOS-ERA100', 24_900]] as const) {
      await command(page, { type: 'product.save', product: { name, sku, manufacturer: 'Sonos', priceCents: price, costCents: Math.round(price * 0.6), laborHours: 1, pricingStatus: 'verified', category: 'Audio' } });
    }
  });

  await test.step('1. create a client and an opportunity in the UI', async () => {
    await page.goto('/proposals/clients?new=1');
    await page.getByLabel('Name or company').fill(`E2E TEST Client ${run}`);
    await page.getByLabel('Email').fill(`e2e-client-${run}@example.test`);
    await page.getByRole('button', { name: 'Add client' }).last().click();
    await expect(page.getByText('Client added')).toBeVisible();
    await page.goto('/proposals/opportunities?new=1');
    await page.getByLabel('Client').selectOption({ label: `E2E TEST Client ${run}` });
    await page.getByLabel('Opportunity name').fill(`E2E TEST opportunity ${run}`);
    await page.getByLabel('Budget (USD, optional)').fill('12,500');
    await page.getByRole('button', { name: 'Create opportunity' }).click();
    await expect(page.getByRole('dialog').getByText('Proposals').first()).toBeVisible();
    const w = (await api(page, '/api/workspace')).body;
    ids.opportunity = w.opportunities.find((o: { name: string }) => o.name === `E2E TEST opportunity ${run}`).id;
    expect(ids.opportunity).toBeTruthy();
  });

  await test.step('1. search the catalog and import a price sheet (blank price → needs price)', async () => {
    await page.goto('/proposals/catalog');
    await expect(page.getByText('Sonos Amp').first()).toBeVisible();
    const csv = 'Brand,Model,Name,MSRP,Dealer cost,Install hours\nTestBrand,TB-100,E2E TEST Keypad,"$1,250.00",800,1.5\nTestBrand,TB-200,E2E TEST Sensor,,,0.5\n';
    const parsed = await page.evaluate(async (text) => {
      const fd = new FormData();
      fd.append('file', new File([text], 'sheet.csv', { type: 'text/csv' }));
      const r = await fetch('/api/proposals/catalog/parse', { method: 'POST', body: fd });
      return { status: r.status, body: await r.json() };
    }, csv);
    expect(parsed.status).toBe(200);
    expect(parsed.body.rows).toHaveLength(2);
    const imported = await api(page, '/api/catalog', {
      body: {
        importName: 'E2E sheet',
        products: [
          { manufacturer: 'TestBrand', sku: 'TB-100', name: 'E2E TEST Keypad', priceCents: 125000, costCents: 80000, laborHours: 1.5 },
          { manufacturer: 'TestBrand', sku: 'TB-200', name: 'E2E TEST Sensor', laborHours: 0.5 },
        ],
      },
    });
    expect(imported.body.added + imported.body.updated).toBe(2); // the other browser project may have imported them already
    const sensor = (await api(page, '/api/catalog?q=TB-200')).body.products[0];
    expect(sensor.pricingStatus).toBe('needs_price');
  });

  await test.step('2. import a Plaud-style transcript in Proposal Studio', async () => {
    await page.goto('/proposals/studio?import=1');
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Opportunity').selectOption(ids.opportunity!);
    await dlg.getByLabel('Title').fill('E2E TEST call');
    await dlg.getByLabel('Source', { exact: true }).selectOption('plaud-export');
    await dlg.getByLabel('Recording / source ID').fill(`E2E-plaud-${run}`);
    await dlg
      .getByLabel('Transcript text')
      .fill('Morgan  00:00:05\nThis is a fictional E2E TEST call. We want one Sonos Amp in the den and two Sonos Era 100 speakers in the office.\n\nAlex  00:00:30\nOne Sonos Amp in the den, two Era 100s in the office. Got it.');
    await dlg.getByRole('button', { name: 'Import transcript' }).click();
    await page.waitForURL(/\/proposals\/studio\/tr_/);
    await expect(page.getByText('S0001').first()).toBeVisible();
    ids.transcript = page.url().split('/studio/')[1]!.split('?')[0]!;
  });

  await test.step('2. a grounded draft through the agent API', async () => {
    const tool = async (name: string, args: object) => {
      const r = await api(page, '/api/agent', { body: { name, arguments: args } });
      expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
      return r.body.result;
    };
    const t = await tool('fieldline_transcript', { transcriptId: ids.transcript });
    const segs = (t.segments ?? t.session?.segments) as Array<{ id: string; text: string }>;
    const seg = (phrase: string) => segs.find((s) => s.text.includes(phrase))!.id;
    const amp = (await tool('fieldline_catalog', { query: 'Sonos Amp' })).products[0];
    const era = (await tool('fieldline_catalog', { query: 'Era 100' })).products[0];
    const rev = (await tool('fieldline_workspace', {})).revision;
    const draft = await tool('fieldline_draft_proposal', {
      transcriptId: ids.transcript,
      title: 'E2E TEST den and office audio',
      scope: 'Supply and install the audio equipment listed.',
      revision: rev,
      requestId: `e2e-draft-${run}`,
      items: [
        { productId: amp.id, quantity: 1, location: 'Den', system: 'Audio', segmentId: seg('Sonos Amp in the den'), evidence: 'one Sonos Amp in the den' },
        { productId: era.id, quantity: 2, location: 'Office', system: 'Audio', segmentId: seg('Era 100'), evidence: 'two Sonos Era 100 speakers in the office' },
      ],
    });
    ids.quote = draft.selectedId;
    ids.ampName = amp.name;
  });

  await test.step('3. edit quantity, save, reload; the document and agent agree on the total', async () => {
    await page.goto(`/proposals/quotes/${ids.quote}?tab=quoting`);
    const qty = page.getByLabel(`Quantity for ${ids.ampName}`);
    await qty.fill('3');
    await qty.press('Tab');
    await page.getByRole('button', { name: /^Save/ }).first().click();
    // Fieldline hides this status text on phones; it is still there for screen readers.
    await expect(page.getByText('All changes saved').first()).toBeAttached({ timeout: 10_000 });
    await page.reload();
    await expect(page.getByLabel(`Quantity for ${ids.ampName}`)).toHaveValue('3');
    const agent = (await api(page, '/api/agent', { body: { name: 'fieldline_proposal', arguments: { quoteId: ids.quote } } })).body.result;
    const doc = (await api(page, `/api/proposals?quoteId=${ids.quote}`)).body.current.document.totals.totalCents;
    expect(agent.totals?.totalCents ?? agent.quote?.totals?.totalCents).toBe(doc);
    await page.screenshot({ path: info.outputPath('proposals-editor.png'), fullPage: true });
  });

  await test.step('4. keyboard reorder with explicit move controls', async () => {
    await page.getByLabel('Group lines by').selectOption('none');
    await page.getByRole('button', { name: `Move ${ids.ampName} down` }).click();
    await expect(page.getByText('Unsaved', { exact: false }).first()).toBeAttached(); // hidden on phones, like the saved state
    await page.getByRole('button', { name: `Move ${ids.ampName} up` }).click();
  });

  await test.step('5. preserve, change, preserve again, compare', async () => {
    await page.goto(`/proposals/quotes/${ids.quote}?tab=review`);
    await page.getByRole('button', { name: 'Preserve fixed snapshot' }).click();
    await expect.poll(async () => (await api(page, `/api/proposals?quoteId=${ids.quote}`)).body.publications.length).toBe(1);
    const rev = (await api(page, '/api/workspace')).body.revision;
    await api(page, '/api/agent', { body: { name: 'fieldline_edit_proposal', arguments: { quoteId: ids.quote, summary: 'Updated summary for the E2E comparison.', revision: rev, requestId: `e2e-edit-${run}` } } });
    await page.reload();
    await page.getByRole('button', { name: 'Preserve fixed snapshot' }).click();
    await expect.poll(async () => (await api(page, `/api/proposals?quoteId=${ids.quote}`)).body.publications.length).toBe(2);
    await page.reload();
    await page.getByRole('button', { name: /^Compare snapshot/ }).first().click();
    await expect(page.getByRole('dialog').getByText('Summary').first()).toBeVisible();
    await page.keyboard.press('Escape');
  });

  await test.step('5. mark presented, record offline approval, create the project', async () => {
    await page.getByRole('button', { name: /Mark as presented/ }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Mark presented' }).click();
    const status = async () => (await api(page, '/api/workspace')).body.quotes.find((q: { id: string }) => q.id === ids.quote).status;
    await expect.poll(status).toBe('presented');
    await page.reload();
    await page.getByRole('button', { name: /Record offline approval/ }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Who approved it (as reported to you)').fill('E2E Approver (fictional)');
    await dlg.getByLabel('How and when the approval was received').fill('TEST: fictional approval for the automated walkthrough.');
    await dlg.getByLabel(/This records approval already received outside/).check();
    await dlg.getByRole('button', { name: 'Record approval' }).click();
    await expect.poll(status).toBe('accepted');
    await page.reload();
    await page.getByRole('button', { name: 'Create project' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create project' }).click();
    await expect.poll(async () => (await api(page, '/api/workspace')).body.projects.some((p: { quoteId: string }) => p.quoteId === ids.quote)).toBe(true);
    const w = (await api(page, '/api/workspace')).body;
    ids.project = w.projects.find((p: { quoteId: string }) => p.quoteId === ids.quote).id;
    ids.publication = w.quotes.find((q: { id: string }) => q.id === ids.quote).acceptedPublicationId;
    expect(w.opportunities.find((o: { id: string }) => o.id === ids.opportunity).stage).toBe('won');
  });

  await test.step('the approval reaches the CRM customer timeline', async () => {
    const found = await page.evaluate(async (run) => {
      const list = await (await fetch(`/api/crm/customers?q=e2e-client-${run}%40example.test`)).json();
      const rows = (list.customers ?? list.items ?? list) as Array<{ id: string; displayName?: string; name?: string }>;
      const c = rows.find((r) => (r.displayName ?? r.name) === `E2E TEST Client ${run}`);
      if (!c) return { customer: false, titles: [] as string[] };
      const t = await (await fetch(`/api/crm/customers/${c.id}/timeline`)).json();
      return { customer: true, titles: ((t.events ?? t.items ?? t) as Array<{ title: string }>).map((e) => e.title) };
    }, run);
    expect(found.customer).toBe(true);
    expect(found.titles.some((t) => /approved$/.test(t))).toBe(true);
  });

  await test.step('5. complete project tasks under the completion rule', async () => {
    await page.goto(`/proposals/projects/${ids.project}`);
    const status = page.getByLabel('Status');
    const options = await status.evaluate((el) => [...(el as HTMLSelectElement).options].map((o) => `${o.value}:${o.disabled}`));
    expect(options).toContain('complete:true');
    const count = await page.getByRole('checkbox', { checked: false }).count();
    for (let i = 0; i < count; i++) {
      await page.getByRole('checkbox', { checked: false }).first().click();
      await page.waitForTimeout(250);
    }
    const project = async () => (await api(page, '/api/workspace')).body.projects.find((p: { id: string }) => p.id === ids.project);
    await expect.poll(async () => (await project()).tasks.every((t: { done: boolean }) => t.done)).toBe(true);
    await status.selectOption('complete');
    await expect.poll(async () => (await project()).status).toBe('complete');
  });

  await test.step('7–8. payments and accounting show their setup state without keys', async () => {
    await page.goto('/proposals/payments');
    await expect(page.getByText('Set up Stripe TEST payments')).toBeVisible();
    await page.goto('/proposals/accounting');
    await expect(page.getByText(/not configured|setup/i).first()).toBeVisible();
  });

  await test.step('9. phone and tablet layouts have no horizontal overflow', async () => {
    const bad: string[] = [];
    for (const [w, h] of [[375, 812], [820, 1180]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['/proposals/overview', `/proposals/quotes/${ids.quote}`, `/proposals/proposal/${ids.publication}`, `/proposals/projects/${ids.project}`, '/proposals/catalog', `/proposals/studio/${ids.transcript}`]) {
        await page.goto(p);
        await page.waitForLoadState('networkidle');
        const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (o > 0) bad.push(`${w}px ${p} +${o}px`);
      }
    }
    await page.setViewportSize({ width: 1360, height: 900 });
    expect(bad).toEqual([]);
  });

  await test.step('9. print the accepted proposal to PDF, without the ProTech OS shell', async () => {
    await page.goto(`/proposals/proposal/${ids.publication}`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-shell-header]')).toHaveCount(0);
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ path: info.outputPath('proposal.pdf'), preferCSSPageSize: true, printBackground: true });
    await page.emulateMedia({ media: 'screen' });
    expect(pdf.length).toBeGreaterThan(10_000);
  });

  expect(errors).toEqual([]);
});

test('roles: a technician has no Proposals; a virtual assistant can look but not change', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await expect(page.getByTestId('nav-module-proposals')).toHaveCount(0);
  await page.goto('/proposals/overview');
  await expect(page.getByTestId('page-proposals')).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await page.goto('/proposals/clients');
  await expect(page.getByTestId('page-proposals')).toBeVisible();
  const r = await api(page, '/api/workspace', { body: { command: { type: 'client.save', client: { name: 'VA client' } }, revision: 0 } });
  expect(r.status).toBe(403);
});

test('D-01/D-02/D-03: the library feeds new proposals', async ({ page }, info) => {
  test.setTimeout(120_000);
  const run = info.project.name;
  await login(page, 'admin@e2e.test');
  await page.goto('/proposals/library');
  await expect(page.getByRole('heading', { name: 'Proposal library' })).toBeVisible();

  const add = async (kind: string, fill: () => Promise<void>) => {
    await page.getByTestId(`library-${kind}`).getByRole('button', { name: 'Add' }).click();
    await fill();
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await add('labor_rate', async () => {
    const d = page.getByRole('dialog');
    await d.getByLabel('Name').fill(`Standard ${run}`);
    await d.getByLabel('Rate per hour').fill('295');
    await d.getByLabel('Cost per hour').fill('90');
    await d.getByLabel('Default for new proposals').check();
  });
  await add('service_plan', async () => {
    const d = page.getByRole('dialog');
    await d.getByLabel('Name').fill(`Priority ${run}`);
    await d.getByLabel('Monthly price').fill('99');
    await d.getByLabel('Annual price').fill('990');
    await d.getByLabel('Add to new proposals').check();
  });
  await expect(page.getByTestId('library-labor_rate')).toContainText(`Standard ${run}`);
  await expect(page.getByTestId('library-labor_rate')).toContainText('$295.00/h');
  await expect(page.getByTestId('library-service_plan')).toContainText('$990.00/year');

  // A new proposal starts from the library.
  const cmd = (command: object) =>
    page.evaluate(async (command) => {
      const ws = await (await fetch('/api/proposals/workspace')).json();
      const r = await fetch('/api/proposals/workspace', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, revision: ws.revision }) });
      return (await r.json()).selectedId as string;
    }, command);
  const clientId = await cmd({ type: 'client.save', client: { name: `Library client ${run}` } });
  const opportunityId = await cmd({ type: 'opportunity.create', clientId, name: `Library job ${run}` });
  const quoteId = await cmd({ type: 'quote.create', opportunityId });
  await page.goto(`/proposals/quotes/${quoteId}?tab=overview`);
  await expect(page.getByLabel('Labor rate', { exact: true })).toHaveValue(`Standard ${run}`);
  await expect(page.getByLabel('Labor sell rate')).toHaveValue('295.00');
  await page.goto(`/proposals/quotes/${quoteId}?tab=plans`);
  await expect(page.getByLabel('Annual price').first()).toHaveValue('990.00'); // each browser project added one default plan
});

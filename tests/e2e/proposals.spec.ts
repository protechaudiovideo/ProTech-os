// Proposals (Fieldline) in the browser: Fieldline's own end-to-end walkthrough (scripts/e2e.mjs, steps 1–9),
// run inside ProTech OS as a project manager, plus the role checks ProTech OS adds.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { reviewEstimate } from './estimate-review';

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

test('Fieldline walkthrough inside ProTech OS', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(240_000);
  // Both browser projects share one database; a retry gets its own tag so its agent requestIds are new.
  const run = `${info.project.name}${info.retry ? `-r${info.retry}` : ''}`;
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url()} :: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  const ids: Record<string, string> = {};

  await test.step('sign in and open Proposals from the module grid', async () => {
    await login(page, 'admin@e2e.test');
    await page.getByTestId('card-module-proposals').click();
    await expect(page).toHaveURL(/\/proposals\/overview$/);
    await expect(page.getByText('Sales YTD').first()).toBeVisible();
    // The catalog the walkthrough uses (Fieldline's seed had these sample products).
    const existing = (await api(page, '/api/catalog?q=Sonos')).body.products as { sku: string; manufacturer: string }[];
    for (const [name, sku, price] of [['Sonos Amp', 'SONOS-AMP', 69_900], ['Sonos Era 100', 'SONOS-ERA100', 24_900]] as const) {
      if (existing.some(p => p.sku === sku && p.manufacturer === 'Sonos')) continue;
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
    const clientSearch = page.getByRole('combobox', {name: 'Client', exact: true});
    await clientSearch.fill(`E2E TEST Client ${run}`);
    await page.getByRole('option', { name: new RegExp('E2E TEST Client ' + run) }).click();
    await page.getByLabel('Opportunity name').fill(`E2E TEST opportunity ${run}`);
    await expect(page.getByLabel(/Budget/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Create opportunity' }).click();
    await expect(page.getByRole('dialog').getByText('Proposals', { exact: true }).first()).toBeVisible();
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
          { manufacturer: 'TestBrand', sku: 'TB-100-' + run, name: 'E2E TEST Keypad', priceCents: 125000, costCents: 80000, laborHours: 1.5 },
          { manufacturer: 'TestBrand', sku: 'TB-200-' + run, name: 'E2E TEST Sensor', laborHours: 0.5 },
        ],
      },
    });
    expect(imported.body.added + imported.body.updated).toBe(2);
    const sensor = (await api(page, '/api/catalog?q=TB-200-' + run)).body.products[0];
    expect(sensor.pricingStatus).toBe('needs_price');
  });

  await test.step('2. import a Plaud-style transcript in Proposal Studio', async () => {
    await page.goto('/proposals/studio?import=1');
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Opportunity').selectOption(ids.opportunity!);
    await dlg.getByLabel('Title').fill('E2E TEST call');
    await dlg.locator('summary').filter({ hasText: 'Source details' }).click();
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
    if (info.project.use.isMobile) {
      const strip = page.locator('.qe-mobilebar');
      await expect(strip).toBeVisible();
      const footer = (await strip.boundingBox())!;
      await expect(page.locator('[data-shell-bar], .pilot-dock')).toHaveCount(0);
      await expect(page.getByTestId('page-toolbar')).toHaveCount(1);
      const gap = (await page.evaluate(() => window.innerHeight)) - footer.y - footer.height;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(footer.height);
      await expect(page.locator('[data-shell-main]')).toHaveCSS('overflow-y', 'visible');
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const totals = (await page.locator('.qe-aside').boundingBox())!;
      expect(totals.y + totals.height).toBeLessThanOrEqual(footer.y);
      expect((await page.locator('.le-hit').first().boundingBox())!.width).toBeGreaterThanOrEqual(36);
    }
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
    await page.getByRole('combobox', { name: 'Group lines by' }).click();
    await page.getByRole('option', { name: 'Ungrouped', exact: true }).click();
    await page.getByRole('button', { name: `Show all fields for ${ids.ampName}` }).click();
    await page.getByRole('button', {name:'Item actions'}).click();
    await page.getByRole('menuitem',{name:'Move down'}).click();
    await expect(page.getByText('Unsaved', { exact: false }).first()).toBeAttached(); // hidden on phones, like the saved state
    await page.getByRole('button', {name:'Item actions'}).click();
    await page.getByRole('menuitem',{name:'Move up'}).click();
  });

  await test.step('5. preserve, change, preserve again, compare', async () => {
    await page.goto(`/proposals/quotes/${ids.quote}?tab=review`);
    await page.getByRole('button', { name: 'Save a copy' }).click();
    await expect.poll(async () => (await api(page, `/api/proposals?quoteId=${ids.quote}`)).body.publications.length).toBe(1);
    const rev = (await api(page, '/api/workspace')).body.revision;
    await api(page, '/api/agent', { body: { name: 'fieldline_edit_proposal', arguments: { quoteId: ids.quote, summary: 'Updated summary for the E2E comparison.', revision: rev, requestId: `e2e-edit-${run}` } } });
    await page.reload();
    await page.getByRole('button', { name: 'Save a copy' }).click();
    await expect.poll(async () => (await api(page, `/api/proposals?quoteId=${ids.quote}`)).body.publications.length).toBe(2);
    await page.reload();
    await page.getByText('Saved copies',{exact:true}).click();
    await page.getByRole('button', { name: /^Compare copy/ }).first().click();
    await expect(page.getByRole('dialog').getByText('Summary').first()).toBeVisible();
    await page.keyboard.press('Escape');
  });

  await test.step('review the incomplete network estimate before presentation', async () => {
    await reviewEstimate(page, browser, baseURL, ids.quote, 'the fixture network capacity and checked the quoted audio quantities and labor.');
  });

  await test.step('5. mark presented, record offline approval; the project is created by the "Proposal accepted" automation', async () => {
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
    // AUT-010: with the automation on (the default) recording approval makes the project; "Create project" is only
    // needed with it switched off (tests/server/proposals-dtools.test.ts FLD-119).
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
  // New ProTech proposals use the crew's sell rate and keep the library cost.
  const rate = page.getByLabel('Labor rate', { exact: true });
  await expect(rate.locator('option:checked')).toContainText('With Alman');
  await expect(rate.locator('option')).toContainText([`Standard ${run}`]);
  await expect(page.getByLabel('Labor cost rate')).toHaveValue('90.00');
  await expect(page.getByLabel('Labor sell rate')).toHaveValue('295.00');
  await page.goto(`/proposals/quotes/${quoteId}?tab=plans`);
  await expect(page.locator('.qe-offer-price').first()).toContainText('$990.00');
  await expect(page.getByLabel('Annual price')).toHaveCount(0);
  // Both browser projects share this database. Restore the standard catalog before testing client choices.
  const library = (await api(page, '/api/workspace')).body.library as { id: string; kind: string; name: string }[];
  const fixture = library.find(item => item.kind === 'service_plan' && item.name === `Priority ${run}`)!;
  await command(page, { type: 'library.retire', itemId: fixture.id, kind: fixture.kind, retired: true });
});

// ---------------------------------------------------------------------------------------------------------
// Feature → test map (docs/features/fieldline.md): browser-only behaviour not covered by the walkthrough.
// Every record name carries the browser project and a timestamp, since both projects share one database.
// ---------------------------------------------------------------------------------------------------------

const tagOf = (info: { project: { name: string } }) => `${info.project.name}-${Date.now().toString(36)}`;

test('FLD-015: clients: search, email and phone links, edit, active-projects filter', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const name = `Search TEST ${tag}`;
  await command(page, { type: 'client.save', client: { name, contact: 'Robin Example', email: `robin-${tag}@example.test`, phone: '(215) 555-0142', address: '5 Test Lane' } });
  await page.goto('/proposals/clients');
  await page.getByLabel('Search clients').fill(name);
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('link', { name: `robin-${tag}@example.test` })).toHaveAttribute('href', `mailto:robin-${tag}@example.test`);
  await expect(row.getByRole('link', { name: '(215) 555-0142' })).toHaveAttribute('href', 'justcall://+12155550142');
  await row.getByRole('button', { name: `Edit ${name}` }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Contact person').fill('Robin Changed');
  // The address is edited as street, city, state and ZIP (Ben, Dec 12) and kept as one two-line address.
  await expect(dlg.getByLabel('Street address')).toHaveValue('5 Test Lane');
  await dlg.getByLabel('City').fill('Doylestown');
  await dlg.getByLabel('State').fill('pa');
  await dlg.getByLabel('ZIP').fill('18901');
  await dlg.getByRole('button', { name: 'Save client' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(row).toContainText('Robin Changed');
  await expect(row).toContainText('Doylestown, PA 18901');
  await row.getByRole('button', { name: `Edit ${name}` }).click();
  await expect(dlg.getByLabel('City')).toHaveValue('Doylestown');
  await expect(dlg.getByLabel('State')).toHaveValue('PA');
  await expect(dlg.getByLabel('ZIP')).toHaveValue('18901');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('With active projects').check();
  await expect(page.getByText('No clients match')).toBeVisible();
});

test('FLD-018: opportunities: board and list views, move a stage with the select menu (no Won option)', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: `Board client ${tag}` } });
  const name = `Board TEST ${tag} for a long multi-room installation with distributed audio and video upstairs and downstairs`;
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name });
  await page.goto('/proposals/opportunities');
  const view = page.getByRole('button', { name: 'Opportunity options' });
  await view.click();
  await page.getByRole('menuitemradio', { name: 'Board' }).click();
  await page.getByLabel('Search opportunities').fill(tag);
  await expect(page.getByRole(info.project.use.isMobile ? 'tabpanel' : 'region', { name: 'Opportunities stage' }).getByText(name, { exact: true })).toBeVisible();
  const stage = page.getByLabel(`Stage for ${name}`);
  await expect(stage.locator('option[value="won"]')).toHaveCount(0);
  if (info.project.use.isMobile) {
    const stages = page.getByRole('tablist', { name: 'Stage', exact: true });
    const boxes = await stages.getByRole('tab').evaluateAll((tabs) => tabs.map((t) => t.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(5);
    expect(boxes.every((b) => b.top === boxes[0].top && Math.abs(b.width - boxes[0].width) < 1)).toBe(true);
    expect(await stages.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await stage.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    expect((await stage.boundingBox())!.width).toBeLessThan(140);
    expect((await page.locator('.opp-card:visible').first().boundingBox())!.height).toBeLessThanOrEqual(110);
  }
  await stage.selectOption('discovery');
  await expect.poll(async () => (await api(page, '/api/workspace')).body.opportunities.find((o: { id: string }) => o.id === opportunityId).stage).toBe('discovery');
  await expect(page.getByRole(info.project.use.isMobile ? 'tabpanel' : 'region', { name: 'Discovery stage' }).getByText(name, { exact: true })).toBeVisible();
  await view.click();
  await page.getByRole('menuitemradio', { name: 'List' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Discovery');
  if (info.project.use.isMobile) {
    expect((await row.locator('.opp-name').boundingBox())!.height).toBeLessThanOrEqual(40);
  }
  await row.getByRole('button', { name }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByRole('heading', { name: `Board client ${tag}` })).toBeVisible();
  await expect(detail).toContainText(name);
  await expect(detail.getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Stage filter/ }).click();
  await page.getByRole('menuitemradio', { name: /^Won/ }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test('FLD-021: proposal directory: search, expired highlight, sort, status filter, new proposal', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: `Directory client ${tag}` } });
  const job = `Directory job ${tag}`;
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: job });
  const fresh = await command(page, { type: 'quote.create', opportunityId });
  const old = await command(page, { type: 'quote.create', opportunityId });
  await command(page, { type: 'quote.save', quoteId: old, patch: { expiresOn: '2020-01-02' } });
  const quotes = (await api(page, '/api/workspace')).body.quotes as Array<{ id: string; number: string }>;
  const number = (id: string) => quotes.find((q) => q.id === id)!.number;

  await page.goto('/proposals/quotes');
  await page.getByLabel('Search proposals').fill(job);
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: number(old) })).toContainText('Expired');
  await expect(rows.filter({ hasText: number(fresh) })).not.toContainText('Expired');
  await page.getByLabel('Sort proposals').selectOption('expiry');
  await expect(rows.first()).toContainText(number(old));
  const status = page.getByRole('group', { name: 'Status filter' });
  await status.getByRole('button', { name: /^Presented/ }).click();
  await expect(page.getByText('No proposals match')).toBeVisible();
  await status.getByRole('button', { name: /^Draft/ }).click();
  await expect(rows).toHaveCount(2);

  await page.getByRole('button', { name: 'New proposal' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Opportunity').selectOption(opportunityId);
  await dlg.getByRole('button', { name: 'Create draft' }).click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/qt_[^/?]+/);
  expect((await api(page, '/api/workspace')).body.quotes.filter((q: { opportunityId: string }) => q.opportunityId === opportunityId)).toHaveLength(3);
});

test('FLD-033/FLD-034: preview of the saved proposal without the shell; agent instruction, blocked while unsaved', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: `Handoff client ${tag}` } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: `Handoff job ${tag}` });
  const quoteId = await command(page, { type: 'quote.create', opportunityId });
  await command(page, { type: 'quote.save', quoteId, patch: { summary: `Handoff summary ${tag}`, lines: [{ id: 'l1', kind: 'allowance', name: 'Screen allowance', quantity: 1, priceCents: 50_000, location: 'Theater' }] } });
  const before = (await api(page, '/api/workspace')).body.quotes.find((q: { id: string }) => q.id === quoteId);

  // FLD-034: preview and print, outside the ProTech OS shell.
  await page.goto(`/proposals/quotes/${quoteId}?tab=overview`);
  await page.getByRole('button', { name: 'More proposal actions' }).click();
  await page.getByRole('menuitem', { name: 'Preview saved quote' }).click();
  await expect(page).toHaveURL(new RegExp(`/proposals/quotes/${quoteId}/preview$`));
  await expect(page.getByText('Private preview · Saved proposal')).toBeVisible();
  await expect(page.getByText(`Handoff summary ${tag}`).first()).toBeVisible();
  await expect(page.getByText(`Handoff client ${tag}`).first()).toBeVisible();
  await expect(page.locator('[data-shell-header]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Print / Save PDF' })).toBeEnabled();
  await page.getByRole('link', { name: 'Back to editor' }).click();
  await expect(page).toHaveURL(new RegExp(`/proposals/quotes/${quoteId}(\\?|$)`));

  // FLD-033: a copyable instruction for a connected agent; nothing is changed.
  await page.getByRole('button', { name: 'More proposal actions' }).click();
  await page.getByRole('menuitem', { name: 'Ask a connected agent…' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('What should change?').fill('Add a second amp for the patio');
  const instruction = dlg.getByLabel('Instruction to paste into your agent');
  await expect(instruction).toHaveValue(new RegExp(quoteId));
  await expect(instruction).toHaveValue(/Add a second amp for the patio/);
  await expect(instruction).toHaveValue(/Save a draft only/);
  await expect(dlg.getByRole('button', { name: 'Copy instruction' })).toBeEnabled();
  // The footer's Close (the shared pane's round × is also named Close and comes after it).
  await dlg.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(dlg).toHaveCount(0);
  const after = (await api(page, '/api/workspace')).body.quotes.find((q: { id: string }) => q.id === quoteId);
  expect(after.rev).toBe(before.rev);

  // With unsaved changes the instruction is disabled until the proposal is saved.
  await page.goto(`/proposals/quotes/${quoteId}?tab=overview`);
  const rate = page.getByLabel('Labor sell rate');
  await rate.fill('130');
  await rate.press('Tab');
  await page.getByRole('button', { name: 'More proposal actions' }).click();
  await page.getByRole('menuitem', { name: 'Ask a connected agent…' }).click();
  await expect(dlg.getByText('Save first')).toBeVisible();
  await expect(dlg.getByLabel('What should change?')).toBeDisabled();
  await expect(dlg.getByRole('button', { name: 'Copy instruction' })).toBeDisabled();

  // A direct link still goes through the editor's unsaved-changes guard.
  await dlg.getByRole('button', { name: 'Close', exact: true }).first().click();
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  await expect(back).toHaveCount(1);
  await back.click();
  await dlg.getByRole('button', { name: 'Stay' }).click();
  await expect(rate).toHaveValue(/^130(?:[.]0+)?$/);
  await back.click();
  await dlg.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(/\/proposals\/quotes$/);
});

test('FLD-056 removed (cut list A6): Proposal Studio has no example proposal', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/proposals/studio');
  await expect(page.getByRole('heading', { name: 'Proposal Studio' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Example proposal' })).toHaveCount(0);
  await page.goto('/proposals/studio/example');
  await expect(page.getByRole('heading', { name: 'Example proposal', exact: true })).toHaveCount(0);
});

test('FLD-060: agent connections: MCP address, tool list, and "Check agent API" with a real bot token', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const token = await page.evaluate(async () => {
    const users = (await (await fetch('/api/admin/users')).json()) as Array<{ id: string; email: string }>;
    const pm = users.find((u) => u.email === 'pm@e2e.test')!;
    const r = await fetch('/api/admin/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'E2E agent check', userId: pm.id, scopes: ['proposals:read'] }) });
    return ((await r.json()) as { token: string }).token;
  });
  expect(token).toBeTruthy();
  await page.goto('/proposals/agents');
  await expect(page.getByLabel('MCP URL', { exact: true })).toContainText('/mcp');
  await expect(page.locator('code', { hasText: 'proposals_draft_proposal' }).first()).toBeVisible();
  await page.getByLabel('Bot token', { exact: true }).fill(token);
  await page.getByRole('button', { name: 'Run check' }).click();
  const results = page.locator('.check-list');
  await expect(results.locator('li.ok')).toHaveCount(3);
  await expect(results.locator('li.bad')).toHaveCount(0);
  // Check the current read-only tool list, including the locked service offer preview.
  const discovery = await page.request.get('/api/agent/tools', { headers: { Authorization: 'Bearer ' + token } });
  const tools = await discovery.json();
  const names = tools.map((tool: { name: string }) => tool.name).filter((n: string) => n.startsWith('proposals_'));
  expect(names).toEqual(expect.arrayContaining(['proposals_workspace', 'proposals_service_offers', 'proposals_catalog']));
  expect(names).not.toContain('proposals_edit_proposal');
  expect(names).not.toContain('proposals_recording_capacity');
  await expect(results).toContainText(names.length + ' Proposals tools');
  await expect(results).toContainText(names.length + ' tools returned');
});

test('FLD-072: global search (Ctrl/Cmd+K) finds a client and opens it', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const name = `Palette TEST ${tag}`;
  await command(page, { type: 'client.save', client: { name } });
  await page.goto('/proposals/overview');
  await page.getByRole('button', { name: 'Search (Command K)' }).click();
  const palette = page.getByRole('dialog', { name: 'Search proposals' });
  await expect(palette.getByRole('option', { name: /New opportunity/ })).toBeVisible(); // quick actions before typing
  await palette.getByRole('combobox', { name: 'Search' }).fill(name);
  await expect(palette.getByRole('option', { name: new RegExp(name) })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/proposals\/clients\?focus=cl_/);
  await expect(palette).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused(); // focus moves in just after opening
  // Escape closes it even when focus has left it (CI, Dec 10: the Clients page focused its ?focus= row after the
  // palette opened, and Escape never reached the palette).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
});

test('FLD-074 (changed): Proposals follows the ProTech OS light/dark menu', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/proposals/settings');
  await expect(page.getByRole('link', { name: 'your ProTech OS appearance preferences' })).toHaveAttribute('href', '/settings/personal');
  const paper = () => page.locator('.fl-root').first().evaluate((el) => getComputedStyle(el).getPropertyValue('--fl-paper').trim());
  await page.getByTestId('button-theme').click();
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  const light = await paper();
  // Wait for the previous menu to unmount before another tap. During its exit
  // animation the old Dark option is still visible but can no longer be chosen.
  await expect(page.getByRole('menuitemradio', { name: 'Light', includeHidden: true })).toHaveCount(0);
  await page.getByTestId('button-theme').click();
  await expect(page.getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect.poll(paper).not.toBe(light);
});

test('FLD-076 (changed): the ProTech OS manifest, icons and service worker make Proposals installable', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/proposals/overview');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  const res = await page.request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  const manifest = (await res.json()) as { name: string; display: string; icons: Array<{ src: string }> };
  expect(manifest).toMatchObject({ name: 'ProTech OS', display: 'standalone' });
  for (const icon of manifest.icons) expect((await page.request.get(icon.src)).status()).toBe(200);
  const sw = await page.request.get('/sw.js');
  expect(sw.status()).toBe(200);
  expect(sw.headers()['content-type']).toMatch(/javascript/);
});

test('FLD-077 (changed): old Fieldline hash links still open the right page, under /proposals', async ({ page }, info) => {
  const tag = tagOf(info);
  await login(page, 'pm@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: `Hash client ${tag}` } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: `Hash job ${tag}` });
  const quoteId = await command(page, { type: 'quote.create', opportunityId });
  await page.goto(`/proposals/#quotes/${quoteId}`);
  await expect(page).toHaveURL(new RegExp(`/proposals/quotes/${quoteId}$`));
  await page.goto('/proposals/#assistant');
  await expect(page).toHaveURL(/\/proposals\/studio$/);
  await page.goto('/proposals/#dashboard');
  await expect(page).toHaveURL(/\/proposals\/overview$/);
});

test('a proposal can recommend a standard service tier without editing the plan or starting billing', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: 'Service tier ' + tagOf(info) } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: 'Kitchen system' });
  const quoteId = await command(page, { type: 'quote.create', opportunityId });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=plans');
  page.on('dialog', d => d.accept());
  const selector = page.getByLabel('Recommended plan', { exact: true });
  await selector.selectOption('priority');
  const names = page.locator('.qe-offer-name');
  await expect(names).toHaveText(['Priority', 'Proactive', 'Signature']);
  await page.locator('.qe-offer summary').first().click();
  await expect(page.locator('.qe-offers input:not([type="checkbox"]), .qe-offers textarea')).toHaveCount(0);
  await page.getByLabel('Offer separate monthly alarm monitoring').check();
  await expect(names).toHaveCount(5);
  await selector.selectOption('signature');
  await expect(names).toHaveText(['Signature', 'Intrusion monitoring', 'Intrusion and fire monitoring']);
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('All changes saved').last()).toBeAttached();
  await page.reload();
  await expect(selector).toHaveValue('signature');
  await expect(page.getByLabel('Offer separate monthly alarm monitoring')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

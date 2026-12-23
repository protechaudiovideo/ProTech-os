import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { customers, projects, properties, timelineEvents } from '@shared/schema/core';
import { intakes } from '@shared/schema/intake';
import { consultations } from '@shared/schema/consultations';
import { featureSettings, productManuals, projects as materials } from '@shared/schema/projects';
import { serviceSites, siteEquipment } from '@shared/schema/service';
import { layoutPlans } from '@shared/schema/layout';
import { emptyDoc } from '@shared/layout/types';
import { loadContext } from '../../server/engineering/context';
import { enrichManuals } from '../../server/engineering/manuals';
import { setStorage } from '../../server/platform/files';
import { forgetStoredManualFiles } from '../../server/projects/manual-files';
import { defaultQuoteContent } from '../../server/proposals/services/quotes';
import type { Principal } from '../../server/access/permissions';
import { db, resetDb } from './helpers';

const editor: Principal = {
  userId: 'editor', email: '', name: 'Editor', isAdmin: false, roleName: 'Designer', roleId: 'designer', via: 'session',
  access: { proposals: 'edit', crm: 'view', projects: 'view', service: 'view', intake: 'view', layout: 'view', rackbuilder: 'view' },
};
const read = () => loadContext(db, 'quote', editor);

let customerId: string;
beforeEach(async () => {
  await resetDb();
  customerId = (await db.insert(customers).values({ displayName: 'Test client' }).returning())[0]!.id;
  await db.execute(sql`insert into proposals.tenants (id, name, company, created_at, updated_at)
    values ('protech','ProTech','{}','2026-01-01','2026-01-01'), ('outside','Outside','{}','2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.clients (id, tenant_id, customer_id, name, rev, created_at, updated_at)
    values ('client','protech',${customerId},'Test',1,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.opportunities (id, tenant_id, client_id, name, stage, rev, notes, created_at, updated_at)
    values ('opp','protech','client','Install','estimating',2,'Existing controller','2026-01-01','2026-01-01')`);
  const draft = defaultQuoteContent('Upstairs');
  draft.scope = 'Synchronize upstairs audio with the basement.';
  draft.lines = [
    quoteLineSchema.parse({ id: 'amp', name: 'Stereo amplifier', productId: 'amp', location: 'Den', quantity: 2 }),
    quoteLineSchema.parse({ id: 'tv', name: 'TV', location: 'Den', quantity: 1, optional: true, selected: false }),
    quoteLineSchema.parse({ id: 'labor', name: 'Install', quantity: 2, kind: 'labor', priceCents: 87654 }),
  ];
  await db.execute(sql`insert into proposals.quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, rev, created_at, updated_at)
    values ('quote','protech','opp','17',2,'open','2027-01-01',${JSON.stringify(draft)},7,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.products (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, model,
      supplier, pricing_status, search_text, created_at, updated_at) values
    ('amp','protech','Amp','A-500','a-500','Example','example','A-500','Client supplied','verified','amp','2026-01-01','2026-01-01')`);
});

describe('Engineering saved proposal sources', () => {
  it('only opens matched, stored manuals on the worker, with bounded size, page numbers and no external fetches', async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText('A-500 requires stereo input');
    for (let i = 0; i < 12; i++) doc.addPage();
    doc.getPage(12).drawText('Unsupported: A-500 maximum load on page thirteen');
    const data = Buffer.from(await doc.save());
    const reads: string[] = [];
    forgetStoredManualFiles();
    setStorage({
      kind: 'local', async put() {}, async delete() {}, async exists() { return true; },
      async size(key) { return key.includes('large') ? 10_000_000 : data.length; },
      async get(key) { reads.push(key); return data; },
    });
    try {
      await db.insert(productManuals).values(['guide', 'large', 'link'].map(id => ({
        id, name: 'Manual ' + id, fileName: 'Example - A-500 - ' + id + '.pdf',
        fileUrl: id === 'link' ? 'https://example.invalid/guide' : '/os-manuals/manuals/' + id + '.pdf',
      })));
      const context = await read();
      expect(reads).toEqual([]);
      await enrichManuals(db, context);
      expect(reads).toEqual(['projects/manuals/guide.pdf']);
      const guides = context.sources.filter(s => s.kind === 'manual' && !s.leadOnly);
      expect(guides).toHaveLength(1);
      expect(guides[0]!.text).toContain('Page 1 · A-500 requires stereo input');
      expect(guides[0]!.text).not.toContain('page thirteen');
      expect(context.warnings.join()).toContain('Manual large');
    } finally {
      setStorage(undefined);
      forgetStoredManualFiles();
    }
  });

  it('loads a pre-job draft, preserves option state, matches only exact guides and rejects stale or foreign catalog links', async () => {
    await db.insert(productManuals).values(['A-500', 'A-500+'].map(model => ({
      id: model, name: 'Manual ' + model, fileName: 'Example - ' + model + ' - Install.pdf', fileUrl: 'https://example.org/guide',
    })));
    const context = await read();
    expect(context).toMatchObject({ version: 2, quoteRevision: 7, opportunityId: 'opp', jobId: null, origin: 'protech' });
    expect(context.lines).toMatchObject([
      { id: 'amp', model: 'A-500', quantity: 2, clientSupplied: true, manualIds: ['A-500'], selected: true },
      { id: 'tv', optional: true, selected: false },
    ]);
    expect(JSON.stringify(context)).not.toMatch(/87654|A-500\+|costCents|priceCents/);
    expect(await read()).toEqual(context);
    await db.execute(sql`update proposals.quotes set content=jsonb_set(content::jsonb, '{lines,0,model}', '"A-500+"')::text`);
    expect((await read()).lines[0]).toMatchObject({ productId: null, model: 'A-500+', manualIds: [] });
    await db.execute(sql`update proposals.quotes set content=jsonb_set(content::jsonb, '{lines,0,model}', '""')::text`);
    await db.insert(featureSettings).values({ id: 'manuals', enabled: false });
    expect((await read()).lines[0]!.manualIds).toEqual([]);
    await db.execute(sql`update proposals.products set tenant_id='outside'`);
    expect((await read()).lines[0]).toMatchObject({ productId: null, model: '' });
    await db.execute(sql`update proposals.quotes set tenant_id='outside'`);
    await expect(read()).rejects.toMatchObject({ status: 404 });
  });

  it('keeps only linked sales conversation excerpts and respects proposal editing permissions', async () => {
    const base = { quoteId: 'quote', opportunityId: 'opp', customerId, source: 'plaud' as const, title: '[Sales] Audio' };
    await db.execute(sql`insert into proposals.opportunities (id, tenant_id, client_id, name, stage, rev, created_at, updated_at)
      values ('other','protech','client','Second','estimating',3,'2026-01-01','2026-01-01')`);
    await db.insert(consultations).values([
      { ...base, segments: [{ speaker: 'Client', start: 74, end: 76, text: 'I need the two zones grouped. My password is sensitive.' }] },
      { ...base, title: '[Client] Notes', transcript: 'Install notes-only equipment.' },
      { ...base, opportunityId: 'other', transcript: 'Install foreign equipment.' },
    ]);
    const context = await read();
    expect(context.sources.filter(s => s.kind === 'consultation')).toMatchObject([
      { speaker: 'Client', timestamp: '1:14', text: 'I need the two zones grouped.' },
    ]);
    expect(JSON.stringify(context)).not.toMatch(/sensitive|notes-only|foreign/);
    await db.execute(sql`insert into proposals.quotes
        (id, tenant_id, opportunity_id, number, version, status, expires_on, content, rev, created_at, updated_at, parent_quote_id)
      select 'revised', tenant_id, opportunity_id, '18', 3, 'open', expires_on, content, 8, created_at, updated_at, id
      from proposals.quotes where id='quote'`);
    expect((await loadContext(db, 'revised', editor)).sources).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'consultation', timestamp: '1:14' })]));
    await expect(loadContext(db, 'quote', { ...editor, via: 'token', scopes: ['*'] })).rejects.toMatchObject({ status: 403 });
    await expect(loadContext(db, 'quote', { ...editor, access: { proposals: 'view' } })).rejects.toMatchObject({ status: 403 });
  });

  it('withholds ambiguous customer events, unrelated jobs and restricted site details while surfacing later leads', async () => {
    const [one, two] = await db.insert(projects).values([{ customerId, name: 'A' }, { customerId, name: 'B' }]).returning();
    const jobId = one!.id;
    await db.execute(sql`update proposals.opportunities set core_project_id=${jobId}`);
    await db.insert(materials).values({ name: 'List A', id: 'list', coreProjectId: jobId, wifiNewPassword: 'sensitive' });
    const call = { customerId, kind: 'call', title: 'Meeting', module: 'import:justcall', occurredAt: new Date() };
    await db.insert(timelineEvents).values([
      { ...call, projectId: two!.id, body: 'Wrong job' }, { ...call, body: 'Unattributed' },
      { ...call, projectId: jobId, body: 'Recording: https://sensitive.invalid\nCall notes: Change den to TV' },
      { ...call, projectId: jobId, module: 'import:fireflies', body: 'Action items:\n- Check network\nAttendees: sensitive' },
    ]);
    const [address] = await db.insert(properties).values({ customerId, address1: 'Test property' }).returning();
    await db.update(projects).set({ propertyId: address!.id }).where(eq(projects.id, jobId));
    const propertyKey = (await db.execute(sql`select property_key from intake.property_keys where id=${address!.id}`)).rows[0]!.property_key as string;
    await db.insert(intakes).values({ name: 'Unconfirmed', coreProjectId: jobId, customerId,
      answers: { existing_av: { value: 'Wrong property' } } });
    await db.insert(intakes).values({ name: 'Intake', coreProjectId: jobId, customerId, siteJobId: jobId,
      propertyId: address!.id, propertyKey, sealed: 'sensitive', answers: {
      existing_av: { value: 'Control4 Core' }, wifi_password: { value: 'sensitive' }, wifi_ssid: { value: 'sensitive' },
    } });
    const [site] = await db.insert(serviceSites).values({ customerId, name: 'A' }).returning();
    await db.insert(siteEquipment).values({ siteId: site!.id, jobId, name: 'Existing amplifier', ip: 'sensitive' });
    await db.insert(layoutPlans).values({ name: 'Plan', coreProjectId: jobId, doc: emptyDoc({ address: 'sensitive' }) });
    const context = await read();
    expect(context).toMatchObject({ jobId, materialsListIds: ['list'] });
    expect(context.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'call', leadOnly: true, text: 'Call notes: Change den to TV' }),
      expect.objectContaining({ kind: 'meeting', leadOnly: true, text: expect.stringContaining('Check network') }),
      expect.objectContaining({ kind: 'intake', text: expect.stringContaining('Control4 Core') }),
      expect.objectContaining({ kind: 'service', text: expect.stringContaining('Existing amplifier') }),
      expect.objectContaining({ kind: 'layout' }),
    ]));
    expect(JSON.stringify(context)).not.toMatch(/Wrong job|Wrong property|Unattributed|sensitive/);
    expect(context.warnings.join()).toContain('no confirmed job');
    const restricted = await loadContext(db, 'quote', { ...editor, access: { proposals: 'edit' } });
    expect(restricted.sources.map(s => s.kind)).toEqual(['scope', 'opportunity']);
    expect(restricted.jobId).toBeNull();
    await db.update(projects).set({ customerId: null }).where(eq(projects.id, jobId));
    expect((await read()).jobId).toBeNull();
  });
});

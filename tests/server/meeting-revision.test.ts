import { checkMeetingArchive } from '../../server/proposals/meeting-archive';
import { productInputSchema } from '@shared/proposals/schemas';
import { saveProductForm } from '../../server/proposals/services/catalog';
vi.mock('../../server/proposals/meeting-archive', () => ({ checkMeetingArchive: vi.fn() }));
import { beforeEach, expect, it, vi } from 'vitest';
import { db, resetDb } from './helpers';
import { customers } from '@shared/schema';
import { calculateQuote } from '@shared/proposals/calc';
import { setProposalsContext } from '../../server/proposals';
import { newProposalForCustomer } from '../../server/proposals/os/actions';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { DRAFTER_PRINCIPAL } from '../../server/proposals/consultations/materialize';
import { executeMutation } from '../../server/proposals/services/workspace';
import { contentOf, getQuote, getTenant, listQuotes } from '../../server/proposals/services/repo';
import { prepareMeetingRevision, type MeetingChange } from '../../server/proposals/meeting-revision';

beforeEach(async () => {
  vi.mocked(checkMeetingArchive).mockReset();
  await resetDb();
  setProposalsContext(undefined);
});
const suite = [
  {
    id: 'a',
    name: 'Acme Indoor Access Point',
    sku: 'AP-90',
    location: 'Office',
    quantity: 1,
    laborHours: 0.4,
    priceCents: 26000,
    costCents: 13000,
  },
  {
    id: 'b',
    name: 'Acme Outdoor Access Point',
    sku: 'AP-96',
    location: 'Lawn',
    quantity: 1,
    laborHours: 0.6,
    priceCents: 28000,
    costCents: 14000,
  },
  {
    id: 'c',
    name: 'USB Display Adapter',
    sku: 'USB-D',
    location: 'Office',
    quantity: 2,
    laborHours: 0.1,
    priceCents: 2200,
    costCents: 1100,
  },
];
async function fixture() {
  const [owner] = await db.insert(customers).values({ displayName: 'Sample office' }).returning();
  const customerId = owner!.id;
  const { ctx, tenantId } = await os();
  async function create(lines = suite) {
    const { quoteId } = await newProposalForCustomer(db, DRAFTER_PRINCIPAL, {
      customerId,
      name: 'Office upgrade',
    });
    const q = (await getQuote(ctx.db, tenantId, quoteId))!;
    await executeMutation(ctx, systemPrincipal(tenantId, 'Fixture'), {
      command: { type: 'quote.save', quoteId, patch: { lines: [...q.lines, ...lines] } },
      revision: Number((await getTenant(ctx.db, tenantId)).revision),
    });
    return (await getQuote(ctx.db, tenantId, quoteId))!;
  }
  const quote = await create();
  const first = 'Please add an access point in the Lobby.';
  const second = 'Remove one USB-D from the Office.';
  const changes: MeetingChange[] = [
    { action: 'add', item: 'access point', location: 'Lobby', quantity: 1, evidence: first },
    { action: 'remove', item: 'USB-D', location: 'Office', quantity: 1, evidence: second },
  ];
  const input = {
    customerId,
    meetingId: 'sample-office-call',
    title: 'Office review',
    transcript: first + '\n' + second,
    changes,
  };
  return { input, create, quote, ctx, tenantId };
}

it('uses linked scope, leaves presentation unchanged and creates one private repriced copy even under concurrent delivery', async () => {
  const { input, create, quote, ctx, tenantId } = await fixture();
  await create([suite[1]!]);
  await ctx.db.prepare("UPDATE quotes SET status='presented' WHERE id=?").run(quote.id);
  const original = await getQuote(ctx.db, tenantId, quote.id);
  const preview = await prepareMeetingRevision(db, { ...input, dryRun: true });
  expect(preview.applied).toHaveLength(2);
  expect(preview.draftId).toBeUndefined();
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(2);
  const [a, b] = await Promise.all([prepareMeetingRevision(db, input), prepareMeetingRevision(db, input)]);
  expect(a.draftId).toBeTruthy();
  expect(a.draftId).toBe(b.draftId);
  expect(await getQuote(ctx.db, tenantId, quote.id)).toEqual(original);
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(3);
  const draft = (await getQuote(ctx.db, tenantId, a.draftId!))!;
  expect(draft).toMatchObject({
    status: 'open',
    parentQuoteId: quote.id,
    acceptedPublicationId: null,
    acceptanceSnapshot: null,
  });
  expect(draft.lines.find((l) => l.location === 'Lobby')).toMatchObject({
    sku: 'AP-90',
    quantity: 1,
    priceCents: 26000,
    laborHours: 0.4,
  });
  expect(draft.lines.find((l) => l.sku === 'USB-D')?.quantity).toBe(1);
  expect(a.totalCents).toBe(calculateQuote(draft).totalCents);
  expect(a.totalCents).toBeGreaterThan(calculateQuote(quote).totalCents);
  expect(a.laborHours).toBeGreaterThan(calculateQuote(quote).laborHundredths / 100);
  expect(await ctx.db.prepare('SELECT id FROM publications').all()).toHaveLength(0);
});
it('declines a tie, unsupported evidence, ambiguous ownership and stale changes', async () => {
  const { input, create, ctx, tenantId } = await fixture();
  expect((await prepareMeetingRevision(db, { ...input, transcript: 'Unrelated' })).draftId).toBeUndefined();
  expect(
    (await prepareMeetingRevision(db, { ...input, customerId: crypto.randomUUID() })).draftId,
  ).toBeUndefined();
  expect((await prepareMeetingRevision(db, { ...input, occurredAt: new Date(0) })).draftId).toBeUndefined();
  await create();
  expect((await prepareMeetingRevision(db, input)).review[0]).toContain('No single');
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(2);
});
it('holds accepted scope and will not duplicate a fulfilled baseline', async () => {
  const { input, quote, ctx, tenantId } = await fixture();
  const [first, second] = input.changes;
  const done = await prepareMeetingRevision(db, {
    ...input,
    changes: [{ ...second!, action: 'add', existing: 1 }],
  });
  expect(done.unchanged).toHaveLength(1);
  const noChange = await prepareMeetingRevision(db, {
    ...input,
    changes: [{ ...first!, location: 'Office', evidence: input.transcript }],
  });
  expect(noChange.draftId).toBeUndefined();
  await ctx.db.prepare("UPDATE quotes SET status='accepted' WHERE id=?").run(quote.id);
  expect((await prepareMeetingRevision(db, input)).draftId).toBeUndefined();
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(1);
});
it('distinguishes missing accessories from uncertain removals and normalizes repeated equipment aliases', async () => {
  const { input, ctx, tenantId } = await fixture();
  const transcript = 'Please add a wireless AP in the Lobby. Remove the rack tray and the laptop adapter.';
  const out = await prepareMeetingRevision(db, {
    ...input,
    transcript,
    changes: [
      { action: 'add', item: 'WAP', location: 'Lobby', evidence: transcript },
      { action: 'add', item: 'access point', location: 'Lobby', evidence: transcript },
      { action: 'remove', item: 'rack tray', evidence: transcript },
      { action: 'remove', item: 'laptop adapter', evidence: transcript },
    ],
  });
  expect(out.applied).toHaveLength(1);
  expect(out.unchanged).toEqual([expect.stringContaining('rack tray')]);
  expect(out.review).toEqual([expect.stringContaining('laptop adapter')]);
  const draft = await getQuote(ctx.db, tenantId, out.draftId!);
  expect(draft?.lines.find((l) => l.sku === 'USB-D')?.quantity).toBe(2);
});

it('creates a private native child from verified archive lines, preserving the imported empty stub and financial terms', async () => {
  const { input, ctx, tenantId, quote } = await fixture();
  const archive = contentOf(quote);
  for (const line of archive.lines) Object.assign(line, { dtoolsCatalogId: crypto.randomUUID() });
  const empty = { ...archive, lines: [] };
  await ctx.db
    .prepare("UPDATE quotes SET source='dtools', dtools_id='dtest', content=? WHERE id=?")
    .run(JSON.stringify(empty), quote.id);
  const src = await getQuote(ctx.db, tenantId, quote.id);
  expect(src?.lines).toHaveLength(0);
  vi.mocked(checkMeetingArchive).mockResolvedValue({ ok: false, reason: 'Current status could not be verified.' });
  const missing = await prepareMeetingRevision(db, input);
  expect(missing.draftId).toBeUndefined();
  expect(missing.proposed).toHaveLength(2);
  expect(missing.review.join(' ')).toMatch(/could not be verified/);
  vi.mocked(checkMeetingArchive).mockResolvedValue({
    ok: true,
    source: {
      externalId: 'dtest',
      content: archive,
      modifiedAt: '2024-06-01T10:00:00Z',
      sourceTotalCents: 1,
      status: 'presented',
    },
  });
  const result = await prepareMeetingRevision(db, { ...input, occurredAt: new Date('2024-06-02T14:00:00Z') });
  expect(result.review.join(' ')).toContain('reconstructed');
  expect(result.applied).toHaveLength(2);
  expect(result.draftId).toBeTruthy();
  const child = await getQuote(ctx.db, tenantId, result.draftId!);
  expect(child).toMatchObject({ status: 'open', parentQuoteId: quote.id, version: 2 });
  expect(child?.importedFrom).toBeUndefined();
  expect(child?.lines.find((l) => l.sku === 'USB-D')).toMatchObject({
    quantity: 1,
    priceCents: 2200,
    costCents: 1100,
  });
  expect(await getQuote(ctx.db, tenantId, quote.id)).toEqual(src);
  expect(await ctx.db.prepare('SELECT id FROM publications').all()).toHaveLength(0);
  expect((await prepareMeetingRevision(db, input)).draftId).toEqual(child!.id);
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(2);
});

it('holds uncertainty beyond import provenance, even with a valid archive', async () => {
  const { input, ctx, tenantId, quote } = await fixture();
  await ctx.db
    .prepare("UPDATE quotes SET source='dtools', dtools_id='signed', status='accepted' WHERE id=?")
    .run(quote.id);
  vi.mocked(checkMeetingArchive).mockResolvedValue({
    ok: true,
    source: { externalId: 'signed', content: contentOf(quote), sourceTotalCents: null, status: 'open' },
  });
  const out = await prepareMeetingRevision(db, input);
  expect(out.draftId).toBeUndefined();
  expect(out.review.join(' ')).toMatch(/accepted/);
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(1);
});

it('checks conditional removals without applying them or asking for items already absent', async () => {
  const { input, ctx, tenantId } = await fixture();
  const transcript = 'Remove USB-D only if we change to wireless. Then leave out the power conditioner too.';
  const out = await prepareMeetingRevision(db, {
    ...input,
    changes: [],
    transcript,
    conditionalRemovals: [
      { action: 'remove', item: 'USB-D', evidence: transcript },
      { action: 'remove', item: 'power conditioner', evidence: transcript },
    ],
  });
  expect(out.review).toEqual([expect.stringContaining('USB-D')]);
  expect(out.unchanged).toEqual([expect.stringContaining('power conditioner')]);
  expect(out.draftId).toBeUndefined();
  expect(await listQuotes(ctx.db, tenantId)).toHaveLength(1);
});

it('matches equipment in a nested room using an unambiguous alias and leaves adjacent accessories intact', async () => {
  const { input, ctx, tenantId, create } = await fixture();
  const base = suite[0]!;
  const src = await create([
    { ...base, id: 'd', name: 'Acme Network Touch Panel', location: 'Floor 2 > Primary Bedroom', sku: 'ctp' },
    { ...base, id: 'e', name: 'Acme Touchscreen Mount', location: 'Floor 2 > Primary Bedroom', sku: 'ctp-m' },
    { ...base, id: 'f', name: 'Acme Network Touch Panel', location: 'Foyer', sku: 'ctp' },
  ]);
  const transcript = 'Remove the touchscreen in the master bedroom.';
  const out = await prepareMeetingRevision(db, {
    ...input,
    transcript,
    changes: [{ action: 'remove', item: 'touchscreen', location: 'master bedroom', evidence: transcript }],
  });
  expect(out.quoteId).toEqual(src.id);
  expect(out.applied).toHaveLength(1);
  const child = await getQuote(ctx.db, tenantId, out.draftId!);
  expect(child?.lines.filter((l) => l.sku === 'ctp').map((l) => l.location)).toEqual(['Foyer']);
  expect(child?.lines.find((l) => l.sku === 'ctp-m')).toBeTruthy();
});

it('adds new equipment only from a single verified catalog record with price, cost and labor', async () => {
  const { input, ctx, tenantId, quote } = await fixture();
  const product = productInputSchema.parse({
    name: 'Studio Console',
    sku: 'SC-20',
    priceCents: 9900,
    costCents: 7000,
    laborHours: 0.25,
    manufacturer: 'Test',
    pricingStatus: 'verified',
  });
  const { product: record } = await saveProductForm(ctx.db, tenantId, product, new Date().toISOString());
  const transcript = 'Add the SC-20 to the Office.';
  const change: MeetingChange = { action: 'add', item: 'SC-20', location: 'Office', evidence: transcript };
  const out = await prepareMeetingRevision(db, { ...input, transcript, changes: [change] });
  expect(out.review).toEqual([]);
  const child = await getQuote(ctx.db, tenantId, out.draftId!);
  expect(child?.lines.find((l) => l.productId === record.id)).toMatchObject({
    quantity: 1,
    priceCents: 9900,
    costCents: 7000,
    laborHours: 0.25,
    location: 'Office',
  });
});

import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { setProposalsContext } from '../../server/proposals';
import { ownedPlayerVisit, verifiedOwnedPlayerVisit } from '../../server/proposals/consultations/owned-setup';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { estimateCompleteness, noSelectedEquipment } from '../../server/proposals/consultations/estimate-completeness';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';

const input = [
  'Owner: We bought one Apple TV 4K with Ethernet. We have all the cables.',
  "Ben: We'll connect your Apple TV 4K in the library, hook up your HDMI and network cable and check playback.",
  'Owner: Yes. The last visit took two hours.',
  "Ben: I'm putting one hour of labor total on the proposal for the visit. That covers everything. Labor only.",
  'Owner: Sounds good.',
].join('\n');
const scope =
  'Connect the existing Apple TV 4K in the library using the existing HDMI and Ethernet cables and verify playback.';
const base = (): DraftPlan => ({
  title: 'Player setup',
  summary: '',
  rooms: [],
  scope,
  assumptions: [],
  lines: [],
  labor: [],
  openQuestions: [],
  finished: true,
});
const review = {
  hours: 1,
  checks: [],
  gaps: [],
  engineering: { findings: ['Critical · ' + noSelectedEquipment], status: 'local', costCents: 0, searches: 0 },
};
it('keeps a single agreed labor budget without assuming an unspoken SKU, adding hardware or double counting it', () => {
  const plan = base();
  applyCrewCommitments(plan, [], input);
  expect(plan.labor).toEqual([expect.objectContaining({ key: 'task-owned-player-visit', room: 'Library', hours: 1 })]);
  expect(plan.lines).toHaveLength(0);
  expect(verifiedOwnedPlayerVisit(plan, 1)).toBe(true);
  expect(estimateCompleteness(plan, review).blockers).toEqual([]);
  const other = 'Critical · Check electrical safety.';
  const findings = [...review.engineering.findings, other];
  expect(estimateCompleteness(plan, { ...review, engineering: { ...review.engineering, findings } }).blockers).toEqual([
    other,
  ]);
  expect(verifiedOwnedPlayerVisit(plan, 2)).toBe(false);
  plan.labor[0].key = 'task-owned-player';
  expect(estimateCompleteness(plan, review).blockers.join(' ')).toMatch(/Labor only.*No selected equipment/);
});
it('respects a named owner and a separate approval from the same speaker', () => {
  const p = base();
  applyCrewCommitments(p, [], input.replaceAll('Owner:', 'Jamie:'));
  expect(verifiedOwnedPlayerVisit(p, 1)).toBe(true);
  p.rooms.push('Unrelated room');
  expect(verifiedOwnedPlayerVisit(p, 1)).toBe(false);
});
it.each([
  input.replace('We bought', 'Are we buying'),
  input.replace('We bought', 'We own some DVDs, considering'),
  input.replace('Owner: Yes.', 'Customer: Yes.'),
  input.replaceAll('Owner:', 'Builder:'),
  input.replace('Yes.', 'Maybe.'),
  input.replace('Yes.', "Yes, but don't install it yet."),
  input.replace('Labor only.', 'Supply only.'),
  input.replace('one Apple', 'two Apple'),
  input.replace('4K with Ethernet', '4K with Wi-Fi only'),
  input.replace('one hour of labor total', 'some time'),
  input.replace('one hour of labor total', 'five hours of labor total'),
  input.replace('one hour of labor total', 'one hour of labor per person'),
  input.replace('Owner: Sounds good.', 'Owner: I already paid for this visit.'),
  input + "\nOwner: Actually, I'll do it myself.",
  input + '\nOwner: Hold off on the player.',
  input + '\nOwner: I also want you to install a TV.',
  input + '\nOwner: Please visit again tomorrow.',
  input + '\nOwner: For the other job just do what we agreed.',
  input + '\nOwner: Please also connect the second Apple TV.',
  input + '\nOwner: Please bill the second room as well.',
  input + '\nOwner: I want you to replace the switch too.',
  input + '\nOwner: I want a soundbar instead.',
  input + '\nOwner: Leave that out.',
  input + '\nOwner: Never mind.',
  input + '\nOwner: That is already done.',
  input + '\nBen: I will come back to finish it in the morning.',
  input + '\nBen: I will also install a camera in the hall.',
  input + '\nOwner: Please mount a second television in the library.',
  input + '\nBen: We will pull a new Ethernet cable, too.',
])('holds unapproved, withdrawn, paid, uncertain or mixed work (%#)', (text) => {
  const plan = base();
  applyCrewCommitments(plan, [], text);
  expect(plan.lines).toEqual([]);
  expect(plan.labor).toEqual([]);
  expect(plan.rooms).toEqual([]);
});
it('retains contradictory wiring, scope or unresolved ownership questions for review', () => {
  const conflict: Partial<DraftPlan>[] = [
    { rooms: ['Other room'] },
    { openQuestions: ['Confirm equipment and labor on the second system.'] },
    { scope: scope + ' Install a camera on the desk.' },
    { scope: scope + ' Do not install the Apple TV.' },
    {
      openQuestions: [
        'Design review · Confirm client-supplied installation in Library. Verify the exact equipment, quantity and approved work before adding time.',
      ],
    },
    {
      prewire: [
        {
          room: 'Library',
          endpoint: 'data',
          status: 'new',
          locations: 1,
          cablesPerLocation: 1,
          path: '',
          access: 'unknown',
          transition: false,
          cuts: false,
          evidence: 'hook up your HDMI and network cable',
        },
      ],
    },
    { labor: [{ key: 'manual', room: 'Library', description: 'Existing labor', hours: 1, note: '' }] },
    { lines: [part('Low-voltage service', 1)] },
  ];
  for (const entry of conflict) {
    const plan = { ...base(), ...entry };
    const original = structuredClone(plan);
    expect(ownedPlayerVisit(plan, input)).toBeUndefined();
    expect(plan).toEqual(original);
  }
});

it('rehearses an unpriced customer-owned device through the normal consultation compiler', async () => {
  await resetDb();
  setProposalsContext(undefined);
  try {
    await os();
    const admin = await createUser({ email: 'clientsetup@example.com', role: 'admin' });
    const session = await loggedIn(admin.email);
    const token = (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: ['proposals:write'], name: 'Visit rehearsal' })
        .expect(201)
    ).body.token;
    await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,model,category,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
      values('clientbox','protech','Apple TV 4K 128 GB (Wi-Fi and Ethernet)','Apple','MN893LL/A','mn893lla','TV 4K Wi-Fi + Ethernet with 128GB storage','A/V Sources > Media Players & Servers','verified','apple tv 4k ethernet 128gb',12345,47500,0.5,'2026','2026')`);
    const raw = { synthetic: true, transcript: input };
    const reading = {
      title: 'Library streaming player',
      summary: 'Set up the player supplied by the client.',
      scope,
      assumptions: [],
      questions: [],
      items: [],
      options: [],
      searches: [],
      requirements: [
        {
          role: 'dataWire',
          state: 'existing',
          room: 'Library',
          quantity: 1,
          cites: [2, 3],
          anchor: 'network cable',
          model: '',
        },
      ],
      clientInstallations: [{ productId: 'clientbox', room: 'Library', quantity: 1, cites: [1, 2, 3, 4, 6, 7, 8, 9] }],
      prewire: ['display', 'data'].map((endpoint) => ({
        room: 'Library',
        endpoint,
        status: 'reuse',
        locations: 1,
        cablesPerLocation: 1,
        path: '',
        access: 'unknown',
        transition: false,
        cuts: false,
        evidence: 'hook up your HDMI and network cable',
        cites: [2, 3, 4],
      })),
    };
    const result = (
      await request(app)
        .post('/api/agent/tools/proposals_rehearse_estimate')
        .set('Authorization', 'Bearer ' + token)
        .send({ ...raw, readings: [JSON.stringify(reading)] })
        .expect(200)
    ).body.result;
    expect(result.report.scope).toMatch(/Apple TV 4K/);
    expect(result.report.scope).not.toMatch(/128 GB|crew|hours?|sign in/i);
    expect(result).toMatchObject({
      saved: false,
      paidRunStarted: false,
      status: 'review',
      report: {
        hours: 1,
        equipmentCents: 0,
        laborCents: 29500,
        completeness: { status: 'review', wiring: { unresolved: 0 } },
      },
    });
    expect(result.proposal.lines.some((l: { kind: string }) => l.kind === 'equipment')).toBe(false);
    expect(JSON.stringify(result.report.confirmations)).not.toMatch(
      /no selected equipment|labor only|unresolved wiring|client-supplied installation/i,
    );
  } finally {
    setProposalsContext(undefined);
  }
});
function part(name: string, hours: number): DraftLine {
  return {
    key: name,
    productId: name,
    name,
    room: 'Media Room',
    quantity: 1,
    laborHoursPerUnit: hours,
    source: 'pricelist',
    sku: name,
    manufacturer: 'Brand',
    model: '',
    category: '',
    system: 'Video',
    note: '',
    taxable: true,
    priceCents: 25000,
    costCents: 12500,
    msrpCents: null,
    imageUrl: '',
  };
}
const history = { matches: [], notes: [], eligible: 0, adjustments: [], accessories: [] };
const display = [
  'Customer: We have a Sony on the table. I want it on the wall.',
  "Ben: It's the 55 inch X90L. We can use a tilt bracket for that.",
  'Ben: We can hang your Sony, connect the soundbar and check the remote.',
  'Customer: Please do.',
  'Ben: The studs line up with the bracket.',
  'Ben: Media room. Their X90L. Tilt bracket and soundbar.',
].join('\n');
const screenScope = 'Install the new tilt bracket in the media room and hang your Sony at the agreed height.';
it('credits the sold tilt bracket against an approved display and sells no new screen', () => {
  const lines = [part('Tilt TV Mount', 1), part('Soundbar', 0.75)];
  const p = { ...base(), lines, scope: screenScope };
  const unresolved = 'Design review · Confirm client-supplied installation in Media Room. ';
  const other = unresolved + 'Verify the exact equipment, quantity and approved work before adding time.';
  p.openQuestions.push(unresolved + 'Confirm approval to mount the 55-inch X90L display.', other);
  const original = structuredClone(lines);
  const result = estimateLabor(p, history, display);
  expect(result).toMatchObject([{ hours: 0.5, credit: 1, task: 'Mount and check the existing 55-inch TV' }]);
  expect(p.lines).toEqual(original);
  expect(p.labor).toEqual([expect.objectContaining({ key: 'task-owned-screen', room: 'Media Room', hours: 0.5 })]);
  expect(p.openQuestions).toContain(other);
  expect(p.openQuestions.join(' ')).not.toMatch(/Confirm approval to mount the 55-inch X90L/);
  expect(p.openQuestions.join(' ')).toMatch(/mounting compatibility/);
  expect(estimateLabor(p, history, display)).toEqual(result);
});
it('recognizes a fully credited display at the size limit and rejects duplicate brackets', () => {
  const tilt = part('Tilt TV Mount', 1.5);
  const p = { ...base(), lines: [tilt], scope: screenScope };
  expect(estimateLabor(p, history, display.replace('55 inch', '65 inch'))).toMatchObject([{ hours: 0, credit: 1.5 }]);
  expect(p.labor).toEqual([]);
  for (const lines of [
    [{ ...tilt, quantity: 2 }],
    [tilt, { ...tilt, key: 'other' }],
    [{ ...tilt, clientSupplied: true as const }],
  ]) {
    expect(estimateLabor({ ...base(), lines, scope: screenScope }, history, display)).toEqual([]);
  }
});
it.each([
  display.replace('Please do.', 'I will let you know.'),
  display.replace('55 inch', '66 inch'),
  display.replace('The studs line up with the bracket.', 'The studs are not aligned.'),
  display.replace(
    'The studs line up with the bracket.',
    'The studs line up with the bracket. The VESA pattern is not confirmed.',
  ),
  display.replace('Media room.', 'Media room or den.'),
  display.replace('We have a Sony', 'We have a Sony speaker'),
  display.replace('Customer: Please do.', 'Customer: Please do, if the mount fits.'),
  display.replace('Customer: Please do.', 'Customer: Do not mount that TV.'),
  display.replace('Customer: Please do.', 'Customer: Sure, I can hang it.'),
  display.replace('55 inch', '70 inch'),
  display.replace('Media room.', 'Den.'),
  display.replace('Their X90L.', 'Their QN90B.'),
  display.replace('55 inch', '75 inch'),
  display.replace('have a Sony', 'have a Sony remote'),
  display + '\nCustomer: We will mount the TV ourselves.',
  display + '\nCustomer: Leave it on the table.',
  display + '\nCustomer: Skip the TV work.',
  display + '\nCustomer: Supply only.',
  display + '\nCustomer: Make that two displays.',
  display + '\nCustomer: We need both TVs mounted.',
  display + '\nCustomer: The TV mount is already paid.',
  display + '\nCustomer: Actually, hang it in the family room.',
  display + '\nCustomer: Actually, the other Sony in the den.',
  display + '\nCustomer: Make that the 65 inch one.',
  display + '\nCustomer: It is a second TV, too.',
  display + '\nCustomer: Can you come back after the wall is painted?',
  display + '\nCustomer: We need a return visit.',
  display + '\nBen: The VESA pattern is unknown. I am not sure it will fit.',
  display.replace('The studs line up with the bracket.', 'Do the studs line up with the bracket?'),
  display.replace('The studs line up with the bracket.', 'I have not checked the studs.'),
  display + '\nCustomer: Cancel that.',
])('holds display work when it is unconfirmed or changes (%#)', (text) => {
  const p = { ...base(), lines: [part('Tilt TV Mount', 1)], scope: screenScope };
  expect(estimateLabor(p, history, text)).toEqual([]);
});

// Meeting text, participants, property, price and address stay out of web tools.
// Only constant public terms and canonical identifiers from this customer's saved catalog lines leave the app.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { engineeringRuns } from '@shared/schema/engineering';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { catalogPart, MODEL, searchEngineeringTopics } from '../engineering/research';
import { reserveReview } from '../engineering/settings';
import { recordUsage } from '../engineering/usage';
import { readEvidence, saveEvidence } from '../engineering/cache';
import { sha256 } from '../lib/crypto';

type Input = { customerId: string; quoteId?: string; questions: string[] };
type Result = { activity: string[]; review: string[] };
const makerSites: Record<string, string> = {
  UniFi: 'ui.com',
  Ubiquiti: 'ui.com',
  eero: 'eero.com',
  Araknis: 'snapav.com',
  'Araknis Networks': 'snapav.com',
  Episode: 'snapav.com',
  'Snap One': 'snapav.com',
  Control4: 'control4.com',
  Sonos: 'sonos.com',
  Lutron: 'lutron.com',
  Samsung: 'samsung.com',
  Sony: 'sony.com',
  LG: 'lg.com',
  Epson: 'epson.com',
  Denon: 'denon.com',
  Yamaha: 'yamaha.com',
  'Origin Acoustics': 'originacoustics.com',
  KGEAR: 'kgear.it',
  Resideo: 'resideo.com',
  'First Alert': 'firstalert.com',
  Schlage: 'schlage.com',
  Yale: 'yalehome.com',
  Sanus: 'sanus.com',
  Ring: 'ring.com',
  Binary: 'snapav.com',
  Axis: 'axis.com',
};
const topics: [RegExp, string, string[]][] = [
  [
    /\b(?:smoke|fire alarm|carbon monoxide)\b/i,
    'residential smoke and carbon monoxide alarm placement and interconnection',
    ['usfa.fema.gov', 'cpsc.gov', 'nfpa.org'],
  ],
  [
    /\b(?:poe|wi-?fi|gateway|router|network|switches|ethernet|mesh|access points?|bridge mode)\b/i,
    'network equipment',
    ['ui.com', 'eero.com', 'snapav.com', 'cisco.com'],
  ],
  [
    /\b(?:projector|projection|throw distance|lens shift)\b/i,
    'projector installation throw and image size',
    ['epson.com', 'sony.com', 'benq.com'],
  ],
  [
    /\b(?:televisions?|tvs?|display|oled|qled|vesa|anti.glare)\b/i,
    'TV display',
    ['samsung.com', 'lg.com', 'sony.com', 'sanus.com'],
  ],
  [
    /\b(?:speaker|subwoofer|amplifier|audio|av receiver|soundbar|streaming)s?\b/i,
    'audio systems',
    ['sonos.com', 'snapav.com', 'control4.com', 'denon.com', 'yamaha.com'],
  ],
  [
    /\b(?:hdmi|cat[56]e?|balun|hdbaset|fiber optics?)\b/i,
    'signal transport',
    ['hdmi.org', 'hdbaset.org', 'snapav.com'],
  ],
  [/\b(?:cameras?|nvr|video doorbell|surveillance)\b/i, 'security camera', ['ui.com', 'axis.com', 'ring.com']],
  [
    /\b(?:alarm|keypad|door lock|contact sensor|chime)s?\b/i,
    'security equipment',
    ['firstalert.com', 'resideo.com', 'ring.com', 'schlage.com'],
  ],
  [/\b(?:lighting|shades?|dimmers?|keypads?)\b/i, 'lighting and shade controls', ['lutron.com', 'control4.com']],
];
const vocabulary = [
  'touchscreen',
  'bridge mode',
  'double NAT',
  'router',
  'gateway',
  'mesh',
  'VLAN',
  'Ethernet',
  'Cat6',
  'Cat5e',
  'PoE',
  'PoE+',
  'PoE++',
  'wireless',
  'bandwidth',
  'network switch',
  'port',
  'power budget',
  'port count',
  'ports',
  'throw distance',
  'access point',
  'projector',
  'screen',
  'subwoofer kit',
  'receiver',
  'watts',
  'lumens',
  'nits',
  'refresh rate',
  'attenuation',
  'power supply',
  'wall mount',
  'wattage',
  'throughput',
  'impedance',
  'channel',
  'zone',
  'amplifier',
  'speaker',
  'subwoofer',
  'casting',
  'streaming',
  'AirPlay',
  'Bluetooth',
  'synchronization',
  'driver',
  'firmware',
  'latency',
  'frequency',
  'voltage',
  'battery',
  'interconnect',
  'wired',
  'wireless kit',
  'projection',
  'lens shift',
  'clearance',
  'mount',
  'contrast',
  'glare',
  'OLED',
  'VESA',
  'HDR',
  'HDMI',
  'HDBaseT',
  'ARC',
  'eARC',
  '4K',
  '8K',
  'extender',
  'distance',
  'resolution',
  'retention',
  'storage',
  'protocol',
  'dimming',
  'compatibility',
  'adapter',
  'integration',
  'chime',
  'backset',
  'load',
  'USB',
  'Zigbee',
  'Z-Wave',
  'Matter',
  'Thread',
];
const mentions = (q: string, s: string) =>
  (' ' + q.toLowerCase().replace(/[^a-z0-9+]/g, ' ') + ' ').includes(
    ' ' + s.toLowerCase().replace(/[^a-z0-9+]/g, ' ') + ' ',
  );
const hardware = z.object({ manufacturer: z.string(), model: z.string(), sku: z.string(), productId: z.string() });
async function products(db: Db, input: Input) {
  if (!input.quoteId) return [];
  const { rows } = await db.execute(sql`
    select distinct p.id as "productId",p.manufacturer,p.model,p.sku from proposals.quotes q
    join proposals.opportunities o on o.tenant_id=q.tenant_id and o.id=q.opportunity_id and o.deleted_at is null
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
    cross join lateral jsonb_array_elements(core.engineering_quote_content(q.id)->'lines') l
    join proposals.products p on p.id=l->>'productId' and p.tenant_id=q.tenant_id and p.pricing_status='verified'
      and p.sku=l->>'sku' and p.manufacturer=l->>'manufacturer' and p.model=l->>'model'
    where q.id=${input.quoteId} and q.tenant_id=${PROTECH_TENANT} and c.customer_id=${input.customerId}
    and l->>'kind'='equipment' limit 150`);
  return rows.flatMap((r) => {
    const parsed = hardware.safeParse(r);
    if (!parsed.success) return [];
    const part = catalogPart(parsed.data);
    return part && makerSites[part.brand] ? [part] : [];
  });
}
type Part = Awaited<ReturnType<typeof products>>[number];
const safety = /\b(?:smoke|fire|carbon monoxide|egress|electric(?:al)?|code|safety|permit)\b/i;
const technical =
  /\b(?:research|compatib\w*|integrat\w*|verify|check|support\w*|spec\w*|confirm|clarify|determine|require\w*|code|guidance|investigate|protocol|capabilit\w*|power|bridge|glare|clearance|fit|recommend\w*)\b/i;
function project(q: string, parts: Part[]) {
  // Scope reconciliation and postponed checks cannot be answered by product search.
  if (
    /^(?:Verify scope before editing|Not applied|Unmatched meeting action|Add |Remove )/i.test(q) ||
    /\b(?:deferred|superseded|no longer needed|no (?:current.phase )?check (?:is )?needed)\b/i.test(q)
  )
    return;
  if (
    (!technical.test(q) && !q.includes('?')) ||
    /\b(?:send|sign|bill|approve|decline|purchase|order|quote total|payment)\b/i.test(q)
  )
    return;
  const topic = topics.find(([match]) => match.test(q));
  const precise = parts.filter((p) => mentions(q, p.model)).slice(0, 3);
  const brands = Object.keys(makerSites).filter((b) => mentions(q, b));
  const terms = vocabulary.filter((t) => mentions(q, t));
  if (!topic && !precise.length && !(brands.length && terms.length)) return;
  if (!terms.length && !brands.length && !precise.length && !safety.test(q)) return;
  const publicSafety = topic === topics[0];
  const subject = [...new Set([topic?.[1], ...brands, ...terms])].filter(Boolean).join(' · ');
  const models = precise.map((p) => p.brand + ' ' + p.model);
  const sites = [...brands, ...precise.map((p) => p.brand)].map((b) => makerSites[b]!);
  const domains = publicSafety || !sites.length ? (topic?.[2] ?? []) : [...new Set(sites)];
  const query = { subject, models, domains };
  return {
    query,
    hash: sha256(JSON.stringify(['meeting-research-v2', MODEL, query])),
    precise,
    terms,
    publicSafety,
  };
}
const fact = z.object({ detail: z.string(), url: z.string(), direct: z.boolean() });
type Fact = z.infer<typeof fact>;
type Topic = NonNullable<ReturnType<typeof project>>;
function checked(topic: Topic, findings: Awaited<ReturnType<typeof searchEngineeringTopics>>): Fact | undefined {
  const match = findings.find((f) =>
    topic.publicSafety
      ? /smoke|carbon monoxide/i.test(f.excerpt)
      : topic.precise.length
        ? topic.precise.every((p) => mentions(f.excerpt, p.model))
        : topic.terms.some((t) => mentions(f.excerpt, t)),
  );
  if (!match) return;
  const devices = [
    'touchscreen',
    'projector',
    'subwoofer',
    'access point',
    'doorbell',
    'amplifier',
    'camera',
    'router',
    'network switch',
    'subwoofer kit',
    'bridge mode',
  ];
  if (
    !topic.publicSafety &&
    devices.some(
      (d) => topic.terms.includes(d) && ![match.excerpt, match.detail].every((text) => mentions(text, d)),
    )
  )
    return;
  if (
    !topic.publicSafety &&
    !topic.precise.length &&
    !topic.terms.some((t) => mentions(match.detail, t) && mentions(match.excerpt, t))
  )
    return;
  const value = match.detail.match(/\b\d+(?:\.\d+)?\s*(?:W|watts?|V|volts?|ohms?|Ω|ports?|x\s*\d+|p|K)\b/gi);
  const corroborated = value?.length === 1 && match.excerpt.toLowerCase().includes(value[0]!.toLowerCase());
  return {
    url: match.url,
    detail: match.detail,
    direct:
      !!corroborated &&
      findings.length === 1 &&
      match.result === 'supporting_document' &&
      topic.precise.length === 1 &&
      !/\b(?:may|might|could|unconfirmed|unknown|unless|if)\b/i.test(match.detail),
  };
}
async function investigate(db: Db, requests: Topic[], results: Map<string, Fact>) {
  const cached = await readEvidence(
    db,
    PROTECH_TENANT,
    requests.map((t) => t.hash),
  );
  for (const entry of cached) {
    const record = fact.safeParse(entry.evidence);
    if (record.success) results.set(entry.fingerprint, record.data);
  }
  const batch = requests.filter((t) => !results.has(t.hash)).slice(0, 4);
  if (!batch.length) return;
  const id = randomUUID();
  const reservation = await reserveReview(db, id, undefined, results.size, true);
  if (!reservation?.apiKey) return;
  let complete = false;
  try {
    const findings = await searchEngineeringTopics(
      {
        apiKey: reservation.apiKey,
        fetch,
        signal: AbortSignal.timeout(60000),
        onUsage: (u) => recordUsage(db, id, u),
      },
      batch.map((t) => t.query),
    );
    const saved = new Map<string, Fact>();
    batch.forEach((t, i) => {
      const item = checked(
        t,
        findings.filter((f) => f.part === i),
      );
      if (item) {
        saved.set(t.hash, item);
        results.set(t.hash, item);
      }
    });
    if (saved.size) await saveEvidence(db, PROTECH_TENANT, saved);
    complete = true;
  } finally {
    await db
      .update(engineeringRuns)
      .set({ outcome: complete ? 'completed' : 'failed', incomplete: !complete })
      .where(eq(engineeringRuns.id, id));
  }
}
export async function researchMeeting(db: Db, input: Input): Promise<Result> {
  const activity: string[] = [];
  const review = [...new Set(input.questions)];
  if (!review.length || !input.customerId) return { activity, review };
  try {
    const parts = await products(db, input);
    const tasks = review.map((q) => ({ q, topic: project(q, parts) }));
    const requested = new Map(tasks.flatMap(({ topic }) => (topic ? [[topic.hash, topic] as const] : [])));
    if (!requested.size) return { activity, review };
    const results = new Map<string, Fact>();
    await investigate(db, [...requested.values()], results);
    const resolved = new Set<string>();
    for (const { topic, q } of tasks) {
      if (!topic) continue;
      const f = results.get(topic.hash);
      if (!f) continue;
      const text =
        'Engineering · ' +
        [...topic.query.models, topic.query.subject].filter(Boolean).join(' · ') +
        ' — ' +
        f.detail +
        ' ' +
        f.url;
      if (!activity.includes(text)) activity.push(text);
      // Only a narrow model-specific public specification can be settled. A model
      // result never proves the measurements, jurisdiction or actual site conditions.
      if (
        f.direct &&
        !safety.test(q) &&
        /^(?:verify|check|confirm|research) (?:the )?(?:rated |maximum |minimum )?(?:wattage|voltage|impedance|resolution|port count|power budget) (?:of|for) [a-z0-9._+-]+[.?]?$/i.test(
          q,
        )
      )
        resolved.add(q);
    }
    if (!results.size)
      activity.push(
        'Engineering found no verified public answer or the research allowance was unavailable. Technical questions remain open.',
      );
    return { activity, review: review.filter((q) => !resolved.has(q)) };
  } catch {
    return {
      activity: ['Engineering could not complete the source check. Technical questions remain open.'],
      review,
    };
  }
}

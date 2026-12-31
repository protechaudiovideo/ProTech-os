import { recheckScope } from './estimate-dependencies';
import { sonosShelfReviews } from './design-capacity';
import type { EstimateItem, EquipmentCheck } from '@shared/estimating';
import { calculateNetwork } from '@shared/network-planner';
import { networkCoverage } from '@shared/network-coverage';
import type { NetworkNode } from '@shared/network-types';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import type { Db } from '../../db';
import { connectNetwork, maxNodes } from '../../engineering/network-map';
import { loadCatalog } from '../../origin/catalog';
import { getBusinessRule } from '../../rules/store';
import { ampSkus, audioSpeaker, matchAudio } from './audio-matching';
import { calculatorVersions } from './calculator-revisions';
import { catalog } from './openai-draft';
import { retentionSkus, sizeRetention } from './retention';
import { latestEstimate } from './estimate-store';
import { notFound } from '../../lib/http';

type Saved = Pick<EstimateItem, 'sku' | 'quantity' | 'room' | 'name'>;

// Reconstruct only a provisional topology. An estimate predates the installer's
// port assignments and lacks confirmed wiring modes. Never write this to a quote.
export function checkNetwork(items: Saved[]) {
  const nodes: NetworkNode[] = [];
  const issues = new Set<string>();
  for (const item of items) {
    const profile = networkCoverage(item);
    if (!profile) continue;
    for (const field of profile.missing) issues.add(profile.sku + ' · ' + field);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || nodes.length + item.quantity > maxNodes) {
      issues.add('Verify quantities or split the design by network before checking capacity.');
      return { issues: [...issues], switches: [], devices: 0 };
    }
    for (let j = 0; j < item.quantity; j++)
      nodes.push({ id: String(nodes.length + 1), sku: profile.sku, room: item.room });
  }
  const network = calculateNetwork(connectNetwork(nodes));
  for (const issue of network.issues) issues.add(issue.message);
  return { issues: [...issues], switches: network.switches, devices: nodes.length };
}

export async function recheck(db: Db, kind: 'studio' | 'native', id: string): Promise<EquipmentCheck> {
  const run = await latestEstimate(db, kind, id, false);
  if (run?.status !== 'completed' || !run.report) throw notFound('No completed estimate is available.');
  const items = run.report.items;
  if (
    !items?.length ||
    items.length > maxNodes ||
    items.some((i) => typeof i.sku !== 'string' || typeof i.name !== 'string' || typeof i.room !== 'string')
  )
    return {
      runId: run.id,
      notes: [],
      issues: ['No complete equipment list is available. Revisit the original scope.'],
    };
  const origin = await loadCatalog(db);
  const terms = [
    ...new Set(
      [...items.map((i) => i.sku), ...ampSkus, ...origin.amps.map((a) => a.name), ...retentionSkus].map((s) =>
        s.trim().toLowerCase(),
      ),
    ),
  ];
  const [rows, pricing] = await Promise.all([
    catalog(db, terms, false, true, true),
    getBusinessRule(db, 'proposalPricing'),
  ]);
  const products = [...rows.values()].flatMap((p) => {
    const priceCents = productLinePrice(p, pricing);
    if (p.supplier === CLIENT_SUPPLIED || !priceCents || priceCents < 0) return [];
    return [{ ...p, priceCents, laborHoursPerUnit: Number(p.labor) }];
  });
  const issues = new Set<string>();
  const notes: string[] = [];
  for (const issue of await recheckScope(db, kind, id, run.id, run.report)) issues.add(issue);
  const lines = items.flatMap((item, i) => {
    const matches = products.filter((p) => p.sku.trim().toLowerCase() === item.sku.trim().toLowerCase());
    if (matches.length !== 1) {
      issues.add('Verify current catalog match for ' + (item.sku || item.name) + '.');
      return [];
    }
    return [{ ...matches[0], key: String(i), room: item.room, quantity: item.quantity }];
  });
  const matched = new Map(lines.map((line) => [line.key, line]));
  const equipment = items.map((item, i) => matched.get(String(i)) ?? item);
  for (const review of sonosShelfReviews(equipment)) issues.add(review);
  const network = checkNetwork(equipment);
  if (network.devices) notes.push(network.devices + ' network devices in a provisional connection map.');
  for (const s of network.switches)
    notes.push(
      s.used +
        ' of ' +
        s.limit +
        ' planned ports · ' +
        (s.watts == null ? 'unknown PoE load' : s.watts + ' W of ' + s.budget + ' W PoE') +
        '.',
    );
  for (const issue of network.issues) issues.add(issue);
  const cameras = equipment.flatMap((line) => {
    const sku = networkCoverage(line)?.sku ?? line.sku;
    return /^UVC-|^208358$/i.test(sku) ? [{ sku, quantity: line.quantity }] : [];
  });
  if (cameras.length) {
    const storage = sizeRetention(cameras, products);
    if (storage.note) notes.push(storage.note);
    if (storage.issue) issues.add(storage.issue);
    if (storage.sku && !items.some((i) => i.sku.toLowerCase() === storage.sku!.toLowerCase()))
      issues.add(
        'Compare the saved recorder and drives with the current single-UNVR recommendation of ' +
          storage.capacityTB +
          ' TB.',
      );
  }
  if (lines.some(audioSpeaker)) {
    const result = matchAudio(lines, products, origin, '');
    for (const message of result.questions) issues.add(message);
    for (const amp of result.amplifiers)
      issues.add('Review missing amplification · ' + amp.quantity + ' × ' + amp.sku + '.');
    notes.push(...result.notes);
  }
  if (!notes.length && !issues.size) notes.push('No supported network or audio equipment on this estimate.');
  return { runId: run.id, versions: calculatorVersions(origin), notes, issues: [...issues] };
}

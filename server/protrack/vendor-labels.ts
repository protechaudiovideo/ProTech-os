import type { Label } from '@shared/schema/protrack';
import { storage } from './storage';

interface VendorPackageCandidate {
  itemName?: string | null;
  name?: string | null;
  emailSubject?: string | null;
  isOriginAcoustics?: boolean;
  isBhPhoto?: boolean;
  isUniFi?: boolean;
}

export function getVendorLabelNames(candidate: VendorPackageCandidate): string[] {
  const name = candidate.itemName || candidate.name || '';
  const subject = candidate.emailSubject || '';
  // Prefer the shipment source over brands mentioned in the product name.
  if (candidate.isBhPhoto || /\bB(?:&|&amp;)H\s+Photo\b/i.test(subject)) return ['B&H Photo'];
  if (candidate.isUniFi) return ['UniFi'];
  if (candidate.isOriginAcoustics || /\borigin acoustics\b/i.test(`${subject} ${name}`)) return ['Origin Acoustics'];
  return [];
}

// Skip known assignments cheaply. The transaction checks again under lock, including
// for the historical correction of inferred UniFi labels on shipments from B&H.
export async function applyVendorLabel(
  packageId: string, label: Label | undefined, mappings: Record<string, string[]>, unifiLabel: Label | undefined,
) {
  if (!label) return;
  const current = mappings[packageId]?.[0];
  const repairFrom = label.name === 'B&H Photo' ? unifiLabel?.id : undefined;
  if (current && current !== repairFrom) return;
  const link = await storage.changePackageLabel(packageId, label.id, { kind: 'automatic', repairFrom });
  if (!link) return;
  mappings[packageId] = [link.labelId];
  return current ? 'repaired' : 'added';
}

/** A timed-out pass returns null. Already-applied changes are safe to revisit. */
export async function backfillVendorLabels(deadline = Infinity): Promise<{ added: number; removed: number } | null> {
  const users = await storage.getAllUsers();
  const labelOwner = users.find(user => user.role === 'admin') || users[0];
  if (!labelOwner) {
    return { added: 0, removed: 0 };
  }

  const labels = await storage.getLabels();
  let originLabel = labels.find(label => label.name === 'Origin Acoustics');
  const unifiLabel = labels.find(label => label.name === 'UniFi');
  let bhPhotoLabel = labels.find(label => label.name === 'B&H Photo');

  originLabel ||= await storage.createLabel({
    userId: labelOwner.id,
    name: 'Origin Acoustics',
    color: '#00897B',
  });
  bhPhotoLabel ||= await storage.createLabel({
    userId: labelOwner.id,
    name: 'B&H Photo',
    color: '#D71920',
  });

  const labelByName = new Map([
    ['Origin Acoustics', originLabel],
    ['B&H Photo', bhPhotoLabel],
  ]);
  const mappings = await storage.getAllPackageLabelMappings();
  let added = 0;
  let removed = 0;

  for (const pkg of await storage.getPackages()) {
    if (Date.now() >= deadline) return null;
    const [name] = getVendorLabelNames(pkg);
    if (!name) continue;
    const result = await applyVendorLabel(pkg.id, labelByName.get(name), mappings, unifiLabel);
    if (result) added++;
    if (result === 'repaired') removed++;
  }

  return { added, removed };
}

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
  const labels: string[] = [];

  if (candidate.isUniFi && !candidate.isBhPhoto) labels.push('UniFi');
  if (candidate.isOriginAcoustics || /\borigin acoustics\b/i.test(`${subject} ${name}`)) {
    labels.push('Origin Acoustics');
  }
  if (
    candidate.isBhPhoto
    || /\bB(?:&|&amp;)H\s+Photo\b/i.test(subject)
  ) {
    labels.push('B&H Photo');
  }

  return labels;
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
  let unifiLabel = labels.find(label => label.name === 'UniFi');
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
    const assignedIds = new Set(mappings[pkg.id] || []);
    const vendorLabelNames = getVendorLabelNames(pkg);

    // B&H is the shipment source even when the product itself is made by
    // Ubiquiti. Remove labels previously inferred from product names.
    if (
      vendorLabelNames.includes('B&H Photo')
      && unifiLabel
      && assignedIds.has(unifiLabel.id)
    ) {
      await storage.removeLabelFromPackage(pkg.id, unifiLabel.id);
      assignedIds.delete(unifiLabel.id);
      removed++;
    }

    for (const labelName of vendorLabelNames) {
      const label = labelByName.get(labelName);
      if (label && !assignedIds.has(label.id)) {
        await storage.addLabelToPackage(pkg.id, label.id);
        assignedIds.add(label.id);
        added++;
      }
    }
  }

  return { added, removed };
}

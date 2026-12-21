// UniFi's capacity calculator estimates HQ/LQ recording with Super Encoding.
// https://ui.com/us/en/cloud-gateways/resource-calculator
// Detection Only saves events plus pre/post buffers. This is independent
// decimal-TB arithmetic with provisional rates, not a vendor guarantee.
// https://help.ui.com/hc/en-us/articles/27723320017815
// Start standard allowances at 8 TB. The 10 TB WD Purple Pro is a 7200 RPM
// CMR drive. A priced 6 TB entry alone does not establish an eligible model.
// https://help.ui.com/hc/en-us/articles/360037340954-UniFi-Storage-Requirements-and-Compatibility
// https://documents.westerndigital.com/content/dam/doc-library/en_us/assets/public/western-digital/product/internal-drives/wd-purple-pro-hdd/product-brief-wd-purple-pro-sata-hdd.pdf#page=3
export const RETENTION_VERSION = '2026.12.21.2';
const drives = [
  { tb: 8, sku: 'UACC-HDD-E-8TB' },
  { tb: 10, sku: '10TB WD Purple Pro Surveillance Internal Hard Drive HDD' },
  { tb: 16, sku: 'UACC-HDD-E-16TB' },
  { tb: 24, sku: 'UACC-HDD-E-24TB' },
];
export const retentionSkus = drives.map((d) => d.sku);

type Device = { sku: string; quantity: number; model?: string };
type Settings = { motionPercent?: number; days?: number; requestedTB?: number };
type Storage = {
  requiredTB: number | null;
  capacityTB: number | null;
  sku: string | null;
  note: string;
  issue: string | null;
};

const normalize = (s: string) => s.trim().toUpperCase();

// Aggregate per-device Mbps. Entry includes the lower-frame-rate package lens.
// https://techspecs.ui.com/unifi/door-access/uvc-g6-entry
export function stream(sku: string) {
  if (/^UVC-G6-(?:PRO-)?(?:TURRET|BULLET|DOME)(?:-[BW])?$/.test(sku)) return { name: '4K', mbps: 10 };
  if (/^UVC-G6-(?:MINI-DOME|INS)(?:-[BW])?$/.test(sku)) return { name: '4K', mbps: 10 };
  // Each 4K view uses the same provisional planning allowance. Dual imagers
  // double the single 4K allowance, irrespective of the number of physical ports.
  if (/^UVC-(?:AI-MS-2|G6-180)(?:-[BW])?$/.test(sku) || sku === '208358') return { name: 'Dual 4K', mbps: 20 };
  if (sku === 'UVC-G5-BULLET') return { name: '2K', mbps: 5 };
  if (sku === 'UVC-G6-ENTRY') return { name: 'G6 Entry', mbps: 8 };
  if (sku === 'UVC-G6-PRO-ENTRY') return { name: 'G6 Pro Entry', mbps: 16 };
  return null;
}

/** Single new UNVR with one drive. Catalog must contain eligible, priced items only. */
export function sizeRetention(
  lines: readonly Device[],
  catalog: readonly { sku: string }[],
  settings: Settings = {},
): Storage {
  const hold = (issue: string, requiredTB: number | null = null, note = ''): Storage => ({
    issue,
    requiredTB,
    note,
    sku: null,
    capacityTB: null,
  });
  const { days = 62, motionPercent = 25, requestedTB } = settings;
  if (
    !Number.isSafeInteger(days) ||
    days <= 0 ||
    !Number.isFinite(motionPercent) ||
    motionPercent <= 0 ||
    motionPercent > 100
  )
    return hold('Set a valid retention period and recording percentage.');
  // Two calendar months can span 62 days. Never shorten the company minimum.
  const target = Math.max(days, 62);
  const mix = new Map<string, number>();
  let rate = 0;
  let devices = 0;
  for (const line of lines) {
    const sku = normalize(line.sku);
    const model = normalize(line.model ?? '');
    const profile = stream(sku) ?? stream(model);
    if (!profile) {
      if ([sku, model].some((id) => /^UVC-|^G4 DOORBELL PRO$/.test(id)))
        return hold('Include the unrecognized UniFi camera model and its recording rate before sizing storage.');
      continue;
    }
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1)
      return hold('Resolve the number of cameras recording to the UNVR.');
    devices += line.quantity * (profile.name === 'Dual 4K' ? 2 : 1);
    rate += profile.mbps * line.quantity;
    const label = profile.name + ' at ' + profile.mbps + ' Mbps';
    mix.set(label, (mix.get(label) ?? 0) + line.quantity);
  }
  if (!devices) return hold('Identify the cameras recording to the UNVR before sizing storage.');
  // Convert Mbit/s to TB across recorded seconds. Leave 15% of total raw capacity free.
  const recordedTB = (rate * 86400 * target * (motionPercent / 100)) / (8 * 1e6);
  const requiredTB = Math.ceil((recordedTB / 0.85) * 100) / 100;
  const recording = motionPercent === 100 ? 'continuous' : motionPercent + '% motion including event buffers';
  const notes = [...mix].map(([label, n]) => n + ' × ' + label).join(', ');
  const note =
    'Provisional storage for ' +
    target +
    ' days, ' +
    recording +
    ', ' +
    notes +
    ', 15% reserve. Estimated minimum ' +
    requiredTB.toFixed(2) +
    ' TB.';
  // UNVR supports 18 4K cameras. Larger mixes require a separate host check.
  // https://techspecs.ui.com/unifi/physical-security/unvr
  if (devices > 18) return hold('Size recorder capacity for the large camera mix.', requiredTB, note);
  if (requestedTB !== undefined && requestedTB < requiredTB)
    return hold('The requested drive falls short of the retention target.', requiredTB, note);
  if (requestedTB !== undefined && requestedTB < 8)
    return hold('Verify a compatible 7200 RPM CMR model for storage under 8 TB.', requiredTB, note);
  for (const { sku, tb } of drives) {
    if (tb < requiredTB || (requestedTB !== undefined && tb !== requestedTB)) continue;
    const matches = catalog.filter((p) => normalize(p.sku) === normalize(sku));
    if (matches.length > 1)
      return hold('Resolve duplicate catalog entries for the ' + tb + ' TB drive.', requiredTB, note);
    if (matches.length === 1) {
      return {
        requiredTB,
        capacityTB: tb,
        sku: matches[0].sku,
        issue: null,
        note: note + ' One ' + tb + ' TB drive, no redundancy. Actual retention varies with activity and encoding.',
      };
    }
  }
  return hold(
    requestedTB !== undefined
      ? 'Requested drive is unavailable in the priced catalog.'
      : 'No single priced drive meets the target. Size a larger drive or array.',
    requiredTB,
    note,
  );
}

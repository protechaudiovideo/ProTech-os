import type { DraftLine, DraftPlan } from '@shared/schema/consultations';

type EstimateGap = { key: string; question: string; searches: string[]; critical: boolean };
const optional = /\b(?:optional|alternative|future|deferred|excluded|not included|phase (?:2|two)|if requested)\b/i;
const retained =
  /^(?:existing|reuse|reusing|retain|keep|already installed|(?:owner|customer|client|homeowner)[ -](?:supplied|provided))\b|\bsupplied by (?:the )?(?:owner|customer|client)\b/i;
const matches = (line: DraftLine, pattern: RegExp) =>
  [line.sku, line.model, line.name].some((s) => pattern.test(s?.trim() || ''));
const count = (lines: DraftLine[]) => lines.reduce((n, l) => n + l.quantity, 0);

const media = /\b(?:HDD|SSD|hard (?:disk )?drives?|hard disks?|surveillance drives?|recording storage)\b/i;
const host = /\b(?:(?:u?nvr|[dhx]vr)\d*|recorder|nas|server|pc|computer|laptop|gateway|dream machine|cloud key|UDM|UCK|enclosure)\b/i;

// A recorder advertised with a drive (even “0 TB HDD”) is still a
// recorder. Its disk cannot cover a second host or waive recorder labor.
export function separateDrive(line: DraftLine) {
  if (!matches(line, media)) return false;
  return [line.sku, line.name, line.model].every(label =>
    !host.test((label || '').split(/\s+(?:for|compatible with)\s+/i)[0]));
}

export function includesStorage(line: DraftLine) {
  return [line.name, line.model].some(label => media.test(label) &&
    !/\b(?:no|without|optional|supports?|up to|empty|bays?|slots?|not included|sold separately|0\s*TB)\b/i.test(label) &&
    /\b(?:with|includes?|included|pre[ -]?installed|built[ -]?in)\b/i.test(label));
}

// Included in the camera or recorder installation. Do not overwrite the
// active price list, import or manually itemized service work.
export function isBundledAccessory(line: DraftLine) {
  return matches(line, /^UACC-Camera-C?JB(?:-[BW])?$/i)
    || (separateDrive(line) && matches(line, /\b(?:hard (?:disk )?drive|HDD)\b/i))
    || (/^(?:UniFi|Ubiquiti)\b/i.test(line.manufacturer + ' ' + line.name) && /\bcamera junction box\b/i.test(line.name));
}

export function applyBundledLabor(plan: DraftPlan) {
  for (const line of plan.lines) if (isBundledAccessory(line)) line.laborHoursPerUnit = 0;
}

// Additional checks alongside checkDependencies and Engineering. No transcript
// excerpts, project identifiers, prices or automatic quantities in suggestions.
export function standardsGaps(plan: DraftPlan, transcript: string): EstimateGap[] {
  const gaps: EstimateGap[] = [];
  const gap = (key: string, question: string, critical = false, searches: string[] = []) =>
    gaps.push({ key: 'standards.' + key, question, searches, critical });
  const available = plan.lines.filter((l) => l.quantity > 0 && !optional.test(l.note));
  const selected = available.filter((l) => !retained.test(l.note?.trim()));
  const rows = (pattern: RegExp) => selected.filter((l) => matches(l, pattern));
  const has = (pattern: RegExp) => rows(pattern).length > 0;
  const clauses = transcript.replace(/’/g, "'").split(/[.!?;\n]+|\b(?:but|however)\b/i);
  const tentative = /\b(?:might|maybe|consider|possibly|could|later|instead of|if needed)\b/i;
  const denied = /\b(?:not|no|without|don't|won't|can't|cannot|doesn't|skip|omit|exclude)\b/i;
  const reuse = (part: RegExp) => {
    const last = clauses.findLast((s) => part.test(s) && !optional.test(s) && !tentative.test(s));
    return (
      !!last &&
      !denied.test(last) &&
      !/\b(?:replace|remove|discard)\b/i.test(last) &&
      /\b(?:already|existing|reuse|retain|keep|supplied|provided|included|by others)\b/i.test(last)
    );
  };
  const firm = (s: string) => !optional.test(s) && !tentative.test(s) && !denied.test(s);
  const confirmed = clauses.filter((s) => firm(s) && !/\b(?:existing|already|reuse|keep|supplied by)\b/i.test(s));
  // Later deferrals and exclusions cancel search hints, even when an earlier
  // clause asked for the part. The verification question can still stand.
  const requested = (pattern: RegExp) => {
    const last = clauses.findLast((s) => pattern.test(s));
    return !!last && confirmed.includes(last) && /\b(?:add|install|include|need|provide)\b/i.test(last);
  };

  const turrets = rows(/^UVC-G6-(?:Pro-)?Turret(?:-[WB])?$/i);
  const recorder =
    /\b(?:UNVR|NVR|network video recorder|dream machine (?:pro|se|special edition)|UDM-Pro|UDM-SE|cloud ?key plus|UCK-G2-PLUS)\b|\bcloud ?key\+/i;
  if (turrets.length) {
    const mounts = available.filter((l) =>
      matches(l, /^UACC-Camera-(?:C?JB|DM)(?:-[BW])?$|\bcamera (?:junction box|mount|bracket)\b/i),
    );
    const capacity = (l: DraftLine) => l.quantity * (matches(l, /^UACC-Camera-DM-W$/i) ? 2 : 1);
    const total = mounts.reduce((n, l) => n + capacity(l), 0);
    const compact = mounts.some(
      (m) =>
        matches(m, /^UACC-Camera-CJB\b/i) &&
        turrets.some((t) => matches(t, /^UVC-G6-Pro-Turret\b/i) && (!m.room || !t.room || m.room === t.room)),
    );
    const white = /(?:-W$|\bwhite\b)/i;
    const black = /(?:-B$|\bblack\b)/i;
    // An unspecified finish does not establish a conflict. Compare explicit
    // room assignments independently so a spare in another room cannot hide one.
    const shortage = (cameras: DraftLine[], hardware: DraftLine[]) =>
      count(cameras) > hardware.reduce((n, l) => n + capacity(l), 0) ||
      [white, black].some(
        (color, i) =>
          count(cameras.filter((l) => matches(l, color))) >
          hardware.filter((l) => !matches(l, i === 0 ? black : white)).reduce((n, l) => n + capacity(l), 0),
      );
    const room = (l: DraftLine) => l.room?.trim().toLowerCase();
    const rooms = new Set(turrets.map(room));
    const mismatch =
      shortage(turrets, mounts) ||
      (mounts.every((l) => room(l) && rooms.has(room(l))) &&
        [...rooms].some(
          (r) =>
            r &&
            shortage(
              turrets.filter((l) => room(l) === r),
              mounts.filter((l) => room(l) === r),
            ),
        ));
    const existing =
      reuse(/\b(?:camera mounts?|junction boxes|junction box|brackets?)\b/i) ||
      turrets.every((l) => /\b(?:existing|reuse|included|direct) mount/i.test(l.note));
    if (compact)
      gap(
        'mount',
        'Check G6 Pro Turret locations. A compact UACC-Camera-CJB cannot be assumed to fit. Verify the full-size box, finish and mounting surface.',
        true,
      );
    else if (!existing && mismatch)
      gap(
        'mount',
        'Verify mounting by location and finish for ' +
          count(turrets) +
          ' G6 turret positions against ' +
          total +
          ' listed mount positions. Check compatible existing hardware or direct mounting first.',
        true,
        requested(/\b(?:junction box(?:es)?|camera mounts?)\b/i) ? ['UACC-Camera-JB'] : [],
      );
    if (!available.some((l) => matches(l, recorder)) && !reuse(recorder))
      gap(
        'recording',
        'Identify the UniFi Protect recording host and verify camera capacity, retention and storage. Check for an existing recorder first.',
        true,
      );
  }
  if (
    rows(/^UNVR(?:-Pro|-G2|-Instant)?$/i).some(l => !includesStorage(l)) &&
    !available.some(separateDrive) &&
    !reuse(media) &&
    !reuse(/\b(?:drives?|storage)\b/i)
  )
    gap(
      'storage',
      'Confirm compatible recording media for the UNVR. Size for the requested retention and credit existing or bundled drives.',
      true,
      requested(media) ? ['surveillance hard drive'] : [],
    );

  if (has(/^AN-220-RT$/i) && has(/^OVRC-300-PRO$/i))
    gap('hub', 'Check the separate OvrC hub against remote management already available on the Araknis router.');
  if (
    has(/^S33$/i) &&
    clauses.some(
      (s) => firm(s) && /\b(?:fiber (?:service|internet|handoff|provider)|fios|optical network terminal)\b/i.test(s),
    )
  )
    gap('modem', 'Verify the S33 cable modem has a separate cable service on this fiber installation.');
  // Araknis rack and shelf corrections from the internal proposal review log.
  const araknis = selected.some(l => /^(?:AN-\d{3}-|Araknis\b)/i.test(l.sku) || /^Araknis\b/i.test(l.manufacturer));
  const panel = /\b(?:patch panels?|keystone(?:s| jacks?)?|patch (?:cords?|cables?))\b/i;
  if (araknis && selected.some(l => matches(l, panel)) && !requested(panel))
    gap('patch', 'Check whether this Araknis installation needs a patch field, jacks or patch cords. Confirm the termination method before including accessories.');
  if (selected.some(l => /\bpatch.*blank|blank.*patch/i.test(l.sku + ' ' + l.name)) &&
      !selected.some(l => matches(l, /\bkeystones?\b|\b(?:cat ?[56]a?|RJ45) (?:jacks?|couplers?)\b/i)) &&
      !reuse(/\b(?:jacks?|keystones?|couplers?)\b/i))
    gap('termination', 'The blank patch panel needs compatible inserts. Confirm the count and source or remove the panel from the design.', true);
  const generation = confirmed.filter((s) => /\b(?:need|require|want|install|use|include|upgrade to)\b/i.test(s));
  const wants7 = generation.some((s) => /\bwi[ -]?fi (?:7|seven)\b/i.test(s));
  const wants6 = generation.some((s) => /\bwi[ -]?fi (?:6|six)\b/i.test(s));
  const indoor6 = has(/^AN-(?:320|520|820)-AP-I$/i);
  const indoor7 = has(/^AN-530-AP-I$/i);
  if ((wants7 && !wants6 && indoor6 && !indoor7) || (wants6 && !wants7 && indoor7 && !indoor6))
    gap(
      'wifi',
      'Reconcile the requested Wi-Fi generation with the selected Araknis indoor access points before quoting.',
      true,
    );
  if (count(rows(/^AN-320-AP-I$/i)) > 1 && !confirmed.some((s) => /\b(?:AN-320-AP-I|320 series)\b/i.test(s)))
    gap(
      'coverage',
      'Check each AN-320 location as a separate small coverage gap. Confirm coverage and existing units before repeating this model.',
    );

  if (has(/^QC-PROA7PLUS-FA$/i) && has(/^(?:QC-)?PROWIFI$/i))
    gap('radio', 'Verify the separate Wi-Fi module serves another panel. The PROA7PLUS kit already includes Wi-Fi.');
  if (has(/^C4-CORE-LITE-TS-V-BL$/i) && has(/^C4-HALO-TS-BL$/i))
    gap(
      'remote',
      'Confirm a second control location for the separate Halo Touch. The CORE Lite Touch bundle includes one.',
    );
  const pairs = count(rows(/^OS(?:60|80)$/i));
  if (pairs > 1)
    gap(
      'pairs',
      'Check the outdoor speaker count and amplifier load. ' +
        pairs +
        ' OS60 or OS80 pairs represent ' +
        pairs * 2 +
        ' individual speakers.',
    );
  const packs = count(rows(/^SR-LACEBAR-H-OFF2$/i));
  if (packs > 1)
    gap(
      'packs',
      'Check the rack layout against ' +
        packs * 5 +
        ' individual lacing bars. SR-LACEBAR-H-OFF2 is priced in five-packs.',
    );
  return gaps;
}

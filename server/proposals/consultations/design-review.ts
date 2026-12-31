import { networkCoverage } from '@shared/network-coverage';
import { calculateNetwork, hardwareFor } from '@shared/network-planner';
import { sizeRetention, stream } from '@shared/network-retention';
import type { NetworkNode } from '@shared/network-types';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { connectNetwork, maxNodes } from '../../engineering/network-map';
import type { Catalog } from '../../origin/engine';
import { audioSpeaker } from './audio-matching';
import { sonosShelfReviews } from './design-capacity';
import type { EstimatePass } from './estimate-ai';
import { installationWork } from './estimate-labor';
import { retentionDays } from './room-evidence';
import { isBundledAccessory, separateDrive } from './standards-checks';

const bundles = [
  {
    kit: /^C4-CORE-LITE-TS-V-BL$/i,
    part: /^C4-HALO-TS-BL$/i,
    label: 'Halo Touch',
    manufacturer: /^Control4$/i,
    included:
      /\bCORE[ -]Lite(?: Touch)? (?:kit|bundle|package) (?:includes|comes with|with the included) (?:one |a |the )?(?:black )?Halo Touch(?: remote)?\b/i,
    mentions: /\b(?:halo|remotes?)\b/i,
  },
  {
    kit: /^QC-PROA7PLUS-FA$/i,
    part: /^(?:QC-)?PROWIFI$/i,
    label: 'ProSeries Wi-Fi module',
    manufacturer: /^Resideo$/i,
    included:
      /\bPROA7[ -]?Plus(?: (?:kit|panel|package))? (?:includes|comes with|with) (?:built[ -]in |integrated |the included )?Wi[ -]?Fi\b/i,
    mentions: /\b(?:proa7|prowifi|wi[ -]?fi module|panel)\b/i,
  },
];
const ambiguous =
  /\b(?:extra|spare|additional|another|second|other|previous|alternative|example|instead|except|two|both|multiple|separate|more|change|replace|replacement|skip|cancel|decline|optional|future|existing|if|might|maybe|not|don['’]t|never|no|without|unless|or|also)\b|[?]|\b[2-9]\d*\b/i;

// compileDesign can include the standard branded blank from the rack
// citation even while withholding the enclosure. Only undo that default
// when the enclosure was held and nothing else establishes a rack.
function holdUnmatchedPanel(draft: EstimatePass, transcript: string) {
  const { plan } = draft;
  if (!plan.openQuestions.includes('Design review · Verify rack count and enclosure type against equipment space.'))
    return false;
  const blanks = plan.lines.filter((l) => /^RP1U-BLANK-CE$/i.test(l.sku));
  const [part] = blanks;
  if (
    blanks.length !== 1 ||
    !/^D[1-9]\d*$/.test(part.key) ||
    part.system !== 'Rack' ||
    part.quantity !== 1 ||
    part.note ||
    part.clientSupplied ||
    !part.productId ||
    !(part.priceCents > 0) ||
    plan.wiredEquipment?.some((w) => w.lineKey === part.key)
  )
    return false;
  const proof = draft.evidence.filter((e) => e.lineKey === part.key);
  if (
    proof.length !== 1 ||
    !/\bracks?\b/i.test(proof[0].quote) ||
    !transcript.replace(/\s+/g, ' ').includes(proof[0].quote.replace(/\s+/g, ' '))
  )
    return false;
  if (
    plan.lines.some(
      (l) =>
        l !== part &&
        (l.key === part.key ||
          l.system === 'Rack' ||
          /^(?:0E-WMR|SR-WM|SR-FS)|\b(?:rack\w*|enclosures?|cabinets?)\b/i.test(
            [l.sku, l.model, l.name, l.category].join(' '),
          )),
    )
  )
    return false;
  const requested =
    /\b(?:RP1U|(?:rack|our|custom|branded|blank|logo|pro[ -]?tech|filler|spacer|1\s*u|one u)[ -]+(?:rack[ -]+)?(?:panels?|blanks?|plates?|covers?)|rack[ -]+fillers?|logo)\b/i;
  const retained =
    /\b(?:already|existing|re[ -]?use|keep|retai\w*|current|supplied|provided|own|supplying|providing)\b[^.!?]{0,42}\bracks?\b|\b(?:have|has|got|my|our|your|their) (?:an? |the |our |my |your |their )?(?:(?:\d+\s*u|wall|floor|mounted|equipment|av|a v|server) ){0,4}racks?\b|\bracks?\b[^.,!?]{0,38}\b(?:stays?|staying|already|existing|retained|reused|provided|supplied|by others|on site|in place|we have|you have|we own|you own)\b/i;
  if (
    [
      transcript,
      proof[0].quote,
      ...plan.openQuestions,
      ...plan.assumptions,
      ...draft.searches,
      ...(plan.pendingProducts ?? []).flatMap((p) => [p.sku ?? '', p.name, p.query]),
      ...(draft.options ?? []),
    ].some((text) => requested.test(text) || retained.test(text))
  )
    return false;
  plan.lines = plan.lines.filter((l) => l !== part);
  draft.evidence = draft.evidence.filter((e) => e.lineKey !== part.key);
  return true;
}

// A bundle credit requires positive evidence inside the selected kit.
export function creditIncludedParts(draft: EstimatePass, transcript: string) {
  const corrections: string[] = [];
  const { plan } = draft;
  if (holdUnmatchedPanel(draft, transcript))
    corrections.push('Held the automatic ProTech blank panel until a matching rack is confirmed.');
  if (plan.pendingProducts?.length || draft.searches.length) return corrections;
  for (const bundle of bundles) {
    const kits = plan.lines.filter((l) => bundle.kit.test(l.sku));
    const parts = plan.lines.filter((l) => bundle.part.test(l.sku));
    if (kits.length !== 1 || parts.length !== 1) continue;
    const [kit] = kits,
      [part] = parts;
    if (
      !part.room.trim() ||
      part.room !== kit.room ||
      !part.key ||
      !kit.key ||
      part.key === kit.key ||
      [kit, part].some(
        (l) =>
          l.quantity !== 1 ||
          l.note ||
          l.clientSupplied ||
          !l.productId ||
          !(l.priceCents > 0) ||
          !bundle.manufacturer.test(l.manufacturer.trim()),
      ) ||
      plan.wiredEquipment?.some((w) => w.lineKey === part.key)
    )
      continue;
    const quote = draft.evidence.find((e) => e.lineKey === kit.key)?.quote;
    if (
      !quote ||
      !bundle.included.test(quote) ||
      !transcript.split(/\r?\n|(?<=[.!?])\s+/).some(
        (s) =>
          s
            .trim()
            .replace(/^\[[\d:.]+\]\s*/, '')
            .replace(/^Speaker\s*\d+\s*:\s*/i, '') === quote,
      ) ||
      draft.evidence.find((e) => e.lineKey === part.key)?.quote !== quote ||
      ambiguous.test(quote) ||
      /\b(?:demo|example|typical|generally|usually|last (?:house|job)|could|would|ignore|might)\b/i.test(quote)
    )
      continue;
    const other = transcript.replace(quote, '');
    // A separate request, even one without a model number, takes precedence.
    if (
      bundle.mentions.test(other) ||
      /\b(?:another|extra|spare|additional|second|separate|each|two of|change that|one .{0,42}and one)\b/i.test(
        other,
      ) ||
      [plan.title, plan.summary, plan.scope, ...plan.assumptions, ...plan.openQuestions, ...(draft.options ?? [])].some(
        (t) => bundle.mentions.test(t) && ambiguous.test(t),
      )
    )
      continue;
    plan.lines = plan.lines.filter((l) => l !== part);
    draft.evidence = draft.evidence.filter((e) => e.lineKey !== part.key);
    corrections.push('Removed one duplicate ' + bundle.label + ' charge. The selected kit includes it.');
  }
  return corrections;
}

const qty = (lines: DraftLine[]) => lines.reduce((n, l) => n + l.quantity, 0);
const reusedPower =
  /\b(?:existing|reuse|keep|provided|already|supplied)\b.{0,44}\b(?:switch(?:es)?|injectors?|power suppl\w*|gateway|poe ports?)\b|\b(?:switch(?:es)?|injectors?)\b.{0,38}\b(?:stays?|staying|by others|already|reused|provided|supplied)\b/i;

// With several AC sources, only flag shortages that no port assignment
// could fix. Allow every physical port, even those needed for uplinks. Do
// not claim a passing topology or invent where each cable terminates.
function pooledPower(nodes: NetworkNode[]) {
  const models = nodes.map((n) => hardwareFor(n.sku)!);
  const sources = models.filter((m) => m.ports);
  const ports = sources.flatMap((m) => m.ports ?? []);
  const loads = models.filter((m) => !m.ports && m.feed?.startsWith('PoE'));
  const budget = sources.reduce((n, m) => n + (m.budgets?.AC ?? 0), 0);
  const draw = loads.reduce((n, m) => n + Math.round(100 * (m.watts ?? 0)), 0) / 100;
  if (draw > budget)
    return 'Check network power. Known endpoints need ' + draw + ' W across ' + budget + ' W of listed PoE capacity.';
  for (const tier of ['PoE+++', 'PoE++', 'PoE+', 'PoE']) {
    const demand = loads.filter((l) => l.feed?.startsWith(tier)).length;
    const supply = ports.filter((p) => p.poe.startsWith(tier)).length;
    if (demand > supply)
      return (
        'Check network power. The listed devices need ' +
        demand +
        ' ports rated ' +
        tier +
        ' or higher. The listed network provides ' +
        supply +
        '.'
      );
  }
}

// A second sizing pass sees the final catalog models after any corrections.
// Do not assume an inter-switch layout or connect everything to one switch
// when a powered gateway or separate power supply could split the load.
function networkIssue(lines: DraftLine[], transcript: string) {
  const nodes: NetworkNode[] = [];
  for (const line of lines) {
    const profile = networkCoverage(line);
    if (!profile) continue;
    if (nodes.length + line.quantity > maxNodes)
      return 'Split the network into installation areas before checking power and ports.';
    const hw = hardwareFor(profile.sku);
    if (!hw || hw.kind === 'injector' || hw.kind === 'adapter' || hw.sku === 'UNVR-Instant') return;
    for (let i = 0; i < line.quantity; i++) nodes.push({ id: String(nodes.length), sku: hw.sku });
  }
  const controllers = nodes.filter((n) => hardwareFor(n.sku)?.ports);
  const feeds = controllers.filter((n) => hardwareFor(n.sku)?.kind === 'switch');
  const gateways = controllers.filter((n) => hardwareFor(n.sku)?.kind === 'gateway');
  if (
    !controllers.length ||
    controllers.length === nodes.length ||
    controllers.some((n) => hardwareFor(n.sku)?.feed !== 'AC') ||
    reusedPower.test(transcript) ||
    /\b(?:injectors?|SFP|fiber uplink|PoE adapter)\b/i.test(transcript)
  )
    return;
  if (
    feeds.length > 1 ||
    gateways.length > 1 ||
    (gateways.length && feeds.length && hardwareFor(gateways[0].sku)?.budgets?.AC)
  )
    return pooledPower(nodes);
  const root = feeds[0] ?? gateways[0];
  const result = calculateNetwork(connectNetwork(nodes));
  const sw = result.switches.find((s) => s.id === root.id);
  if (!sw) return;
  const powerIssue = result.issues.find((i) => i.code === 'port-power');
  const findings: string[] = [];
  if (powerIssue) {
    const endpoint = nodes.find((n) => n.id === powerIssue.node);
    const power = endpoint && hardwareFor(endpoint.sku)?.feed;
    findings.push(
      endpoint && power ? 'too few compatible ' + power + ' ports for ' + endpoint.sku : 'insufficient powered ports',
    );
  }
  if (sw.watts != null && sw.watts > sw.budget) findings.push(sw.watts + ' W for a ' + sw.budget + ' W PoE budget');
  else if (sw.watts != null && sw.reserved > sw.budget)
    findings.push(sw.reserved + ' W with reserve for a ' + sw.budget + ' W PoE budget');
  // An AC gateway can take overflow LAN devices. Keep the check focused
  // on proven shortages rather than the planner's provisional assignments.
  const spareLan =
    feeds.length && gateways.length
      ? Math.max(0, (hardwareFor(gateways[0].sku)?.ports?.filter((p) => p.media === 'copper').length ?? 0) - 1)
      : 0;
  const used = nodes.length - controllers.length + Number(feeds.length > 0);
  if (used - spareLan > sw.limit) findings.push(used + ' connections for ' + (sw.limit + spareLan) + ' planned ports');
  if (findings.length)
    return (
      'Check ' +
      root.sku +
      ' before approval. The proposed network needs a different port or power plan (' +
      findings.join(', ') +
      ').'
    );
}

function storageIssue(lines: DraftLine[], transcript: string) {
  const hosts = lines.filter((l) => /^UNVR\b/i.test(l.sku));
  if (qty(hosts) !== 1 || !/^UNVR$/i.test(hosts[0].sku)) return;
  const drives = lines.filter(separateDrive);
  if (
    qty(drives) !== 1 ||
    /\b(?:raid|mirroring|redundan\w*|existing drives?|reuse (?:the )?drives?)\b/i.test(transcript)
  )
    return;
  const size = /^(?:UACC-HDD-E-)?(\d+)TB(?: WD Purple Pro Surveillance Internal Hard Drive HDD)?$/i.exec(drives[0].sku);
  if (!size) return;
  const cameras = lines.flatMap((l) => {
    const sku = (networkCoverage(l)?.sku ?? l.sku).toUpperCase();
    return stream(sku) ? [{ sku, quantity: l.quantity }] : [];
  });
  if (!cameras.length) return;
  const phrases = transcript
    .split(/[.!;\n]|(?<=\?)\s+/)
    .filter(
      (s) =>
        /\b(?:record\w*|retention|footage|motion|video|cameras?)\b/i.test(s) &&
        !/\?|\b(?:if|could|maybe|not|no|instead|without|old|previous|existing|skip|don['’]t|optional)\b/i.test(s),
    );
  const days = retentionDays(phrases);
  const continuous = phrases.some((s) => /\b(?:continuous(?:ly)?|24\s*\/\s*7|around the clock)\b/i.test(s));
  const sized = sizeRetention(cameras, drives, { days, motionPercent: continuous ? 100 : 25 });
  if (sized.issue?.startsWith('Size recorder capacity')) return sized.issue;
  if (sized.requiredTB && sized.requiredTB > Number(size[1]))
    return (
      'Check recorder capacity. One ' +
      size[1] +
      ' TB drive is below the ' +
      sized.requiredTB +
      ' TB estimate for ' +
      days +
      ' days of ' +
      (continuous ? 'continuous' : 'motion') +
      ' recording.'
    );
}

// Only an explicit independent stereo-zone count establishes a channel
// minimum. Speaker quantities alone say nothing about parallel or mono loads.
function channelIssue(lines: DraftLine[], transcript: string, amps: Catalog['amps']) {
  const commitments = [
    ...transcript.matchAll(
      /\b(\d{1,2}|two|three|four|five|six|seven|eight) (?:independent|separate) stereo zones?\b/gi,
    ),
  ];
  if (
    commitments.length !== 1 ||
    transcript
      .split(/[.!;\n]+/)
      .some(
        (s) => s.includes(commitments[0][0]) && (/\?/.test(s) || ambiguous.test(s.replace(commitments[0][0], ''))),
      ) ||
    /\b(?:existing|reuse|keep|supplied|provided|future|optional|maybe|no|not|without|change|instead|mono|70[ -]?v|100[ -]?v)\b.{0,50}\b(?:zones?|amps?|amplifiers?|audio|speakers?)\b/i.test(
      transcript,
    )
  )
    return;
  const count = commitments[0][1].toLowerCase();
  const zones =
    Number(count) || ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].indexOf(count);
  if (
    zones < 2 ||
    new Set(
      lines
        .filter(audioSpeaker)
        .map((l) => l.room.trim().toLowerCase())
        .filter(Boolean),
    ).size < zones
  )
    return;
  const equipment = lines.filter(
    (l) => /\b(?:amplifiers?|amps?|receivers?|avr)\b/i.test(l.name) || /^PROA\d+\./i.test(l.sku),
  );
  if (!equipment.length) return;
  let channels = 0;
  for (const line of equipment) {
    const models = amps.filter((a) =>
      [line.sku, line.model].some((s) => s.trim().toUpperCase() === a.name.toUpperCase()),
    );
    if (models.length !== 1 || !models[0].lowZChannels) return;
    channels += models[0].lowZChannels * line.quantity;
  }
  if (channels < zones * 2)
    return (
      'Check amplification. ' +
      zones +
      ' independent stereo zones require at least ' +
      zones * 2 +
      ' channels. The listed amplifiers provide ' +
      channels +
      ' low-impedance channels.'
    );
}

// An option is free text, not an assignment of individual devices to a
// package. Call out competing instructions without guessing which shared
// cable, gateway, drive, taxes or labor to remove from the total.
function separatePackages(lines: DraftLine[], options: readonly string[]) {
  const products = lines.filter(l => !l.clientSupplied && l.priceCents > 0 && l.quantity > 0);
  // A package can be partially priced even when its hub, recorder or
  // controller is missing. Check system membership independently of the SKU.
  const camera = products.some(l => /^(?:surveillance|video entry|cameras?)$/i.test(l.system.trim()) ||
    !!stream((networkCoverage(l)?.sku ?? l.sku).toUpperCase()));
  const alarm = products.some(l => /^(?:alarm|intrusion)$/i.test(l.system.trim()) ||
    /^(?:QC-)?PROA7(?:PLUS)?(?:-|$)/i.test(l.sku));
  if (!products.length) return;
  const system = (s: string) => s.toLowerCase().trim().replace(/[- ]+/g, ' ');
  const installed = new Set(products.map(p => system(p.system)).filter(name =>
    name.length >= 3 && !/^(?:general|other|equipment|hardware|materials|supplies|miscellaneous)$/.test(name)));
  let video = false, intrusion = false, overlap = false;
  for (const option of options) {
    const text = option.trim().split(/[.!?;\n]/, 1)[0].toLowerCase();
    if (/\b(?:no|not|never|don't|don’t|instead of|additional|extra|existing|only the|upgrade to)\b/.test(text)) continue;
    if (/\b(?:monitoring|plans?|subscription|maintenance|support|service|training)\b/.test(text.split(':', 1)[0])) continue;
    if (!/\b(?:equipment|hardware|systems?|packages?|bundles?)\b/.test(text)) continue;
    const split = /^(?:a )?separate\b/.test(text) ||
      /\b(?:separately|independently) (?:selectable|priced|quoted|optional)\b/.test(text) ||
      /^(?:present|price|quote|offer|show|list|provide)\b.{0,150}\b(?:separately|as a separate (?:option|decision|proposal|quote|package))\b/.test(text);
    if (!split) continue;
    // An optional alternative to a base system is not an option on the base
    // itself. Limit the subject to the part before the comparison.
    const subject = text.split(/\b(?:from|alongside|in addition to|on top of|outside of)\b/, 1)[0];
    // Match a complete named system. A room-specific add-on, a different
    // system named after "from", and a device upgrade do not name the base.
    const phrase = subject.trim()
      .replace(/^(?:present|price|quote|offer|show|list|provide) /, '')
      .replace(/^(?:an? |the )?(?:separate |complete |entire )?/, '');
    const named = phrase.replace(/ (?:equipment|hardware|systems?|packages?|bundles?)(?: (?:is |are )?(?:separately|independently)(?: (?:selectable|priced|quoted|optional))?)?$/, '');
    if (named !== phrase && installed.has(system(named))) overlap = true;
    if (camera && /\b(?:cameras?|surveillance|video (?:entry|doorbells?))\b/.test(subject)) video = true;
    if (alarm && /\b(?:alarm|intrusion|proa7\w*|proseries)\b/.test(subject)) intrusion = true;
  }
  const bundle = video && intrusion ? 'Camera and alarm packages' : video ? 'Camera package' : intrusion ? 'Alarm package' : overlap ? 'Equipment package' : '';
  if (bundle) return bundle + ' listed separately, but the base price includes related hardware. Confirm what belongs in the base and separate any optional hardware and labor.';
}

export function checkFinalDesign(plan: DraftPlan, transcript: string, amps: Catalog['amps'], corrections: string[], options: readonly string[] = []) {
  const lines = installationWork(plan, transcript).lines.filter(
    (l) =>
      Number.isSafeInteger(l.quantity) &&
      l.quantity > 0 &&
      !/\b(?:optional|alternative|deferred|excluded|spare|uninstalled)\b/i.test(l.note),
  );
  const gaps: { key: string; question: string; critical: boolean; searches: string[] }[] = [];
  const add = (kind: string, question?: string) => {
    if (question) gaps.push({ key: 'design.' + kind, question, critical: true, searches: [] });
  };
  add('options', separatePackages(plan.lines, options));
  add('network', networkIssue(lines, transcript));
  add('storage', storageIssue(lines, transcript));
  add('channels', channelIssue(lines, transcript, amps));
  // Review the final installed lines after sourcing and price corrections.
  // A support suggestion must never trigger a paid lookup or add a sale.
  for (const question of sonosShelfReviews(lines))
    gaps.push({ key: 'design.sonos-amp', question, critical: false, searches: [] });
  if (
    lines.length &&
    lines.every(isBundledAccessory) &&
    !plan.labor.some((t) => t.hours > 0) &&
    !lines.some((l) => l.laborHoursPerUnit > 0) &&
    transcript
      .split(/[.!;\n]/)
      .some(
        (s) =>
          /\b(?:install|fit|mount|replace|swap)\b.{0,40}\b(?:junction box(?:es)?|hard drives?|HDDs?)\b/i.test(s) &&
          !/\?|\b(?:if|might|maybe|no|not|don['’]t|optional|by others|without|skip|owner|customer)\b/i.test(s),
      )
  )
    add(
      'accessories',
      'Confirm standalone installation time. No camera or recorder installation covers the listed accessories.',
    );
  return {
    checkedLines: lines.length,
    corrections: [...new Set(corrections)],
    findings: gaps.map((g) => g.question),
    gaps,
  };
}

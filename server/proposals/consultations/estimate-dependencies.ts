import type { DraftPlan } from '@shared/schema/consultations';

type Gap = { key: string; question: string; searches: string[]; critical: boolean };
const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const digits = units.slice(1, 10).join('|');
const words = new RegExp(
  `\\b(?:(${digits}) hundred (?:and )?)?(?:(${tens.join('|')})(?: (${digits}))?|(${units.slice(1).join('|')}))\\b`,
  'g',
);
function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[-–‐‑/]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(words, (_, h, t, u, n) =>
      String(
        (h ? 100 * units.indexOf(h) : 0) +
          (n ? units.indexOf(n) : 10 * (tens.indexOf(t) + 2) + (u ? units.indexOf(u) : 0)),
      ),
    );
}

const excluded =
  /\b(?:no|not|never|don't|won't|doesn't|without|skip|exclude|omit|defer|later|maybe|possibly|eventually|optional|option|alternative|separately|future|phase (?:2|two)|if we|in the future|already|existing|reuse|reusing|keep|prewired|pre wired|included|built in|comes with|(?:owner|customer|client|homeowner) (?:supplied|provided|provides|supplying|will (?:provide|supply|buy)))\b/;
const explicit = /\b(?:new|replace|add|buy|install|need|order|include|supply|provide|put in|going to do)\b/;
const router = /\b(?:routers?|network gateway|cloud gateway|dream machine)\b/;
const networkSwitch = /\b(?:poe\+?|network|ethernet|managed|port|gigabit) (?:poe\+? )?switch(?:es)?\b/;
const wire = /\b(?:cat ?[56]a?|ethernet|network cable|data cable|data wiring)\b/;
const cellular = /\b(?:cellular|lte|4g|5g|cell communicator)\b/;
const contacts =
  /\b(?:(?:window|door)(?: (?:and )?window)?(?: wireless)?(?: contact)?(?: sensor| contact)s?|contact sensors?|door windows?)\b/;
const keypad =
  /\b(?:(?:secondary|additional|second|wireless|remote|touch|bedroom) (?:control )?(?:touchscreen|keypad|panel)|keypads?|touchscreens?|panel (?:in|for) (?:the )?(?:master|primary|bedroom))\b/;
const amp = /\b(?:amplifiers?|amps?|avr|receiver)\b/;

// Missing functions are prompts for review, not purchase authorizations.
// Queries use product words and dimensions only. Never return raw speech.
export function checkDependencies(plan: DraftPlan, transcript: string): Gap[] {
  const gaps: Gap[] = [];
  const parts = plan.lines
    .filter((l) => l.quantity > 0)
    .map((l) => ({
      label: normalize([l.name, l.model, l.sku, l.manufacturer].join(' ')),
      qty: l.quantity,
    }));
  const count = (pattern: RegExp, except?: RegExp) =>
    parts.reduce((n, p) => (pattern.test(p.label) && !except?.test(p.label) ? n + p.qty : n), 0);
  const has = (pattern: RegExp, except?: RegExp) => count(pattern, except) > 0;
  const clauses = transcript
    .split(
      /[.?!;\n]+|\b(?:but|instead|however|then)\b|(?:,| and )\s*(?=(?:add|install|provide|supply|we|no|new|keep|reuse|existing)\b)/i,
    )
    .map(normalize);
  // Retain explicit exclusions through generic references. A later
  // explicit change of plan can supersede an earlier exclusion.
  const intent = (pattern: RegExp) => {
    let state = 0;
    for (const clause of clauses) {
      if (!pattern.test(clause)) continue;
      if (excluded.test(clause) && !/\breplace (?:the |our |their )?existing\b/.test(clause)) state = -1;
      else if (state === 0 || explicit.test(clause)) state = 1;
    }
    return state;
  };
  const spoken = clauses.filter((c) => !excluded.test(c)).join(' . ');
  const last = (pattern: RegExp) => [...spoken.matchAll(pattern)].at(-1)?.[1];
  const gap = (key: string, question: string, searches: string[], critical = true) =>
    gaps.push({ key, question, searches: [...new Set(searches.map((s) => s.trim().replace(/ +/g, ' ')))], critical });

  const aps = count(/\b(?:access points?|wap|wifi ap|wi fi ap)\b/, /\b(?:bracket|mounting kit|cover|injector)\b/);
  const cameras = count(
    /\b(?:ip|poe|security|surveillance|dome|bullet|turret) cameras?\b/,
    /\b(?:bracket|junction box|wireless|battery)\b/,
  );
  const endpoints = aps + cameras;
  const network = endpoints || has(networkSwitch) || has(router);
  const maker =
    has(/\baraknis\b/) || /\baraknis\b/.test(spoken) ? 'Araknis' : has(/\b(?:ubiquiti|unifi)\b/) ? 'UniFi' : '';
  const series = last(/\b(?:araknis|ara[chkn]+(?:is|os)|series) (\d{3})\b/g) || '';
  const ports = last(/\b(\d{1,2}) ports?\b/g);
  const suppliedSwitch = intent(networkSwitch) < 0 || intent(/\bswitch(?:es)?\b/) < 0;
  const switches = parts.filter((p) => networkSwitch.test(p.label) || /\bswitch(?:es)?\b.*\bpoe\b/.test(p.label));
  const switchPresent = switches.length > 0;
  const injectors = count(/\b(?:poe|power) injectors?\b/);
  const powered = has(/\bpoe\b.*\b(?:gateway|router|dream machine)\b|\b(?:gateway|router|dream machine)\b.*\bpoe\b/);
  if (network && !has(router) && intent(router) >= 0 && (aps >= 2 || intent(router) > 0))
    gap('network.router', 'Identify the router or confirm an existing gateway covers this network.', [
      `${maker} ${series} router`,
      `${maker} gateway`,
      'router',
    ]);
  if (
    network &&
    !suppliedSwitch &&
    !switchPresent &&
    (intent(networkSwitch) > 0 || (endpoints > injectors && !powered))
  )
    gap(
      'network.switch',
      `Confirm switching, uplinks and power for ${endpoints} potential wired endpoints. Check ports and PoE budget.`,
      [`${maker} ${series} ${ports ? ports + ' port' : ''} PoE switch`, `${maker} PoE switch`, 'PoE switch'],
    );
  if (
    endpoints &&
    !suppliedSwitch &&
    switchPresent &&
    !has(/\bpoe\b.*\bswitch\b|\bswitch\b.*\bpoe\b/) &&
    !powered &&
    injectors < endpoints
  )
    gap(
      'network.power',
      'Verify how each wired device receives power before adding injectors or replacing the switch.',
      ['PoE injector', 'PoE switch'],
    );
  // A port count is an upper bound only. Avoid assuming an uplink or PoE
  // budget, and don't add a second switch automatically for an undersized one.
  const capacities = switches.map(({ label, qty }) => Number(label.match(/\b(\d{1,3}) ?ports?\b/)?.[1]) * qty);
  if (
    switchPresent &&
    !suppliedSwitch &&
    !powered &&
    capacities.every((n) => n > 0) &&
    capacities.reduce((a, b) => a + b, 0) < endpoints
  )
    gap(
      'network.capacity',
      `Check switch capacity against ${endpoints} potential endpoints, uplinks and spare ports. Review the selected model.`,
      [],
    );
  if (
    endpoints &&
    !has(wire, /\b(?:keystone|jack|patch|connector|adapter|coupler|tester|plug)\b/) &&
    intent(wire) >= 0 &&
    intent(/\b(?:pre ?wir\w*|cabl\w*|wir(?:ing|es?)|drops?|runs?)\b/) > 0
  )
    gap('network.cabling', 'Confirm cable runs and terminations for the network endpoints.', [
      'Cat 6 cable',
      'Cat6 bulk cable',
      'Cat 6 keystone',
    ]);

  const rackUnit = last(/\b(\d{1,2}) ?u\b/g);
  const rackPresent = has(
    /\b(?:racks?|enclosure|cabinet)\b/,
    /\b(?:shelf|panel|kit|screws?|bar|strip|tray|ears?|rails?|pdu|patch|bracket|power|surge|switch|amplifier|receiver|adapter)\b/,
  );
  const rackNeeded = intent(/\bracks?\b/) > 0 && (network || !!rackUnit || /\bequipment rack\b/.test(spoken));
  if (!rackPresent && rackNeeded)
    gap('rack.enclosure', 'Confirm the equipment rack, usable depth, mounting style and expansion space.', [
      `${rackUnit ? rackUnit + 'U ' : ''}${/\b(?:rolling|casters|floor rack)\b/.test(spoken) ? 'floor ' : ''}rack`,
      'equipment rack',
    ]);
  if (rackPresent || rackNeeded) {
    const power = /\b(?:power (?:strip|distribution|management)|surge protector|pdu|watt ?box|ups)\b/;
    if (!has(power) && intent(power) >= 0)
      gap(
        'rack.power',
        'Confirm power distribution and outlet count for the installed rack.',
        ['rack power distribution', 'surge protector'],
        false,
      );
    const vent = /\b(?:blank|vent(?:ed)?|filler) (?:rack )?panels?\b/;
    if (intent(vent) > 0 && !has(vent, /\bpatch\b/))
      gap(
        'rack.vent',
        'Check unused rack units and any included panels before sizing fillers.',
        ['vented panel', 'blank rack panel'],
        false,
      );
    const management = /\b(?:cable management|cable bars?|lacing|lace bars?)\b/;
    if (endpoints >= 2 && !has(management) && intent(management) >= 0)
      gap(
        'rack.management',
        'Check cable support and bundled accessories before adding rack hardware.',
        ['cable bars', 'rack cable management'],
        false,
      );
  }

  const proSeries = has(/\b(?:pro ?series|pro ?a7\w*|pro ?six\w*)\b/) || /\b(?:pro ?series|pro ?a7)\b/.test(spoken);
  const panel = /\b(?:(?:alarm|security|intrusion) (?:control )?panel|pro ?a7\w*)\b/;
  const security = has(panel) || has(/\bglass ?break\b/) || (proSeries && has(contacts));
  if (security && intent(/\b(?:alarm system|security system)\b/) >= 0) {
    const brand = proSeries ? 'ProSeries' : has(/\bhoneywell\b/) ? 'Honeywell' : '';
    if (!has(panel, /\b(?:mounting|stand|adapter)\b/) && intent(panel) >= 0)
      gap('security.panel', 'Confirm a compatible alarm controller for the proposed sensors.', [
        `${brand} alarm panel`,
        'alarm panel',
      ]);
    if ((brand || intent(cellular) > 0) && !has(cellular) && intent(cellular) >= 0 && intent(/\bmonitoring\b/) >= 0)
      gap('security.cellular', 'Check the alarm communicator, bundled radios and carrier coverage.', [
        `${brand} LTE module`,
        'cellular communicator',
      ]);
    if (
      proSeries &&
      !has(/\bpro ?a7 ?plus\b|\bpro ?wifi\b|\bwi ?fi (?:card|module)\b/) &&
      intent(/\bwi ?fi (?:card|module)\b/) >= 0 &&
      (intent(keypad) > 0 || has(keypad) || /\bwi ?fi (?:card|module)\b/.test(spoken))
    )
      gap('security.wifi', 'Check the panel radio required by the remote keypad and whether it is built in.', [
        'ProSeries Wi Fi module',
        'ProWifi',
      ]);
    if (!has(keypad, panel) && intent(keypad) > 0)
      gap('security.keypad', 'Confirm the requested additional control location, compatibility and power.', [
        `${brand} wireless panel`,
        `${brand} keypad`,
        'touchscreen',
      ]);
    const requested = Number(last(/\b(\d{1,2}) (?:wireless )?(?:door|window|contact)\b/g) || 0);
    const supplied = count(contacts);
    if (intent(contacts) > 0 && (!supplied || supplied < requested))
      gap(
        'security.contacts',
        `Check door and window coverage against the requested openings. ${supplied} contact units listed.`,
        [`${brand} contact sensor`, 'door contact', 'window sensor'],
      );
    if (
      intent(/\bglass ?break\b/) > 0 &&
      count(/\bglass ?break\b/) < Number(last(/\b(\d{1,2}) (?:wireless )?glass ?break\b/g) || 1)
    )
      gap('security.glass', 'Confirm the requested glass-break coverage.', [`${brand} glass break`, 'glassbreak']);
  }

  const passive = has(
    /\b(?:passive|ceiling|architectural|in wall|outdoor) (?:loud)?speakers?\b/,
    /\b(?:powered|wireless|active|bluetooth|bracket|grille)\b/,
  );
  if (passive && !has(amp) && intent(amp) >= 0 && intent(/\b(?:speakers?|audio)\b/) >= 0)
    gap('audio.amplification', 'Confirm the amplifier or receiver, channel count and connected speaker load.', [
      'audio amplifier',
      'AV receiver',
    ]);
  if (passive && !has(/\bspeaker (?:wire|cable)\b/) && intent(/\b(?:speaker (?:wire|cable)|pre ?wir\w*)\b/) > 0)
    gap('audio.cable', 'Confirm speaker cable paths, gauge and length.', ['speaker wire'], false);
  const displayMount =
    /\b(?:wall mount(?:ing|ed)?|tv mount|display mount|mount (?:the |a )?(?:tv|display|television))\b/;
  if (
    has(/\b(?:tv|television|oled|qled|lcd display)\b/, /\b(?:mount|bracket|cable|adapter|stand|remote|apple tv)\b/) &&
    !has(/\b(?:mount|wall bracket)\b/, /\b(?:speaker|camera|soundbar|projector)\b/) &&
    intent(displayMount) > 0
  )
    gap('video.mount', 'Confirm mount pattern, weight and wall construction for the display.', [
      'TV wall mount',
      'display mount',
    ]);
  // Check whole systems even when the first pass selected no parent device.
  // A quantity shortfall is a review item, never permission to buy the difference.
  const systems: [string, RegExp, RegExp, string][] = [
    [
      'access points',
      /\b(?:wireless |wi ?fi )?(?:access points?|waps?|aps?)\b/,
      /\b(?:access points?|waps?|aps?)\b/,
      'wireless access point',
    ],
    ['cameras', /\b(?:ip |security |poe )?cameras?\b/, /\bcameras?\b/, 'security camera'],
    ['speakers', /\b(?:ceiling |in wall |outdoor )?speakers?\b/, /\b(?:loud)?speakers?\b/, 'speaker'],
    ['displays', /\b(?:tvs?|televisions?|displays?)\b/, /\b(?:tv|television|oled|qled|lcd display)\b/, 'television'],
    ['alarm system', /\b(?:alarm|security|intrusion) (?:system|panel)\b/, panel, 'security panel'],
    ['door locks', /\b(?:smart |door |smart door )locks?\b/, /\b(?:lock|deadbolt)s?\b/, 'smart lock'],
    ['touchscreens', /\btouch ?screens?\b/, /\btouch ?screens?\b/, 'touchscreen'],
  ];
  const accessory =
    /\b(?:mounts?|mounting|brackets?|stands?|covers?|cables?|wires?|pre ?wir\w*|boxes|injectors?|adapters?|grilles?|apple tv|drops?|runs?)\b/;
  for (const [name, phrase, product, search] of systems) {
    let requested = 0;
    for (const clause of clauses) {
      const match = phrase.exec(clause);
      if (!match) continue;
      if (excluded.test(clause) && !/\breplace (?:the |our |their )?existing\b/.test(clause)) {
        requested = 0;
        continue;
      }
      if (
        accessory.test(clause) ||
        !explicit.test(clause) ||
        /\b(?:could|consider|might|may|supplied by|by others)\b/.test(clause)
      )
        continue;
      const before = clause.slice(0, match.index);
      const qty = /\b(\d{1,2}) (?:new |wired |outdoor |indoor |in )*$/.exec(before);
      requested = qty ? Number(qty[1]) : 1;
    }
    const listed = count(product, accessory);
    if (requested > listed)
      gap(
        'scope.' + name,
        'Check requested ' +
          name +
          '. The consultation indicates ' +
          requested +
          ' or more and the estimate lists ' +
          listed +
          '. Verify units and package sizes.',
        listed ? [] : [search],
      );
  }
  return gaps;
}

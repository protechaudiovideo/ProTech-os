import { networkHandoff } from './prewire-handoff';
import { recordedProof } from './prewire-schedule';
import { hardwareFor } from '@shared/network-hardware';
import { sql } from 'drizzle-orm';
import type { EstimateReport } from '@shared/estimating';
import type { Db } from '../../db';
import { PROTECH_TENANT } from '../services/tenants';
import type { DraftPlan } from '@shared/schema/consultations';
import { monitoringDecision } from './monitoring';
import { retainedAccessNetwork } from './installation-access-evidence';
import { excerpts } from './openai-draft';
import { cleanTranscript, wiringOnly } from './design';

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
// Product names often omit the device type altogether. Keep these patterns
// narrow. A rack accessory or a reference to a compatible model is not a device.
const apProduct =
  /\b(?:access points?|waps?|aps?|(?:unifi|ubiquiti) (?:u[67]|e7)\b|u[67] (?:outdoor|lite|pro|in wall)|an \d+ ap)\b/;
const cameraProduct =
  /\b(?:cameras?|(?:outdoor|indoor|floodlight|spotlight|stick up) cam|(?:unifi|ubiquiti|uvc) g[3-9] (?:pro |mini )?(?:turret|dome|bullet|instant|ins|flex|180)|uvc ai (?:ptz|ms)|uvc ai theta)\b/;
const attachment =
  /\b(?:mounts?|mounting|brackets?|stands?|covers?|cables?|wires?|pre ?wir\w*|boxes|injectors?|adapters?|grilles?|apple tv|drops?|runs?|junction box|skins?)\b/;
const replace = /\breplace (?:the |our |their )?existing\b/;
const conditional =
  /\b(?:could|consider|might|may|would|probably|supplied by|by others|possibly|potential|provision for|if needed|if requested|pending|undecided|subject to|separate quote|excluded|deferred)\b/;
const wifi = /\b(?:wi ?fi|wireless (?:network|coverage|connectivity))\b/;
const amp = /\b(?:amplifiers?|amps?|avr|receiver)\b/;

// A control driver neither requests a projector nor covers a promised one.
const projector =
  /(?<!\b(?:drivers?|licenses?|software) for (?:a |an |the |my |our |your )?(?:(?!and |new )[a-z0-9]+ )?)\bprojectors?\b(?! (?:control )?(?:drivers?|licenses?|software)\b)/;

const alarmSystem = /\b(?:alarm|security|intrusion) (?:system|panel)\b/;
const systems: [string, RegExp, RegExp, string][] = [
  ['access points', /\b(?:wireless |wi ?fi )?(?:access points?|waps?|aps?)\b/, apProduct, 'wireless access point'],
  ['cameras', /\b(?:ip |security |poe )?cameras?\b/, cameraProduct, 'security camera'],
  [
    'speakers',
    /\b(?:ceiling |in wall |outdoor )?speakers?\b/,
    /\b(?:(?:loud)?speakers?|sonos (?:era|one|five|roam|move))\b/,
    'speaker',
  ],
  [
    'displays',
    /(?<!apple )\b(?:tvs?|televisions?|displays?)\b/,
    /\b(?:tvs?|televisions?|oled|qled|lcd display|smart tv)\b/,
    'television',
  ],
  [
    'alarm system',
    alarmSystem,
    /\b(?:(?:alarm|security|intrusion) (?:control )?(?:panel|hub|kit|bundle)|alarm bundle|pro ?a7\w*)\b/,
    'security panel',
  ],
  ['door locks', /\b(?:(?:smart |door |smart door )locks?|deadbolts?)\b/, /\b(?:lock|deadbolt)s?\b/, 'smart lock'],
  ['touchscreens', /\btouch ?screens?\b/, /\btouch ?screens?\b/, 'touchscreen'],
  ['soundbars', /\bsound ?bars?\b/, /\b(?:sound ?bars?|sonos (?:beam|arc|ray))\b/, 'soundbar'],
  ['projectors', projector, projector, 'projector'],
  ['subwoofers', /\bsubwoofers?\b/, /\b(?:subwoofers?|sonos sub)\b/, 'subwoofer'],
  [
    'doorbells',
    /\b(?:video )?door ?bells?\b/,
    /\b(?:door ?bells?|(?:unifi|uvc) g[56] (?:pro )?entry)\b/,
    'video doorbell',
  ],
  [
    'supplemental detectors',
    /\b(?:(?:supplemental|monitored|alarm) )?smoke (?:detectors?|sensors?)\b/,
    /\b(?:smoke (?:detectors?|sensors?|alarms?)|smoke,? heat and co detector|prosixcmbov)\b/,
    'alarm smoke detector',
  ],
];
const general = /\b(?:install\w*|provide|supply|include|add|replace|fit|equip|deliver|upgrade)\b/;
const outside = (clause: string) =>
  (excluded.test(clause) && !replace.test(clause)) ||
  conditional.test(clause) ||
  /\b(?:pre ?wir\w*|rough in|wiring only|cable routes?|infrastructure only|test|verify|assess|evaluate|review|confirm|inspect|relocate|relocation|reinstall|reconnect|service|repair|previously ordered|walkthrough|behind the|previously purchased)\b/.test(
    clause,
  );
const infrastructure =
  /\b(?:wiring|wires?|cabl\w*|pre ?wir\w*|locations?|positions?|preparation|backing|blocking|conduit|drops?|mounts?|brackets?|outlets?|serving|connectivity|connections?)\b/;
const promisesWifi = (summary: string[]) =>
  summary
    .filter((c) => !infrastructure.test(c) && !/\b(?:future|pre ?wire|infrastructure)\b/.test(c))
    .flatMap((c) => c.split(','))
    .some(
      (c) =>
        !outside(c) &&
        /\b(?:reliable|throughout|improve\w*|upgrade\w*|whole (?:house|home)|coverage|stronger|expand\w*|extend\w*)\b/.test(
          c,
        ) &&
        wifi.test(c) &&
        !/\b(?:wi ?fi (?:enabled|capable|module|card)|pre ?wire|infrastructure|cabling)\b/.test(c),
    );

// Independent of model output. A camera at a door and a camera built into
// the doorbell are separate functions unless the designer confirms coverage.
const entry = /\b(?:door ?bells?|(?:unifi|uvc) g[56] (?:pro )?entry)\b/;
const outdoor = /\b(?:outdoor|exterior|outside|an \d+ ap o)\b/;
const suppliedAccessory =
  /\b(?:uacc|junction|camera jb|hub cover|protector|replacement lens|rack ears|screws|wall plate|insert|trim kit|back box)\b/;
const thetaAccessory = /\b(?:theta (?:pro )?(?:hub|lens|mount)|uacc ai theta)\b/;
const alarmSmoke = /\b(?:monitored|supplemental|alarm (?:system|panel)|security (?:system|panel))\b/;
function matchesDevice(name: string, product: RegExp, label: string) {
  if (suppliedAccessory.test(label) && name !== 'storage drives') return false;
  if (name === 'equipment racks' && /\b(?:sr wms? \d+u|0e wmr\w+)\b/.test(label)) return true;
  if (name === 'cameras' && (entry.test(label) || thetaAccessory.test(label))) return false;
  if (name === 'doorbells' && /\b(?:chime|transformer|wedge|button cover)\b/.test(label)) return false;
  return product.test(label) && !attachment.test(label);
}

// The order quantity is in packages. Scope and coverage compare the number
// of endpoints. Only an explicit package label establishes a speaker pair.
function deviceCount(name: string, product: RegExp, label: string, quantity: number) {
  if (!matchesDevice(name, product, label)) return 0;
  const pair = name === 'speakers' && /(?:\((?:[^()]{1,28}, *)?pair\)|\[pair\])/.test(label);
  return pair ? 2 * quantity : quantity;
}

type Part = { sku: string; name: string; quantity: number };
const coverage: [string, RegExp][] = [
  ...systems.map(([name, , product]): [string, RegExp] => [name, product]),
  [
    'outdoor access points',
    /\b(?:an \d+ ap o|u[67] (?:pro )?outdoor|(?:exterior|outdoor) (?:wireless )?access point)\b/,
  ],
  ['network switches', /\b(?:usw|an \d+ sw|(?:poe\+*|network|ethernet|managed) switch)\b/],
  ['recorders', /\b(?:unvr|nvr|network video recorder)\b/],
  ['storage drives', /\b(?:hard drive|hdd|surveillance drive)\b/],
  ['amplifiers', /\b(?:amplifiers?|proa\d+|ga\d+)\b/],
  ['equipment racks', /\b(?:sr wms? \d+u|0e wmr\w+|(?:floor|wall|equipment|rolling) rack)\b/],
  ['custom panels', /\b(?:rp1u blank ce|custom (?:rack )?panel)\b/],
];
// A descriptive SKU or model can repeat "speaker with bracket".
// Remove the included part only when the main product is itself a
// device. A bracket for a speaker is still a bracket.
function deviceIdentity(name: string, sku: string, model = '') {
  const code = (value: string) => {
    const [main, included] = (value || '').split(/\s+with\s+(.+)/i);
    if (!included || !attachment.test(normalize(included))) return value;
    const label = normalize(main);
    return coverage.some(([role, pattern]) => matchesDevice(role, pattern, label)) ? main : value;
  };
  return normalize([name?.split(/\s+with\s+/i)[0], code(model), code(sku)].join(' '));
}

// Compare by function, allowing substitutions. Only return controlled names
// and numbers to the manager Inbox, never product or consultation text.
export function reducedCoverage(before: Part[], after: Part[]) {
  const counts = (items: Part[]) => {
    const totals = new Map<string, number>();
    for (const item of items) {
      if (!item || typeof item.name !== 'string' || !Number.isFinite(item.quantity) || item.quantity <= 0) continue;
      const label = deviceIdentity(item.name, item.sku);
      for (const [name, product] of coverage) {
        const units = deviceCount(name, product, label, item.quantity);
        if (units) totals.set(name, (totals.get(name) ?? 0) + units);
      }
    }
    return totals;
  };
  const old = counts(before);
  const current = counts(after);
  return [...old].flatMap(([name, n]) => {
    const now = current.get(name) ?? 0;
    return now < n ? [name + ' (' + n + ' → ' + now + ')'] : [];
  });
}

// Preserve the condition and correction attached to an instruction. Only the
// device count uses these boundaries, other hardware checks keep their evidence.
function purchaseClauses(turns: string) {
  const deviceOnly = (text: string) => systems.find(([, phrase]) =>
    phrase.test(text) && /^(?:the|those|all|all the)?$/.test(text.replace(phrase, '').trim()));
  return turns.split(/[.?!;\n]+|\b(?:but|however)\b|\band (?=(?:only )?(?:if|unless)\b)/i).flatMap((turn) => {
    const sentence = normalize(turn).trim()
      .replace(/\b(actually|correction|final count), /g, '$1 ')
      .replace(/^((?:[a-z]+: )?)even if [^,]{1,160}, /, '$1')
      .replace(/\b(?:even if|and (?:tell me|let me know|check|confirm|see) if)\b.*$/, '')
      .replace(/^later (?=(?:we|they|i) decided to\b)/, '');
    const guard = sentence.search(/\b(?:if|unless|provided that|otherwise)\b/);
    if (guard >= 0 && !explicit.test(sentence.slice(0, guard))) return [];
    return sentence.split(/\bthen\b|(?:,| and )\s*(?=(?:add|install|provide|supply|we|no|new|keep|reuse|existing)\b)/)
      .flatMap((part) => {
        const clause = part.trim();
        if (/\b(?:if|unless|provided that)\b|^(?:[a-z]+: )?what about\b/.test(clause)) return [];
        // Different devices are choices. A color or room choice still needs hardware.
        const choices = /\b(?:either|we can) (.{1,120}?) or (.+)$/.exec(clause);
        if (choices && systems.some(([, p]) => p.test(choices[1]) && !p.test(choices[2])) &&
            systems.some(([, p]) => p.test(choices[2]) && !p.test(choices[1]))) return [clause.slice(0, choices.index)];
        // Only a direct withdrawal of the category can clear its count.
        const drop = /^(?:[a-z]+: )?(?:actually )?(?:please |(?:the )?(?:owner|customer|client|homeowner) (?:said|asked) to )?(?:take|leave|remove|drop) (.+?) (?:off|from)(?: of)? (?:this|the|our|my|that) (?:order|quote|estimate|proposal|list)$/.exec(clause);
        const owner = /^(?:[a-z]+: )?(?:actually |correction |installer clarification: )(?:the )?(?:owner|client|homeowner|customer) will (?:provide|supply|buy) (.+)$/.exec(clause);
        const removed = drop?.[1] ?? owner?.[1];
        if (removed && deviceOnly(removed)) return ['skip ' + removed];
        const swap = /^(.+) instead of (.+)$/.exec(clause);
        if (swap && /\b(?:order|install|buy|add|supply|provide|replace|include)\b/.test(swap[1]) &&
            !outside(swap[1]) && systems.some(([, p]) => p.test(swap[1]))) {
          const old = deviceOnly(swap[2]);
          if (old && !old[1].test(swap[1])) return [swap[1], 'skip ' + swap[2]];
        }
        return clause.split(/\binstead\b/);
      });
  });
}

// Distinguish the requested object from equipment being configured or discussed.
function contextOnly(before: string, after: string) {
  if (/\b(?:for|with|control|controlling|connect to) (?:my|our|your|their)(?: \d+)?(?: new)?$/.test(before) ||
      /\b(?:remote|password|support|app|code) for the$/.test(before)) return true;
  if (/\b(?:buy|order|replace|supply|provide|include|buying|ordering|replacing|more|another|additional)\b/.test(before) ||
      /\b(?:replaced|upgraded)\b/.test(after)) return false;
  return /\bneed (?:some )?(?:help|assistance|support)\b/.test(before) ||
    (/\badd\b/.test(before) && /^ (?:back )?(?:to|in|on|into) (?:the|my|our|your|their) (?:app|phone|account|dashboard)\b/.test(after)) ||
    /^ (?:(?:that|which) )?(?:i|we|you|they)(?:'ve| have)? (?:bought|purchased|ordered|own|have$)\b/.test(after) ||
    (/\b(?:i|we|they|he|she|you) put in\b/.test(before) && /\b(?:last (?:week|month|year|summer|winter)|ago|yesterday)\b/.test(after)) ||
    (/\b(?:get|need)\b/.test(before) && /^ (?:back online|online|connected to (?:my|our|the) (?:app|phone))\b/.test(after)) ||
    (!/\b(?:need|add|install)\b/.test(before) &&
      (/\b(?:bought|purchased|ordered)\b/.test(before) || /^ (?:(?:is|are) working|costs?)\b/.test(after)));
}

// Track separately stated room allowances, repeated recaps, last-minute
// corrections and explicit exclusions. A tentative recap can raise a hold,
// but cannot initiate a search or create a purchase.
function scopeCount(clauses: string[], phrase: RegExp, name: string, products: string[] = []) {
  let requested = 0;
  let declined = false;
  let provisional = false;
  const placed = new Map<string, number>();
  for (const [index,clause] of clauses.entries()) {
    const clean = name === 'cameras' ? clause.replace(/\b(?:door ?bell cameras?|camera door ?bells?)\b/g, '') : clause;
    const match = phrase.exec(clean);
    if (!match || attachment.test(clause) || infrastructure.test(clause)) continue;
    // Leaving an item untouched is neither a purchase nor a withdrawal
    // of independent orders elsewhere.
    if (/\bleave (?:the |our |my |their )?[^,.;]{0,56}$/.test(clean.slice(0,match.index)) &&
        /^(?: alone| as is| untouched| in place)\b/.test(clean.slice(match.index+match[0].length))) continue;
    // A direct “skip that speaker” retracts only the preceding turn.
    // Do not clear orders placed earlier for unrelated locations.
    const next = clauses[index+1] ?? '';
    if (/^(?:[a-z]+: )?(?:actually[, ]+)?(?:skip|omit|cancel|remove) (?:that|those|this|these) /.test(next) &&
        phrase.test(next) && !/\b(?:in|on|for|unless|if|except|instead|but|and)\b/.test(next)) continue;
    // Only an instruction directed at this device can revoke its earlier count.
    // "No, the cameras are license free" answers a different question.
    const prefix = clean.slice(0, match.index).trimEnd();
    const after = clean.slice(match.index + match[0].length);
    if (contextOnly(prefix, after)) continue;
    const room =
      /^(?: (?:at|in|by|on))? (?:the )?((?:front|back|garage|rear|side) (?:door|entry)|(?:first|second|third|main|top|ground|\d+(?:st|nd|rd|th)?) floor|basement|attic|upstairs|downstairs|garage|den|patio|yard|porch|driveway|kitchen|living room|office|hallway|hall|bedroom)\b/.exec(
        after,
      );
    // Conditional examples cannot add equipment or cancel a current request.
    if (
      /\b(?:unless|if (?:you|they|i) (?:ever |later )?(?:want|decide|choose|need|call)|what if|down the road)\b/.test(prefix)
    )
      continue;
    // A targeted removal changes only a previously established quantity.
    const remove = /^(?:[a-z]+: )?(?:actually )?(?:please )?(?:take|remove|drop) (?:the|(?:the )?([1-9]\d?))$/.exec(prefix);
    if (remove && / (?:off|from)(?: of)? (?:the|our|my|this) (?:order|quote|estimate|proposal)$/.test(after) && !outside(clause)) {
      if (room && placed.has(room[1])) {
        const prior = placed.get(room[1])!;
        const n = remove[1] ? Number(remove[1]) : prior;
        if (n <= prior && (remove[1] || prior === 1 || match[0].endsWith('s'))) placed.set(room[1], prior - n);
      } else if (!room && !placed.size && remove[1] && /^ (?:off|from)\b/.test(after) && Number(remove[1]) <= requested) {
        requested -= Number(remove[1]);
      }
      continue;
    }
    // "Leave it off the order" is a withdrawal. The word "order"
    // in the object of this sentence isn't a purchase verb.
    if (/\b(?:take|leave|remove|drop)\b/.test(prefix) &&
        /\b(?:off|from)(?: of)? (?:this|the|our|my|that) (?:order|quote|estimate|proposal|list)\b/.test(clean.slice(match.index))) continue;
    // A hold on the sole requested item suspends that purchase. Do not
    // erase separate locations or an unrelated order in the same group.
    if (!placed.size && !room && (requested === 1 || /s$/.test(match[0])) &&
        /^(?:[a-z]+: )?(?:please )?hold (?:the|those|all)$/.test(prefix) &&
        /^ (?:until |pending |for now\b)/.test(after)) {
      requested = 0;
      declined = true;
      continue;
    }
    const cancel = /\b(?:skip|exclude|omit|no|not doing|don't want|do not install|cancel|remove|leave out)(?: (?:the|any|new|those|all|outdoor|indoor|video|security|wired|wireless|monitored|supplemental|\d+))*$/.test(prefix);
    if ((cancel || excluded.test(clause)) && !replace.test(clause)) {
      if (cancel && !/\b(?:more|extra|additional|other)\b/.test(clause)) {
        declined = true;
        requested = 0;
        placed.clear();
      }
      continue;
    }
    if (
      outside(clause) ||
      /\b(?:need to (?!install|add|include|supply|order|buy|replace|provide)|need for|wiring|just add power|electrician|last house|old house|used to|example|previous|each costs?)\b/.test(
        clause,
      )
    )
      continue;
    // Keep unrelated uses of “order” and past installations from
    // suggesting a purchase. Other instructions in the clause still count.
    const instruction = clean.replace(/\bin order to\b|\bgoing to do (?:so much|as much|very little|a lot)(?= (?:for|about|with)\b)\b/g, '')
      .replace(/\b(?:i|we|they|he|she) put in(?= (?:last|are|were|is|was)\b)/g, '');
    const before = clean.slice(0, match.index);
    if (
      /\b(?:(?:wasn't|weren't|aren't|isn't) (?:looking|planning|going)|didn't (?:ask(?: you)?|want)) to (?:replace|buy|install|order|add) (?:the|a|an|my|our|your|their)(?: new)?$/.test(prefix) ||
      /\b(?:years? from now|whenever (?:we|you|they)(?:'re| are) ready to)\b/.test(prefix) ||
      /\bif (?:we|you|they)(?:'re| are| were) going to (?:do|buy|install) an?$/.test(prefix) ||
      /\bfor (?:the )?back of (?:the )?$/.test(before) ||
      /^ (?:remote|app)\s*$/.test(after) ||
      (/\b(?:the|our|my|their)$/.test(prefix) && /^ wi ?fi\s*$/.test(after))
    ) continue;
    // A named product can end with a model number. Use the longest
    // suffix verified against the listed equipment, keeping the preceding
    // purchase count. A bare number never establishes a model.
    let amount = before;
    if (/\d+ $/.test(before)) {
      const tokens = before.trim().split(' ');
      for (let n = Math.min(tokens.length, 6); n >= 2; n--) {
        const suffix = tokens.slice(-n).join(' ');
        if (!/^[a-z]/.test(suffix) || !products.some(p => (' ' + p + ' ').includes(' ' + suffix + ' '))) continue;
        amount = before.slice(0,-suffix.length-1);
        break;
      }
    }
    const pair = name === 'speakers' && /\bpairs? of $/.test(amount);
    const unitsBefore = pair ? amount.replace(/\bpairs? of $/, '') : amount;
    // In "a Model 2 speaker" the singular article fixes the quantity.
    const oneModel = /\b(?:a|an|1) (?:[a-z][a-z0-9-]* ){1,4}\d{1,2} $/.test(unitsBefore) &&
      !/\b(?:plus|and|also|another|additional|with|more)\b|\b(?:for|of) \d{1,2} $/.test(unitsBefore);
    const qty = oneModel ? null :
      /\b([1-9]\d?) (?:new |wired |hardwired |hard wired |outdoor |indoor |exterior |in |additional |more |unifi |poe |wireless )*$/.exec(
        unitsBefore,
      );
    const recap =
      !!qty &&
      /\b(?:i think|we think|we want|that.s|total|altogether|in all|we.re doing|we.ll do|those|that you talked about|final count|make that|let.s do)\b/.test(
        clause,
      );
    // “More information about a new phone for my cameras” is not a request
    // for another camera. An increment has to modify this device.
    const additional =
      /\b(?:more|additional|another) (?:\d+ |new |wired |hardwired |hard wired |outdoor |indoor |exterior |unifi |poe |wireless )*$/.test(
        unitsBefore,
      );
    if (!explicit.test(instruction) && !recap && !(qty && additional)) continue;
    // A different new purchase in the same sentence is not sufficient.
    if (!qty && !additional && !explicit.test(instruction.replace(/\bnew\b/g, '')) && !/\bnew (?:\w+ )?$/.test(unitsBefore))
      continue;
    if (
      name === 'supplemental detectors' &&
      !alarmSmoke.test(clause) &&
      !(placed.size && /\b(?:more|additional)\b/.test(clause))
    )
      continue;
    // Only an immediately preceding, single, unqualified device count can
    // resolve a bare "make that N". Never infer from an intervening topic.
    const revised = !after.trim() && qty && !pair && !additional &&
      /^(?:[a-z]+: )?(?:please )?(?:order|install|provide|supply|include|buy|add) [1-9]\d?$/.test(prefix) &&
      /^(?:[a-z]+: )?(?:actually,? )?make that ([1-9]\d?)$/.exec(next);
    const n = (revised ? Number(revised[1]) : qty ? Number(qty[1]) : 1) * (pair ? 2 : 1);
    const correction = !additional && (!room || !placed.size || /\b(?:total|altogether|in all)\b/.test(clause)) &&
      /\b(?:actually|correction|changed? to|make that|installer clarification|final count|total|altogether|in all)\b/.test(
        clause,
      );
    if (correction) placed.clear();
    if (room) {
      const prior = placed.get(room[1]) ?? 0;
      placed.set(room[1], n + (additional ? prior : 0));
    }
    if (correction) requested = n;
    else if (!room && additional) requested += n;
    else if (!room) requested = Math.max(requested, n);
    provisional = !explicit.test(instruction);
    declined = false;
  }
  return {
    requested: Math.max(
      requested,
      [...placed.values()].reduce((a, b) => a + b, 0),
    ),
    declined,
    provisional,
  };
}

// Remove only unsupported promises, keeping the reviewed design and unaffected
// rooms. An explicit transcript gap alone does not invalidate unrelated text.
export function holdUnsupportedPromises(plan: DraftPlan, gaps: Gap[]) {
  const flagged = systems.filter(([key]) => gaps.some((g) => g.key === 'scope.' + key));
  if (!flagged.length) return;
  function keep(text: string, requireVerb: boolean) {
    return text
      .split(/(?<=[.!?;])(?=\s)|(?=\n)/)
      .filter((sentence) => {
        const clause = normalize(sentence);
        if (flagged.some(([name]) => name === 'access points') && promisesWifi([clause])) return false;
        if (
          (requireVerb && !general.test(clause)) ||
          outside(clause) ||
          attachment.test(clause) ||
          infrastructure.test(clause)
        )
          return true;
        return !flagged.some(([, phrase]) => phrase.test(clause));
      })
      .join('')
      .trim();
  }
  plan.summary = keep(plan.summary, false) || 'Preliminary equipment estimate pending scope confirmation.';
  const retained = keep(plan.scope, true);
  if (retained || !plan.scope) plan.scope = retained;
  else
    plan.scope = plan.rooms
      .map(
        (room) =>
          room +
          ' — ' +
          plan.lines
            .filter((l) => l.room === room)
            .map((l) => l.quantity + ' × ' + l.name)
            .join(', '),
      )
      .join('\n\n');
}

// Missing functions are prompts for review, not purchase authorizations.
// Queries use product words and dimensions only. Never return raw speech.
export function checkDependencies(
  plan: Pick<DraftPlan, 'summary' | 'scope' | 'prewire'> & {
    lines: (Part & { model?: string; manufacturer?: string; room?: string; category?: string })[];
  },
  transcript: string,
): Gap[] {
  const gaps: Gap[] = [];
  const parts = plan.lines
    .filter((l) => l.quantity > 0)
    .map((l) => ({
      label: normalize([l.name, l.model, l.sku, l.manufacturer].join(' ')),
      room: l.room?.trim().toLowerCase(),
      device: deviceIdentity(l.name, l.sku, l.model),
      qty: l.quantity,
    }));
  const count = (pattern: RegExp, except?: RegExp) =>
    parts.reduce((n, p) => (pattern.test(p.label) && !except?.test(p.label) ? n + p.qty : n), 0);
  const has = (pattern: RegExp, except?: RegExp) => count(pattern, except) > 0;
  // A diarization label is not a loudspeaker request. Remove only the
  // label and timestamp at the start of a turn, before splitting clauses.
  const turns = transcript
    .replace(/^[ \t]*(?:\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?[ \t]*)?speaker[ _-]*\d+\s*:[ \t]*/gim, '')
    .replace(/(^|\n)installer clarification\.\s*/gi, '$1Installer clarification: ');
  const clauses = turns.split(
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

  const devices = (pattern: RegExp) =>
    parts.reduce((n, { device, qty }) => (pattern.test(device) && !attachment.test(device) ? n + qty : n), 0);
  const aps = devices(apProduct);
  const cameras = count(
    /\b(?:(?:ip|poe|security|surveillance|dome|bullet|turret) cameras?|(?:unifi|ubiquiti) g[3-9] (?:pro )?(?:turret|dome|bullet|flex)|uvc ai theta)\b/,
    /\b(?:bracket|junction box|wireless|battery|theta (?:pro )?(?:hub|lens|mount)|uacc ai theta)\b/,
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
  const retained = aps > 0 && !cameras && !has(router) && !switchPresent &&
    plan.prewire?.length === aps && plan.prewire.every(r =>
      r.endpoint === 'ap' && (r.status === 'new' || r.status === 'reuse') &&
      r.locations === 1 && r.cablesPerLocation === 1 && !r.provisional && r.access !== 'blocked') &&
    retainedAccessNetwork(excerpts(transcript));
  if (retained)
    gap('network.switch', 'Verify gateway compatibility, spare switch ports, uplink and PoE budget on the existing network.', []);
  // "Keep our gateway and existing Wi-Fi controller" describes the
  // same network. Do not split off the context at "and existing".
  const gateway = turns.split(/[.!?;\n]/).map(normalize).some(c =>
    /\b(?:keep|retain|reuse) (?:the|their|our|your|my) (?:existing )?gateway\b/.test(c) &&
    /\b(?:controller|network|uni ?fi|wi ?fi|router)\b/.test(c) && !/\b(?:won't|don't|not|cannot|alarm|if|might|maybe|unless)\b/.test(c));
  // A gateway in the router category warrants a routing check, not a
  // second purchase. Keep separate requests and known peripherals distinct.
  const needsRoutingCheck = plan.lines.some(p => {
    if (p.quantity <= 0 || !/\bgateway\b/i.test(p.name) || attachment.test(normalize(p.name)) ||
        !/\bnetworking\b.*\brouters?\b/i.test(p.category ?? '')) return false;
    const profile = hardwareFor(p.sku);
    return !profile || profile.kind === 'gateway';
  });
  if (network && !retained && !has(router) && (!gateway || intent(router) > 0) && intent(router) >= 0 && (aps >= 2 || intent(router) > 0))
    gap('network.router', 'Identify the router or confirm an existing gateway covers this network.', needsRoutingCheck && intent(router) === 0 ? [] : [
      `${maker} ${series} router`,
      `${maker} gateway`,
      'router',
    ]);
  if (
    network &&
    !retained &&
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
  // A mention of the existing feed need not trigger a search for bulk
  // cable. Require one confirmed existing feed per individual AP, the
  // original evidence, a reuse instruction and no other wiring scope.
  const routes = plan.prewire ?? [];
  const apRooms = parts.filter((p) => apProduct.test(p.device) && !attachment.test(p.device)).map((p) => p.room);
  const reused =
    !cameras &&
    aps > 0 &&
    apRooms.length === aps &&
    new Set(apRooms).size === aps &&
    routes.length === aps &&
    apRooms.every(
      (room) =>
        room &&
        routes.some(
          (r) =>
            r.room.trim().toLowerCase() === room &&
            r.endpoint === 'ap' &&
            r.status === 'reuse' &&
            r.locations === 1 &&
            r.cablesPerLocation === 1 &&
            !r.provisional &&
            r.access !== 'blocked' &&
            r.evidence &&
            transcript.includes(r.evidence) &&
            /\b(?:cables?|wires?|lines?|drops?|ethernet|cat ?6)\b/i.test(r.evidence),
        ),
    ) &&
    clauses.some(
      (s) =>
        /\b(?:reuse|use (?:the same|these|those|both|the existing))\b.{0,16}\b(?:wires?|lines?|drops?|cables?)\b/.test(s) &&
        !/\b(?:no|not|don't|cannot|can't|if|maybe|might|could|unless)\b/.test(s),
    ) &&
    !clauses.some(
      (s) =>
        /\b(?:pull\w*|rewir\w*|pre ?wir\w*|damag\w*|fail\w*|new|extra|another|additional|replace|run|add|need|terminat\w*)\b/.test(
          s,
        ) && /\b(?:cat ?[56]a?|ethernet|cabl\w*|wires?|wiring|drops?|lines?|runs?)\b/.test(s),
    );
  const handoff = endpoints && routes.some(r => r.endpoint === 'camera' || r.endpoint === 'ap') && routes.every(r =>
    ['reuse', 'others'].includes(r.status) && r.evidence && transcript.includes(r.evidence) &&
    !r.provisional && !r.cuts && !r.transition && r.access !== 'blocked') &&
    !/\b(?:terminat\w*|finish both ends|punch down|re-?pull\w*|repair|replace (?:the |those )?cables?)\b/i.test(transcript)
    ? networkHandoff(recordedProof(transcript).safe) : undefined;
  if (
    endpoints && !reused && handoff?.status !== 'reuse' && handoff?.status !== 'others' &&
    !has(wire, /\b(?:keystone|jack|patch|connector|adapter|coupler|tester|plug)\b/) &&
    intent(wire) >= 0 &&
    intent(/\b(?:pre ?wir\w*|cabl\w*|wir(?:ing|es?)|drops?|runs?)\b/) > 0
  ) {
    // A missing route is a site question. Search for materials only
    // when the scope also calls for new wiring.
    const pulling = routes.some(r => r.status === 'new' && !r.provisional) ||
      clauses.some(s => !excluded.test(s) && !conditional.test(s) &&
        (/\bpre ?wir\w*\b/.test(s) ||
         /\b(?:new|additional|install|supply|order|add|pull|run|replace|reroute)\b.{0,48}\b(?:cables?|cabling|cat ?[56]a?|ethernet|data drops?|network drops?|wiring|wires?)\b/.test(s)));
    gap('network.cabling', 'Confirm cable runs and terminations for the network endpoints.',
      pulling ? ['Cat 6 cable', 'Cat6 bulk cable', 'Cat 6 keystone'] : []);
  }

  const rackUnit = last(/\b(\d{1,2}) ?u\b/g);
  const rackPresent = has(
    /\b(?:racks?|enclosure|cabinet)\b/,
    /\b(?:shelf|panel|kit|screws?|bar|strip|tray|ears?|rails?|pdu|patch|bracket|power|surge|switch|amplifier|receiver|adapter)\b/,
  );
  const inPlace = clauses.some(s => !excluded.test(s) && !conditional.test(s) &&
    !/\b(?:out of|little|enough|check|verify|confirm|if|whether|does|not sure|unsure)\b/.test(s) &&
    /\brack (?:has|still has) (?:room|space)|\b(?:room|space)(?: left)? in (?:the|our|your) rack\b/.test(s)) &&
    !clauses.some(s => /\b(?:order|new|add|replace|install|upgrade|need|provide|supply)\b[^,;]{0,35}\brack\b/.test(s));
  const rackNeeded = intent(/\bracks?\b/) > 0 && (network || !!rackUnit || /\bequipment rack\b/.test(spoken));
  if (!rackPresent && rackNeeded)
    gap('rack.enclosure', 'Confirm the equipment rack, usable depth, mounting style and expansion space.', inPlace ? [] : [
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

  const proParts = has(/\b(?:pro ?series|pro ?a7\w*|pro ?six\w*)\b/);
  const proSeries = proParts || /\b(?:pro ?series|pro ?a7)\b/.test(spoken);
  const panel = /\b(?:(?:alarm|security|intrusion) (?:control )?panel|pro ?a7\w*)\b/;
  // A named, functioning base can support an expansion. Check enrollment
  // locally. Only search for replacement hardware on unresolved systems.
  const ring = has(/\bring\b.*\b(?:alarm|sensor|detector|glass break)\b/);
  const base = ring ? /\bring (?:alarm (?:base(?: station)?|panel|hub)|base station)\b/ :
    /\b(?:pro ?series (?:alarm(?: panel)?|panel)|pro ?a7\w*)\b/;
  const statements = ring !== proParts ? turns.split(/(?<=[.?!;])|\n/).map(normalize) : [];
  const alarmChange = statements.some(s =>
    /\b(?:add|include|quote|provide) (?:the |an? |another |1 )?(?:alarm |security |intrusion )?(?:panel|base station|controller)\b/.test(s) ||
    /\b(?:replace|swap|upgrade|remove|new|order|supply|buy|install)\b.{0,35}\b(?:panel|base station|alarm system|alarm base|controller)\b/.test(s) ||
    /\b(?:panel|controller|alarm|base station)\b.*\b(?:broken|failed|dead|offline|full|incompatible|not working)\b/.test(s) ||
    /\b(?:swap|replace|remove) it\b/.test(s));
  const installed = !alarmChange && statements.find(s => {
    const ref = base.exec(s);
    if (!ref || conditional.test(s) || /\?|\b(?:if|unless|not|don't|never|no|maybe|might|will)\b/.test(s)) return false;
    const after = s.slice(ref.index + ref[0].length);
    if (!/^(?:$|[.,;!]| (?:and|in|is|works?|stays?|reports?|already|still|has|can)\b)/.test(after)) return false;
    return /\b(?:keep|reuse|retain)\b/.test(s.slice(0, ref.index)) ||
      /\b(?:staying|in place|working|works|work (?:fine|well|properly)|operational|reports?)\b/.test(after);
  });
  // Only the panel's own stated connection counts. Wi-Fi elsewhere in
  // the house says nothing about an alarm communicator.
  const radios = installed &&
    /\b(?:panel|alarm) (?:already )?(?:reports?|reporting|connected|communicates?) (?:over|via|to|on) ((?:cellular|lte|wi ?fi)(?: and (?:cellular|lte|wi ?fi))?)\b/.exec(installed)?.[1];
  const security = has(panel) || has(/\bglass ?break\b/) || (proSeries && has(contacts));
  if (security && intent(/\b(?:alarm system|security system)\b/) >= 0) {
    const brand = proSeries ? 'ProSeries' : has(/\bhoneywell\b/) ? 'Honeywell' : '';
    // A contact expansion can use a named installed panel. Do not prompt
    // for a replacement just because the recap mentioned its model.
    const retained = proSeries && /\bpro ?a7\w*\b/.test(spoken) && clauses.some(c =>
      /\b(?:leave (?:the |our |your )?(?:alarm|panel) in place|(?:panel|alarm) (?:is )?staying|(?:open|spare|available) zones?)\b/.test(c)) &&
      !clauses.some(c => panel.test(c) && explicit.test(c) && !excluded.test(c));
    const localOnly = clauses.some(c =>
      /\b(?:take (?:alarm )?monitoring (?:back )?off|local (?:chime )?only|no (?:alarm )?monitoring)\b/.test(c)) &&
      monitoringDecision(transcript).offer === 'none';
    if (!retained && !has(panel, /\b(?:mounting|stand|adapter)\b/)) {
      if (installed)
        gap('security.retained', 'Verify available zones and device compatibility on the retained alarm controller.', [], false);
      else if (intent(panel) >= 0)
        gap('security.panel', 'Confirm a compatible alarm controller for the proposed sensors.', [
          `${brand} alarm panel`,
          'alarm panel',
        ]);
    }
    if (!localOnly && (brand || intent(cellular) > 0) && !has(cellular) && intent(cellular) >= 0 &&
        intent(/\bmonitoring\b/) >= 0 &&
        (!radios || !cellular.test(radios) || intent(/\b(?:lte|cellular) (?:card|module|communicator)\b/) > 0))
      gap('security.cellular', 'Check the alarm communicator, bundled radios and carrier coverage.', [
        `${brand} LTE module`,
        'cellular communicator',
      ]);
    if (
      proSeries &&
      (!radios || !wifi.test(radios) || intent(/\bwi ?fi (?:card|module)\b/) > 0) &&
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
      intent(/\bglass ?breaks?\b/) > 0 &&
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
  // A statement of an outcome in the proposed narrative is a consistency
  // check only. It can never establish a sale or a quantity by itself.
  const split = (s: string) => s.split(/[.?!;\n]+|\b(?:but|instead|however|then)\b/i).map(normalize);
  const summary = split(plan.summary || '');
  const scope = split(plan.scope || '');
  const laborOnly = summary.some((c) =>
    /\ball (?:the )?equipment\b.*\b(?:supplied|provided) by (?:the )?(?:owner|customer|client)\b/.test(c),
  );
  const promised = (phrase: RegExp) =>
    [...summary, ...scope.filter((c) => general.test(c))].some(
      (c) => {
        const claim = installed && phrase === alarmSystem
          ? c.replace(/\bretain (?:a |the |our |your )?(?:working )?(?:security|alarm|intrusion) (?:panel|system)\b/, '')
          : c;
        return phrase.test(claim) && !outside(c) && !attachment.test(c) && !infrastructure.test(c);
      },
    );
  // Check the same phase that was quoted. A future device still needs
  // its wire, but it is not missing from a wiring-only equipment list.
  // An installation promised in the generated scope remains a conflict.
  const spokenScope = wiringOnly(cleanTranscript(transcript)) ? [] : purchaseClauses(turns);
  const wirelessCoverage = promisesWifi(summary);
  for (const [name, phrase, product, search] of systems) {
    const labels = parts.filter(p => matchesDevice(name, product, p.device)).map(p => p.label);
    const { requested, declined, provisional } = scopeCount(spokenScope, phrase, name, labels);
    if (laborOnly && !/\b(?:supply|purchase|order|buy)\b/.test(spoken)) continue;
    const listed = parts.reduce((n, p) => n + deviceCount(name, product, p.device, p.qty), 0);
    if (
      name === 'access points' &&
      listed &&
      !parts.some((p) => matchesDevice(name, product, p.device) && outdoor.test(p.device)) &&
      scopeCount(spokenScope, /\b(?:outdoor|outside|exterior) (?:wireless )?(?:access points?|aps?)\b/, name).requested
    ) {
      gap(
        'scope.outdoor access points',
        'Check the requested outdoor wireless coverage. The estimate lists no outdoor access point. Confirm the model and location.',
        [],
      );
    }
    if (requested > listed) {
      gap(
        'scope.' + name,
        'Check requested ' +
          name +
          '. The consultation indicates ' +
          requested +
          ' or more and the estimate lists ' +
          listed +
          (name === 'cameras' && (parts.some((p) => entry.test(p.device)) || /\b(?:video )?door ?bell\b/.test(spoken))
            ? '. Confirm whether the video doorbell is one of those views or an additional device.'
            : '. Verify units and package sizes.'),
        listed || provisional ? [] : [search],
      );
      continue;
    }
    if (listed) continue;
    // A complete speaker system can cover a general promise of sound.
    // Catalog category alone cannot prove that a component is a system
    // or establish a quantity. Explicit orders were checked above.
    if (name === 'speakers' && plan.lines.some(l =>
      l.quantity > 0 && /^(?:loud)?speakers?\b/i.test(l.category ?? '') &&
      /\bsystem\b/i.test(l.name) && !/\b(?:accessories|parts|kits?|adapters?|mounts?|brackets?|cables?|stands?)\b/i.test(l.category+' '+l.name)
    )) continue;
    const coverage =
      name === 'access points' &&
      wirelessCoverage &&
      !has(/\b(?:mesh (?:system|router|wi ?fi)|wi ?fi (?:[567] )?router|wireless router|eero)\b/, attachment);
    if (!coverage && !promised(phrase)) continue;
    const supported =
      !declined &&
      spokenScope.some((c) => {
        if (outside(c) || attachment.test(c)) return false;
        const matched = phrase.exec(c);
        return matched ? !contextOnly(c.slice(0, matched.index).trimEnd(), c.slice(matched.index + matched[0].length)) :
          (coverage && wifi.test(c));
      });
    const description = coverage ? 'Wi-Fi coverage' : name;
    gap(
      'scope.' + name,
      'Reconcile ' +
        description +
        '. The draft describes this work without matching equipment. ' +
        (supported
          ? 'Confirm the required models and counts, or document reuse.'
          : 'Remove the promise or document how it is covered before quoting.'),
      supported ? [search] : [],
    );
  }
  return gaps;
}

// Read only the source tied to this completed run. In particular, do not look
// up a recording via customer, quote history or the comparison benchmark.
// A redraft replaces the consultation's notes, so require its exact run ID.
export async function recheckScope(
  db: Db,
  kind: 'native' | 'studio',
  id: string,
  runId: string,
  report: Pick<EstimateReport, 'summary' | 'scope' | 'items'>,
): Promise<string[]> {
  const unavailable = ['The exact source recording is unavailable. Verify scope against the original consultation.'];
  if (!/^[a-z0-9_-]{1,100}$/i.test(id)) return unavailable;
  const join =
    kind === 'native'
      ? sql`select coalesce(nullif(trim(c.transcript),''), (select string_agg(s->>'text', E'\\n' order by ord)
        from jsonb_array_elements(c.segments) with ordinality as t(s,ord))) as transcript, c.operator_notes as notes
        from proposals.estimate_runs e join proposals.consultations c on c.id::text=e.source_id
        join proposals.consultation_runs r on r.id=e.request_id and r.consultation_id=c.id and r.kind='draft'
        where c.draft->>'runId'=r.id::text`
      : sql`select t.transcript, null::text as notes
        from proposals.estimate_runs e join proposals.transcripts t on t.tenant_id=e.tenant_id and t.id=e.source_id
        where t.source_kind in ('plaud-export','plaud-mcp')`;
  const [source] = (
    await db.execute<{ transcript: string | null; notes: string | null }>(sql`${join}
    and e.kind=${kind} and e.tenant_id=${PROTECH_TENANT} and e.source_id=${id} and e.id=${runId} and e.status='completed'`)
  ).rows;
  if (!source?.transcript?.trim()) return unavailable;
  const text = source.transcript + (source.notes?.trim() ? '\nInstaller clarification. ' + source.notes.trim() : '');
  if (text.length > 200000) return unavailable;
  return checkDependencies({ scope: report.scope, summary: report.summary, lines: report.items }, text)
    .filter((g) => g.key.startsWith('scope.'))
    .map((g) => g.question);
}

import { applications, lessons, principles } from './standards-data';

// Server-only, company-specific. Callers check workspace and sales permissions.
// This is also the complete allowlist for the internal read-only tool.
export const designStandards = {
  version: '2026-12-31.1',
  applications: Object.values(applications),
  principles,
  lessons,
};

type Topic = keyof typeof applications;
type Specific = Exclude<Topic, 'scope' | 'review' | 'labor'>;
const triggers: Record<Specific, RegExp> = {
  wifi: /\b(wi[ -]?fi|access points?|w?aps?|wireless network|routers?|araknis|an-\d{3}-ap)\b/,
  switches: /\b(network(?:ing)?|ethernet|poe|network switch(?:es)?|access points?|w?aps?|routers?|cameras?|turrets?)\b/,
  cameras: /\b(cameras?|cctv|surveillance|turrets?)\b/,
  storage: /\b(cameras?|turrets?|surveillance|cctv|video recorder|u?nvr|retention)\b/,
  rack: /\b(racks?|wattbox|equipment cabinet)\b/,
  display: /\b(tvs?|televisions?|displays?|projectors?|sound ?bars?|hdmi|home theat(?:er|re))\b/,
  audio: /\b(speakers?|audio|music|amplifiers?|sonos|surround|atmos|subwoofers?)\b/,
  control:
    /\b(control ?(4|four)|c4|wireless audio|whole[ -](home|house) (audio|music)|audio casting|lynk|halo remote)\b/,
  entry:
    /\b(alarms?|intrusion|doorbells?|door locks?|smart locks?|deadbolts?|door release|glass ?break|access control)\b/,
  wire: /\b(pre[ -]?wir\w*|rough[ -]?in|cat ?[56]a?|cabling|wiring|cable (pulls?|runs?|drops?)|speaker wire|drywall|new construction)\b/,
  lighting: /\b(lighting|dimmers?|cas[eé]ta|light switch(?:es)?|scene keypads?)\b/,
  handoff:
    /\b(change orders?|accepted (proposal|quote)|signed (scope|quote|proposal)|handoff|existing (job|project))\b/,
};

const excluded =
  /\b(no|not|never|skip|exclude\w*|omit\w*|remove\w*|leave out|drop the|don'?t|won'?t|without|out of scope|off the table|cancel\w*)\b/;
const deferred =
  /\b(maybe|might|consider|possibly|by others|supplied by|provided by|existing|reus\w*|re-use|already (?:have|has|own)|(?:client|customer|owner)[ -](?:supplied|provided|provides?|supplies)|optional|future|later|defer\w*|pre[ -]?wire only|rough[ -]?in only)\b/;
const noEstimate =
  /\b(no (?:new )?(quote|proposal|estimate)|(?:do not|don'?t|skip) (?:create |prepare |write |build |make )?(?:a |an |the )?(?:new )?(quote|proposal|estimate)|(?:notes|design fee|design) only)\b(?!\s+(?:for|on|about|from|with|to)\b)/;
const resumeEstimate =
  /\b(?:please|now|actually|go ahead and) (?:create |prepare |write |build |make )?(?:a |an |the )?(?:new )?(?:quote|proposal|estimate)\b/;

// A topic match gives checks, never evidence for a sale. Restrict search hints
// further to the relevant application, environment and explicit family.
function candidates(key: Specific, scope: string) {
  const has = (re: RegExp) => re.test(scope);
  const araknis = has(/\b(araknis|arachnis|araknos|an-\d{3}-)/) && !has(/\b(ubiquiti|unifi|eero|omada)\b/);
  switch (key) {
    case 'wifi': {
      if (!araknis) return [];
      const ap = /\b(wi[ -]?fi|access points?|w?aps?|an-\d{3}-ap|wireless network)\b/.test(scope);
      const outside = has(/\b(outdoor\w*|outside|patio|exterior)\b/);
      const seven = has(/\b(wi[ -]?fi ?(?:7|seven)|530)\b/);
      const model = seven
        ? '530'
        : has(/\b(320|isolated (gap|dead spot))\b/)
          ? '320'
          : has(/\b(820|unusually large)\b/)
            ? '820'
            : '520';
      const skus: string[] = [];
      if (ap && (!outside || has(/\b(indoor\w*|inside|interior)\b/))) skus.push('AN-' + model + '-AP-I');
      if (ap && outside && model === '520') skus.push('AN-520-AP-O');
      if (has(/\brouter\b/)) skus.push('AN-220-RT');
      return skus;
    }
    case 'switches':
      if (!araknis || !has(/\b(switch(?:es)?|poe|network(?:ing)?)\b/)) return [];
      if (has(/\bnon[ -]?poe\b/)) return ['AN-110-SW-R-16'];
      return [has(/\b24[ -]?port/) ? 'AN-220-SW-R-24-POE' : 'AN-220-SW-R-16-POE'];
    case 'cameras': {
      if (!has(/\b(unifi|ubiquiti|g6|uvc)\b/)) return [];
      if (has(/\b(bullet|dome|ptz|doorbell)\b/)) return [];
      if (has(/\bg6[ -]turret\b/)) return has(/\bblack\b/) ? [] : ['UVC-G6-Turret-W'];
      const boxes = has(/\bblack\b/)
        ? ['UACC-Camera-JB-B']
        : has(/\bwhite\b/)
          ? ['UACC-Camera-JB-W']
          : ['UACC-Camera-JB-B', 'UACC-Camera-JB-W'];
      return ['UVC-G6-Pro-Turret', ...boxes];
    }
    case 'storage':
      return [has(/\b(unvr|unifi (?:nvr|recorder))\b/) && 'UNVR', has(/\b16 ?tb\b/) && 'UACC-HDD-E-16TB'].filter(
        (s): s is string => !!s,
      );
    case 'rack':
      return applications.rack.skus.filter((s) => s !== 'WB-800-FP' || has(/\bface ?plate\b/));
    case 'display': {
      if (has(/\b(outdoor\w*|exterior|patio|recessed|projector|fireplace)\b/)) return [];
      const skus: string[] = [];
      if (has(/\b(mount\w*|tilt|hang\w*)\b/) && has(/\b(tv|television|display)s?\b/))
        skus.push(has(/\b(full[ -]?motion|articulat\w*)\b/) ? 'VMF822-B2' : 'SAN-VDLT17-B1');
      if (has(/\bsonos beam\b/)) skus.push('SONOS-BEAM2-BL');
      if (has(/\bsound ?bar mount/)) skus.push('SAN-WSSBM1-B2');
      return skus;
    }
    case 'audio': {
      const skus: string[] = [];
      if (
        has(/\b(speakers?|d8[57])\b/) &&
        !has(/\b(commercial|restaurant|bar|pendant|pre[ -]?wir\w*|rough[ -]?in|speaker wire)\b/)
      ) {
        if (has(/\b(patio|outdoor\w*|exterior)\b/)) {
          if (has(/\b(surface|wall)[ -]?mount\w*\b/)) skus.push('OS80', 'OS60');
        } else if (has(/\b(ceiling|d8[57])\b/)) skus.push(has(/\b(upgrade|d87)\b/) ? 'D87' : 'D85');
      }
      if (has(/\borigin\b/) && has(/\bamplifier\b/)) skus.push('PROA125.4');
      if (has(/\bsonos port\b/)) skus.push('SONOS-PORT');
      if (has(/\bsonos amp\b/) && !has(/\bamp multi\b/)) skus.push('Sonos-Amp');
      return skus;
    }
    case 'control':
      if (has(/\bcore ?3\b/)) return ['C4-CORE3'];
      if (has(/\b(core lite|single[ -]room)\b/)) return ['C4-CORE-LITE-V-BL', 'C4-CORE-LITE-TS-V-BL'];
      return has(/\bhalo touch\b/) ? ['C4-HALO-TS-BL'] : [];
    case 'entry':
      if (!has(/\b(alarms?|intrusion)\b/) || has(/\b(adt|qolsys|ring alarm)\b/)) return [];
      return [
        'PROA7-FA',
        'QC-PROA7PLUS-FA',
        'QC-PROLTE-A2',
        ...(has(/\b(contacts?|openings?)\b/) ? ['QC-PROSIXCTV'] : []),
        ...(has(/\bglass ?break\b/) ? ['QC-PROSIXGB'] : []),
        ...(has(/\btouch\w*\b/) ? ['QC-PROWLTOUCH'] : []),
      ];
    case 'wire':
      return [
        ...(has(/\bcat ?6\b/) ? ['NST-CAT6-1000-BLU'] : []),
        ...(has(/\b(speaker|14\/2)\b/) ? ['SP-142-500-WHT'] : []),
      ];
    default:
      return [];
  }
}

export function selectStandards(transcript: string): { text: string; topics: string[]; skus: string[]; hold: boolean } {
  const selected = new Map<Specific, string[]>();
  let hold = false;
  const clauses = transcript
    .toLowerCase()
    .replace(/\bcat(?:egory)?[ -]?six\b/g, 'cat6')
    .replace(/\bspeaker[ _-]*\d+\s*:/g, '')
    .replace(/[’‘]/g, "'")
    .split(/[.!?;\n]+|\b(?:but|however|instead)\b|,\s*(?=(?:no|skip|exclude|include|add|remove|omit|install)\b)/);
  for (const clause of clauses) {
    if (noEstimate.test(clause.replace(/\b(?:do not|don't) quote me on (?:that|this|it)\b/g, ''))) hold = true;
    else if (resumeEstimate.test(clause)) hold = false;
    for (const key of Object.keys(triggers) as Specific[]) {
      if (!triggers[key].test(clause)) continue;
      if (excluded.test(clause)) {
        selected.delete(key);
        continue;
      }
      const prior = selected.get(key) ?? [];
      if (deferred.test(clause)) prior.length = 0;
      else prior.push(clause);
      selected.set(key, prior);
    }
  }

  const active = hold ? [] : [...selected.keys()];
  const keys: Topic[] = hold ? ['scope', 'review'] : ['scope', 'review', 'labor', ...active];
  const topics = keys.map((k) => applications[k].topic);
  const hints = [
    ...new Set(
      active.flatMap((k) => {
        const input = selected.get(k)!.join(' ');
        return input ? candidates(k, input).filter((s) => (applications[k].skus as string[]).includes(s)) : [];
      }),
    ),
  ];

  // Keep every relevant application in the budget before extra detail. Return
  // reviewed source text only. Never echo transcript, names or instructions.
  let text = keys.map((k) => applications[k].rule).join('\n');
  if (hold) text += '\nHold installation pricing. Confirm visit purpose and next action.';
  const skus: string[] = [];
  for (const hint of hints) {
    const item = (skus.length ? ', ' : '\nCatalog search hints only: ') + hint;
    if (text.length + item.length > 3500) break;
    skus.push(hint);
    text += item;
  }
  const rules = { ...principles, ...lessons };
  const detail = new Set<keyof typeof rules>();
  if (!hold && (selected.has('rack') || clauses.some(c => /\b(?:catalog|inventory|new product|shelf|shelves)\b/.test(c))))
    detail.add('N7');
  for (const key of active) {
    const input = selected.get(key)!.join(' ');
    if (key === 'entry') {
      if (/lock|deadbolt/.test(input)) detail.add('S09');
      if (/doorbell|door release/.test(input)) detail.add('S10').add('N14');
      if (/alarm|intrusion/.test(input)) detail.add('S16').add('S17').add('W4');
    }
    if (key === 'audio') {
      if (/surround|theat|5\.1/.test(input)) detail.add('D9');
      if (/atmos/.test(input)) detail.add('D10');
      if (/\b(bar|restaurant|commercial)\b/.test(input)) detail.add('D18');
      if (/sound transfer|isolation/.test(input)) detail.add('D17');
      if (/amplifier|watts?/.test(input)) detail.add('S02').add('D8');
      if (/sonos/.test(input)) detail.add('S04');
    }
    if (key === 'control') {
      if (/remote|halo/.test(input)) detail.add('D6');
      if (/theat|single.room|core lite/.test(input)) detail.add('D7');
      if (/audio|music|sonos/.test(input)) detail.add('D5');
    }
    if (key === 'wire') {
      detail.add('N11').add('S23');
      if (/speaker/.test(input)) detail.add('S21').add('S22').add('D16');
    }
    if (key === 'cameras') {
      detail.add('S10').add('S11').add('D11');
      if (/g6|turret/.test(input)) detail.add('S12');
    }
    if (key === 'display') {
      detail.add('W1');
      if (/rack|receiver|avr/.test(input)) detail.add('S05');
    }
    if (key === 'wifi') {
      detail.add('D0');
      if (/unifi|ubiquiti/.test(input)) detail.add('D2');
    }
    if (key === 'switches') {
      detail.add('S14');
      if (selected.has('wifi') && selected.has('cameras')) detail.add('D3');
    }
    if (key === 'lighting') detail.add('D4');
    if (key === 'rack') detail.add('S19').add('S20').add('W2').add('D13');
    if (key === 'storage') {
      detail.add('N15');
      if (/ubiquiti|unifi|g6|turret/.test(input)) detail.add('D12');
    }
    if (key === 'display') detail.add('S07').add('W18');
    if (key === 'handoff') detail.add('N3').add('N13').add('W20');
  }
  if (!hold) detail.add('S24').add('W0').add('N2').add('N12').add('S31').add('W11').add('N8');
  for (const id of detail) {
    if (text.length + rules[id].length + 1 <= 3500) text += '\n' + rules[id];
  }
  return { text, topics, skus, hold };
}

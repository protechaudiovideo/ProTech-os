import type { DraftPlan } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';

const accessNotice = 'Running new cable may require access cuts in walls or ceilings.';
const repairNotice =
  'Patching and painting are your responsibility and are excluded from this price. Would you like a separate estimate from ProTech for these repairs?';
const requestQuestion =
  'Confirm whether the client wants a separate estimate for patching and painting before offering this work.';
const conflictQuestion = 'Review the wiring scope. The draft mentioned repairs that are outside the wiring allowance.';

// A patch panel, paintable grille or a discussion about a house painter is not a request to repair our cuts.
function repairWork(sentence: string) {
  return (
    /\bpatch(?:ing|ed)?(?: it)?\s*(?:and|or|&|\/|then)\s*(?:re)?paint(?:ing|ed)?\b/i.test(sentence) ||
    /\b(?:drywall|sheetrock|plaster|wall|ceiling) (?:patch(?:ing)?|repairs?|restoration|repainting)\b/i.test(
      sentence,
    ) ||
    /\b(?:patch(?:ing|ed)?|repair(?:ing|ed)?|restor(?:e|ing|ed)|repaint(?:ing|ed)?) (?:up )?(?:(?:the|our|all|any|access|drywall|wall|ceiling|new|these|those) ){0,4}(?:holes?|cuts?|openings?|drywall|sheetrock|plaster|walls?|ceilings?)\b/i.test(
      sentence,
    ) ||
    /\b(?:patching|patchwork|patching up) (?:is |will be )?(?:included|provided|excluded|by others)\b/i.test(
      sentence,
    ) ||
    /\b(?:subcontract|hire|arrange for) (?:a |the )?(?:painter|painting|drywall contractor)\b/i.test(sentence)
  );
}

function excluded(sentence: string) {
  return (
    /\b(?:not included|exclud(?:e[ds]?|ing)|by (?:others|(?:the )?(?:client|customer|owner|homeowner)))\b/i.test(
      sentence,
    ) ||
    /\b(?:client|customer|owner|homeowner)(?:['’]s)? (?:will|to|responsibility)\b/i.test(sentence) ||
    /\b(?:(?:refer|recommend)\w*|do not|don['’]t|won['’]t|no need|no (?:patching|drywall repair))\b/i.test(sentence) ||
    /\b(?:my|our|their) (?:contractor|painter)\b|\b(?:myself|ourselves)\b/i.test(sentence)
  );
}

const requested =
  /\b(?:(?:can|could|will|would) (?:you|protech)|please|wants?|request(?:ed)?|asking for|asked for|include|quote|estimate|how much|protech (?:to|will))\b/i;

function requestedRepairs(transcript: string) {
  return transcript
    .split(/[.!?\n]+/)
    .some((sentence) => repairWork(sentence) && requested.test(sentence) && !excluded(sentence));
}

/** The client sees the assumptions. Requests and changes to generated scope stay on the estimator's review list. */
export function applyPrewireScope(
  plan: DraftPlan,
  transcript: string,
  { cutsPossible, newRuns }: { cutsPossible: boolean; newRuns: boolean },
): void {
  if (!newRuns) return;
  const ask = (question: string) => {
    if (!plan.openQuestions.includes(question)) plan.openQuestions.push(question);
    plan.finished = false;
  };

  // Replace any model-written repair commitments with the company policy. Keep unrelated sentences and room breaks.
  const notice = cutsPossible ? accessNotice + ' ' + repairNotice : repairNotice;
  let mentioned = plan.assumptions.includes(notice);
  const clean = (text: string) => {
    if (!repairWork(text)) return text;
    return text
      .split(/(?<=[.!?])(?=\s)|(?=\n)/)
      .map((sentence) => {
        if (!repairWork(sentence)) return sentence;
        mentioned = true;
        if (!excluded(sentence) && !/\bseparate (?:quote|estimate)\b/i.test(sentence)) ask(conflictQuestion);
        // Keep a complete wiring instruction when a repair was appended to it.
        const work = sentence.split(
          /,?\s+(?:and|including|plus|then)\s+(?=(?:patch|repair|restore|repaint|drywall)\b)/i,
        )[0];
        return work !== sentence && !repairWork(work) && /\b(?:install|run|pull|test|terminate|label)\b/i.test(work)
          ? work.replace(/,$/, '') + '.'
          : '';
      })
      .join('')
      .trim();
  };
  plan.assumptions = plan.assumptions
    .filter((a) => a !== repairNotice && a !== accessNotice + ' ' + repairNotice)
    .map(clean)
    .filter(Boolean);
  if (plan.title) plan.title = clean(plan.title) || 'Installation estimate';
  if (plan.summary) plan.summary = clean(plan.summary) || 'Equipment and installation estimate.';
  if (plan.scope) plan.scope = clean(plan.scope) || 'Run, terminate, label and test the new cabling.';

  const requestedWork = requestedRepairs(transcript);
  if (requestedWork) ask(requestQuestion);
  if (cutsPossible || requestedWork || mentioned) {
    plan.assumptions.unshift(notice);
  }
}

const pullPromise =
  /\b(?:pull|run|runn|route|rout|install|provide|supply|fish|add|bring|extend)(?:s|ing)?\b.{0,90}\b(?:cat\s*[56]a?|ethernet (?:lines?|drops?|cables?)|(?:network |data )?(?:cables?|cabling|wiring|drops?|home ?runs?))\b|\bpre[ -]?wire\b|\b(?:cables?|wiring|network runs?|data drops?) (?:will be|are) (?:included|pulled|run|installed)\b/i;
const retained =
  /\b(?:existing (?:network |cat ?[56]a? )?(?:wire|cable|run|drop|wiring|cabling)s?|reuse|retain|by others|provided by|electrician|patch (?:cable|cord|panel)|power (?:cord|cable)|hdmi|management|wireless only|exclude[ds]?|not included|no new|deferred|optional|future)\b/i;
const unpriced =
  'Reconcile unpriced wiring before promising cable installation. Confirm access, responsibility and quantities.';
const limitPrefix = 'Provisional cabling scope — ';

// A measured analog patch lead inside furniture is a product, not a
// building run. Keep the normal product and length reviews independent.
const cabinet = /\b(?:cabinet|console|furniture|shel(?:f|ves))\b/i;
const otherCable =
  /\b(?:wires?|wiring|cables?|cabling|drops?|pulls?|runs?|pre[ -]?wire|ethernet|cat ?[56]a?|walls?|drywall|floor|ceiling|attic|basement|conduit|chase|stud|fish|extend|splice|outdoors?|existing lead|owner[ -]supplied|your own|separately|optional|if|maybe|unless)\b/i;
function analogLead(s: string) {
  const measured =
    /(?<![\d.])\b(?:[1-5](?:\.5)?[ -]?(?:m|met(?:er|re)s?)|(?:[1-9]|1[0-6])[ -]?(?:ft|foot|feet)) (?:stereo |audio )?rca (?:cable|lead|cord)\b/;
  const text = spokenMeasures(s);
  if (!measured.test(text) || otherCable.test(text.replace(measured, ''))) return;
  if (!/\b(?:connect|route|hook up)\b/.test(text) || !/\b(?:amp|amplifier|receiver|input)\b/.test(text)) return;
  if (/\b(?:turntable|record player)\b/.test(text)) return 'turntable';
  if (/\b(?:cd|disc) (?:player|changer)\b/.test(text)) return 'disc';
}

function cabinetInterconnect(s: string, index: number, pieces: string[], lines: DraftPlan['lines']) {
  const priced = lines.filter(
    (l) =>
      l.room?.trim() &&
      !l.clientSupplied &&
      l.priceCents > 0 &&
      Number.isSafeInteger(l.quantity) &&
      l.quantity > 0 &&
      /\brca\b/i.test(l.name) &&
      /\b(?:cable|lead|interconnect)\b/i.test(l.name) &&
      !/\b(?:adapter|splitter|subwoofer|mono|digital|coax|video|mini|extension)\b/i.test(l.name) &&
      !/\b(?:optional|excluded|deferred|future|existing)\b/i.test(l.note),
  );
  if (!priced.length || priced.some((l) => l.room !== priced[0].room)) return false;
  if (analogLead(s) && cabinet.test(s) && /\broute\b.*\b(?:through|behind|inside|within)\b/i.test(s)) return true;
  // A standalone "both" can only refer to two immediately preceding,
  // distinct local connections. Never waive another cable in the recap.
  const recap = /^\s*(?:(?:supply|provide|include) both cables|both cables are included)(?=[,.!]|$)/i;
  if (
    index < 2 ||
    priced.reduce((n, l) => n + l.quantity, 0) !== 2 ||
    !recap.test(s) ||
    otherCable.test(s.replace(recap, ''))
  )
    return false;
  const first = analogLead(pieces[index - 2]);
  const second = analogLead(pieces[index - 1]);
  return (
    !!first &&
    !!second &&
    first !== second &&
    pieces.slice(Math.max(0, index - 3), index).some((line) => cabinet.test(line))
  );
}

// A scope paragraph cannot authorize an unpriced cable pull. Run this only
// after all credits, standalone labor overlap checks and large-work holds.
export function reconcileWiringScope(
  plan: DraftPlan,
  cable: { newRuns?: number; provisionalRuns?: number } | undefined,
  manual: boolean,
  ask: (q: string) => void,
) {
  plan.scope = plan.scope
    .split('\n')
    .filter((s) => !s.startsWith(limitPrefix))
    .join('\n')
    .trim();
  // Future equipment can still carry a current promise to prewire for it.
  const speakerFeeds = plan.prewire?.filter((r) => r.endpoint === 'speaker');
  const pair = speakerFeeds?.length === 1 ? speakerFeeds[0] : undefined;
  const normalizeWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const verifiedPair =
    pair?.status === 'reuse' &&
    pair.locations === 2 &&
    pair.cablesPerLocation === 1 &&
    !pair.provisional &&
    !pair.cuts &&
    !pair.transition &&
    !pair.path &&
    normalizeWords(pair.room);
  const promised = (s: string) => {
    const work = s
      // A third party supplying its own cabling is not our promise. Strip
      // only that verb, keeping any separate installation in this sentence.
      .replace(/^\s*(?:the |your |our )?(?:video |network |cabling )?contractor provides?\b/i,
        verb => plan.prewire?.some(r => r.status === 'others' && /\bcontractor\b.*\bcabling\b/i.test(r.evidence)) ? '' : verb)
      // Installing a device at a working outlet is not a new cable pull.
      // Keep every other promise in this sentence subject to review.
      .replace(/\b(?:at|on|using) (?:the |our |your )?(?:verified|tested|working) (?:network |ethernet |data |poe )?(?:drops?|feeds?|lines?)\b/gi, '')
      // “Supply the amplifier and connect the existing left and right
      // speaker wires” offers the amp, not a pull. Remove just the
      // verified connection so any new wiring remains subject to review.
      .replace(
        /\b(?:re)?connect (?:the |your )?existing left and right speaker (?:wires|leads|cables)(?=[,.!]|$| and )/gi,
        (phrase) => (verifiedPair && (' ' + normalizeWords(s) + ' ').includes(' ' + verifiedPair + ' ') ? '' : phrase),
      )
      // "Without running a laptop cable" explains the benefit of a
      // wireless source. Remove only that phrase, never the full sentence.
      .replace(
        /\bwithout (?:having to )?(?:run(?:ning)?|pull(?:ing)?|rout(?:e|ing)) (?:a |an |the |any )?(?:long |new )?(?:laptop|presentation|display|video|audio|microphone) cables?\b/gi,
        '',
      )
      .replace(/\bfor (?:a |the |your )?future\b/gi, 'for')
      // A spare run installed now may serve equipment added later.
      .replace(/\bfuture[- ]use (?=(?:cables?|wire|wiring|drops?|runs?)\b)/gi, 'spare ')
      .replace(/\bin[ -]wall hdmi\b/gi, 'cable')
      .replace(/\b(?:speaker|alarm|network|data) wires?\b/gi, 'wiring');
    return pullPromise.test(work) && !retained.test(work);
  };
  // A real allowance still cannot support a larger explicit count in the generated copy.
  const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const amount = '(\\d+|' + words.slice(1).join('|') + ')';
  const spokenRuns = new RegExp(
    '\\b' +
      amount +
      ' (?:new |dedicated |speaker |alarm |network |data |ethernet )*(?:cables?|wires?|drops?|runs?|home ?runs?)\\b' +
      '(?: (?:to |for |at )?(?:each|every) (?:of )?(?:the )?' +
      amount +
      '\\b)?',
    'gi',
  );
  const count = (s: string) => Number(s) || words.indexOf(s.toLowerCase());
  // A local stereo interconnect can be described across two sentences.
  // Require a single verified retained lead, adjacent ownership evidence
  // and a furniture-only instruction. Any additional cable work keeps its hold.
  const local = plan.prewire?.filter((r) => r.endpoint === 'other');
  const lead = local?.length === 1 ? local[0] : undefined;
  const retainedLead =
    lead?.status === 'reuse' &&
    lead.locations === 1 &&
    lead.cablesPerLocation === 1 &&
    !lead.path &&
    !lead.transition &&
    !lead.cuts &&
    !lead.provisional &&
    ['unknown', 'finished'].includes(lead.access);
  const dressing = (line: string, previous: string) =>
    retainedLead &&
    /^\s*(?:route|run|dress) (?:this|that|the) (?:stereo |audio |rca )?(?:lead|cable|cord) behind (?:the |your )?(?:cabinet|console|shelf|stand)[.!]?\s*$/i.test(
      line,
    ) &&
    /\b(?:your|existing|retained) (?:[a-z-]+ ){0,5}rca (?:lead|cable|cord)[.]$/i.test(previous) &&
    !/\b(?:new|replace|wall|conduit|ceiling|attic|damaged|short|another|second|instead|install|pull|provide|buy)\b/i.test(
      previous,
    );
  const strip = (s: string, maximum: number) =>
    s
      .split(/(?<=[.!?])(?=\s)|(?=\n)/)
      .filter((sentence, i, pieces) => {
        if (!promised(sentence)) return true;
        if (i && dressing(sentence, pieces[i - 1])) return true;
        if (cabinetInterconnect(sentence, i, pieces, plan.lines)) return true;
        if (
          maximum &&
          !Array.from(
            sentence.replace(/\bcat(?:egory)?\s*[- ]?(?:six|6|5)a?\b/gi, 'ethernet').matchAll(spokenRuns),
          ).some((m) => count(m[1]) * (m[2] ? count(m[2]) : 1) > maximum)
        )
          return true;
        ask(unpriced);
        return false;
      })
      .join('')
      .trim();
  if (cable?.newRuns || !manual) {
    plan.scope = strip(plan.scope, cable?.newRuns ?? 0);
    plan.summary = strip(plan.summary, cable?.newRuns ?? 0);
    plan.assumptions = plan.assumptions.map((s) => strip(s, cable?.newRuns ?? 0)).filter(Boolean);
  }
  if (cable?.provisionalRuns) {
    const count = cable.provisionalRuns;
    const label =
      count +
      (count === 1 ? ' cable run is' : ' cable runs are') +
      ' provisional. Verify routes, access and any existing wiring before approval.';
    plan.scope = (limitPrefix + label + '\n\n' + plan.scope).trim();
    const line = plan.labor.find((l) => l.key === 'task-cable');
    if (line) line.note = label;
    return;
  }
  if (cable) return;
  plan.assumptions = plan.assumptions.filter((s) => !s.startsWith('Provisional wiring allowance for '));
  if (manual && [plan.summary, plan.scope, ...plan.assumptions].some(promised))
    ask('Confirm labor coverage for cabling in the existing standalone labor.');
}

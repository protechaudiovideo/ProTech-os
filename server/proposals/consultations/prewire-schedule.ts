import type { PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { excerpts } from './openai-draft';

type Route = Omit<PrewireRoute, 'evidence'> & { evidence?: string; cites?: number[] };
type Requirement = { role: string; state: string; room: string; quantity: number | null; cites: number[] };
type Proof = { raw: string[]; safe: string[]; requirements?: Requirement[] };

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const contains = (s: string, place: string) => (' ' + key(s) + ' ').includes(' ' + place + ' ');
const label = /^([^:]{1,48}):\s*/;
const plain = (s: string) => spokenMeasures(s.replace(label, '').trim());
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)$/i;
const uncertain = /\?|\b(?:maybe|might|could|possibly|optional|tentative|probably|if|unless|per person|man hours?|each (?:tech|guy|person|worker)|payroll|previously|last job|former|example|not|never|don't|won't|by others)\b/i;
const withdrawn = /\b(?:cancel|withdraw|omit|skip|forget|defer|drop the|remove|no longer|scratch that|hold off|leave out|instead|don't (?:do|run|pull)|do not|reuse|by others|(?:electrician|builder|contractor|owner|it) (?:will|to|is going to) (?:run|wire|pull|terminate|finish))\b/i;

function who(lines: string[], i: number) {
  for (; i >= 0; i--) {
    const role = label.exec(lines[i])?.[1];
    if (role) return role;
  }
  return '';
}

// On a recalculation, re-check the recorded statements instead of using
// prices or timing copied into an earlier draft or a recorder summary.
export function recordedProof(text: string): Proof {
  const raw = text.replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/gm, '')
    .split(/\r?\n|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  return { raw, safe: raw.map(s => excerpts(s).length === 1 ? s : '') };
}

function evidenceIndex(r: Route, { safe, requirements }: Proof) {
  if (r.status !== 'new' || r.endpoint !== 'data' || r.locations !== 1 || r.provisional ||
      !r.evidence || !key(r.room) || !r.cablesPerLocation || r.cablesPerLocation < 1 ||
      !Number.isSafeInteger(r.cablesPerLocation)) return -1;
  const hits = safe.flatMap((s, i) => s.includes(r.evidence!) ? [i] : []);
  if (hits.length !== 1) return -1;
  const i = hits[0];
  if (requirements) {
    const matches = requirements.filter(v => v.role === 'dataWire' && key(v.room) === key(r.room));
    if (!r.cites?.includes(i + 1) || r.cites.some(id => !safe[id - 1]) || matches.length !== 1 ||
        matches[0].state !== 'include' || matches[0].quantity !== r.cablesPerLocation ||
        !matches[0].cites.includes(i + 1)) return -1;
  }
  return i;
}

// Each station needs a single physical opening and a directly supported
// cable count. Box quantities, route lengths and product names never count.
function confirmedStation(r: Route, proof: Proof, schedule: number) {
  const { raw, safe } = proof;
  const i = evidenceIndex(r, proof);
  if (i < 0 || (proof.requirements && !r.cites?.includes(schedule + 1))) return false;
  const area = key(r.room);
  const n = r.cablesPerLocation!;
  const statement = plain(safe[i]);
  if (uncertain.test(statement) || withdrawn.test(statement)) return false;
  const named = safe.some((s, j) => Math.abs(i - j) <= 3 && j !== schedule &&
    (!proof.requirements || r.cites?.includes(j + 1)) && contains(s, area) &&
    !/\b(?:other job|skip|optional|maybe|defer|existing wire)\b/i.test(s));
  if (!named) return false;
  const count = /\b(?:pull|run|fish) (\d+) together\b|\b(\d+) (?:jacks? together|next to each other|side by side|(?:here |there )?(?:at|on|in) (?:this |that |the )?(?:1|single) (?:pole|plate|box|opening|post|location))\b/.exec(statement);
  if (count && Number(count[1] ?? count[2]) === n) return i < schedule;
  // A callback can remove an extra cable while retaining the first.
  // It must name that station and the installer must repeat the new count.
  if (i <= schedule || !contains(safe[i - 1], area) || seller.test(who(raw, i)) ||
      !/\b(?:shot down|declined|remove|cancel|drop|skip)\b.*\b(?:extra|additional|second)\b/i.test(safe[i - 1]) ||
      !new RegExp('^' + n + ' (?:there|at that one)\\b').test(statement) ||
      !/\b(?:leave|keep) the rest\b/.test(statement)) return false;
  return safe.some((s, j) => j > i && j <= i + 3 && seller.test(who(raw, j)) &&
    (!proof.requirements || r.cites?.includes(j + 1)) &&
    new RegExp('^' + n + ' (?:there|at that one)\\b').test(plain(s)) && !uncertain.test(s));
}

// Match duration clauses by the actual destination rather than relying on
// the reader's order. A shorthand number can only repeat a stated minute
// value in the same schedule. It never inherits a unit from a cable length.
function firstPulls(rooms: string[], sentence: string) {
  const names = rooms.map(key);
  if (new Set(names).size !== rooms.length) return;
  const order = names.map(name => {
    const matches = [...sentence.matchAll(new RegExp('\\b' + name + '\\b', 'g'))];
    return { name, i: matches.length === 1 ? matches[0].index! : -1 };
  }).sort((a, b) => a.i - b.i);
  if (order[0].i < 0) return;
  const minutes = new Map<string, number>();
  const explicit = new Set<number>();
  for (const [j, { name, i }] of order.entries()) {
    const clause = sentence.slice(i + name.length, order[j + 1]?.i)
      .replace(/^[,: –-]+/, '').replace(/[., ]+$/, '').replace(/\ban hour\b/g, '1 hour');
    const time = /^(?:(?:give us|allow|takes?|budget|gets?|is) )?(\d+)(?: (minutes?|mins?|hours?|hrs?))?(?:,? (?:and |via |through |to |at |for )[a-z -]*)?$/.exec(clause);
    if (!time) return;
    const n = Number(time[1]);
    if (!time[2] && !explicit.has(n)) return;
    if (time[2]?.startsWith('m')) explicit.add(n);
    minutes.set(name, time[2]?.startsWith('h') ? n * 60 : n);
  }
  return minutes;
}

// The same proof is checked during extraction and again when pricing a
// saved plan. No partial schedule, accessory load or crew headcount is
// converted into a routing budget.
export function pullSchedule(routes: Route[], proof: Proof) {
  const { safe, raw } = proof;
  if (routes.length < 2 || routes.some(r => r.status !== 'new' || r.endpoint !== 'data' || r.cuts || r.transition)) return;
  const starts = safe.flatMap((s, i) =>
    /\bfirst (?:wire|cable|run|pull) (?:at|to|for)\b/i.test(s) ? [i] : []);
  if (starts.length !== 1) return;
  const i = starts[0];
  if (!seller.test(who(raw, i)) || !routes.every(r => confirmedStation(r, proof, i))) return;
  const start = Math.min(...routes.map((r) => evidenceIndex(r, proof)));
  if (!safe.slice(start, i + 1).some(s =>
    /\b(?:cat(?:egory)?[ -]?[5-8]a?|ethernet|data (?:cable|wire|drop)s?)\b/i.test(plain(s)))) return;
  const first = firstPulls(routes.map(r => r.room), plain(safe[i]));
  if (!first) return;
  let total = false, separate = false, ends = false, tests = false, extra = 0;
  for (let j = i; j < Math.min(i + 8, safe.length); j++) {
    if (j > i && label.test(raw[j])) break;
    const s = plain(safe[j]);
    if (!s || uncertain.test(s) || withdrawn.test(s) ||
        /\b(?:no|without|excluding|except|not included|each tech|per worker|minimum|tentative|approximately|about|plus labor)\b/.test(s)) return;
    const group = /\b(\d+) (?:separate|independent|different) (?:pulls|paths|routes|ways)\b/.exec(s);
    if (group) separate = Number(group[1]) === routes.length;
    if (/\b(?:includes?|including|covers?)\b/.test(s) && /\b(?:ends|terminations?)\b/.test(s) &&
        /\b(?:labels?|labeling|numbering|marking)\b/.test(s)) ends = true;
    if (/\btest\w*\b/.test(s)) tests = true;
    const increment = /\b(?:other|extra|additional) (?:wires?|cables?|runs?) (?:on|in|along) the same (?:pull|path|route) (?:are|is|take|takes|add) (?:a )?(quarter hour|half (?:an )?hour|\d+ minutes?) (?:each|apiece)\b/.exec(s);
    if (increment) {
      if (extra) return;
      extra = increment[1].startsWith('quarter') ? 15 : increment[1].startsWith('half') ? 30 : parseInt(increment[1], 10);
    }
    if (/\b(?:total|whole|entire) (?:wiring|cabling|wire pull) (?:time|labor)\b/.test(s) &&
        /\b(?:crew|team|together)\b/.test(s)) {
      total = true;
      break;
    }
  }
  if (!total || !separate || !ends || !tests || !extra) return;
  // Check every later change, including uncited speech. A revised quantity
  // only replaces the original station when its new evidence is that callback.
  for (let j = start; j < raw.length; j++) {
    const s = plain(raw[j]);
    if (/\b(?:shot down|declined|remove|cancel|drop|skip)\b.*\b(?:extra|additional|second)\b/i.test(s)) {
      if (j <= i || !routes.some(r => contains(s, key(r.room)) && safe[j + 1]?.includes(r.evidence!))) return;
      continue;
    }
    if (withdrawn.test(s) || /\b(?:correction|make (?:that|it)|change (?:the|those) (?:times?|counts?)|instead of|no new (?:wiring|cables?))\b/.test(s)) return;
    if (j > i && /\b(?:add|reduce|change|revised|increase|now need|bump|double)\b/.test(s) &&
        /\b(?:wires?|jacks?|cables?|drops?|times?|hours?|minutes?|pulls?|\d+)\b/.test(s) &&
        !/\bwon't change (?:our|the) order\b/.test(s)) return;
  }
  const additional = routes.reduce((n, r) => n + r.cablesPerLocation! - 1, 0);
  return { first, additional, extra, firstMinutes: [...first.values()].reduce((a, b) => a + b, 0) };
}

// A finished-wall pull and the return to a single two-port plate can be
// agreed during the walk, with the final pair count supplied in a callback.
// Neither an existing pair of ports nor a photo of finished walls is proof.
export function splitPair(r: Route, proof: Proof) {
  if (r.cablesPerLocation !== 2 || !r.cuts || !r.transition || r.access !== 'finished') return false;
  const { raw, safe } = proof;
  const at = evidenceIndex(r, proof);
  if (at < 1 || !who(raw, at) || seller.test(who(raw, at))) return false;
  const cited = (i: number) => !!safe[i] && (!proof.requirements || r.cites?.includes(i + 1));
  if (!cited(at - 1) || who(raw, at - 1) !== who(raw, at) ||
      !/^(?:definitely |confirm(?:ed)? |only |just )?2 (?:cat ?6 |network |data )?(?:wires|runs|cables|lines)[.!]?$/.test(plain(safe[at - 1])) ||
      !/^2 (?:side by side|next to each other|together) (?:at|by|behind|in|under|on) (?:the |my |one )?(?:desk|plate|wall|opening|console|counter)\b/.test(plain(safe[at])))
    return false;
  const nearby = safe.slice(Math.max(0, at - 40), at);
  // The passage, both cuts and the two visits must all be for this one
  // interior route. A tentative access suggestion alone cannot authorize it.
  if (!nearby.some(s => /\b(?:drywall|plaster)\b/i.test(s))) return false;
  const installer = (i: number) => cited(i) && seller.test(who(raw, i));
  const promise = safe.findIndex((s, i) => i > at && i <= at + 5 && installer(i) &&
    /\bwe(?:'ll| will) (?:get|supply|bring|provide) (?:the )?(?:cat ?6 |network |data )?(?:cable|wire)\b/.test(plain(s)) &&
    /\b(?:both|2) jacks and (?:the |a )?plate\b/.test(plain(s)) &&
    /\b(?:take care of|make|do|handle) (?:those|the|both) (?:access )?(?:cuts|openings)\b/.test(plain(s)) &&
    /\btest\w*\b/.test(plain(s)) && !uncertain.test(s));
  if (promise < 0) return false;
  const start = Math.max(0, at - 40);
  const typed = (re: RegExp) => safe.some((s, j) =>
    j >= start && j < at && installer(j) && !uncertain.test(s) && re.test(plain(s)));
  if (!typed(/\b(?:through (?:a |the )?(?:whole )?(?:other|another) floor|through (?:a |the )?floor|between floors)\b/) ||
      !typed(/\bcat ?6\b.*\b(?:first|another|extra|both)\b/)) return false;
  const finish = safe.findIndex((s, i) => i >= start && i < at && installer(i) && !uncertain.test(s) &&
    /\bwe(?:'ll| will) (?:come back|return) once\b/.test(plain(s)) &&
    /\bplate\b.*\b(?:finish|terminate)\b.*\b(?:panel|ends)\b.*\btest\b/.test(plain(s)));
  if (finish < 0) return false;
  const visit = Math.max(start, finish - 5);
  const preparation = safe.slice(visit, finish);
  if (!preparation.some((s, j) => installer(visit + j) && !uncertain.test(s) &&
        /\b(?:us|we|we'll)\b.*\b2 (?:access )?(?:openings|cuts)\b.*\b(?:fish|pull)\w*\b/.test(plain(s))) ||
      !preparation.some((s, j) => installer(visit + j) && !uncertain.test(s) &&
        /\b(?:wire|cable)\b.*\bpanel\b.*\bsame (?:spot|location|point|opening)\b.*\b(?:protect\w*|mark)\b/.test(plain(s))) ||
      !preparation.some(s => /\b(?:close (?:that|it) up|repair|patch)\b.*\b(?:paint|floor|finish)\w*\b/.test(plain(s))))
    return false;
  return !raw.slice(visit).some((s) => {
    const line = plain(s).replace(/^(?:cancel|skip|omit) (?:the )?(?:third|3rd) (?:1|line|cable|wire)\b/, '');
    return withdrawn.test(line) ||
      /\b(?:no (?:wiring|cuts|cables|return|openings|jacks)|only 1|make (?:it|that)|same visit|same day|leave (?:it|that) off|do it ourselves|another drop|(?:add|include) (?:the |a )?third|don't (?:come back|return|cut)|(?:won't|not) (?:return|coming back|cutting|finishing))\b/.test(line);
  });
}

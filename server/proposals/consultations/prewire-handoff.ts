import type { PrewireRoute } from '@shared/schema/consultations';

const speaker = /^[\w'’ -]{1,32}:\s*/;
const plain = (s: string) => s.trim().replace(speaker, '').replace(/’/g, "'").toLowerCase();
const trade = /^(?:my|our|their|the|your) (?:(?:network|computer|it|cabling|wiring|low[ -]voltage) (?:contractor|installer|company|guy|team|people)|electrician|contractor)\b/;
const assigned = /^(?:'s| is| are|'re| will| is going to) (?:also )?(?:do(?:ing)?|handl(?:e|ing)|pull(?:ing)?|run(?:ning)?|tak(?:e|ing) care of) all (?:of )?(?:the )?(?:(?:data|network|ethernet|cat ?6) )?(?:cable runs|runs|drops|cabling|wiring)(?:,? including (?:the )?(?:ones |runs )?(?:outside|outdoors|inside and out))?[.!]?$/;
const noPulls = /^no (?:new|additional) (?:network |data |ethernet |cable )*(?:pulls|runs|wiring|cabling|drops)(?:,? please)?[.!]?$/;
const disputed = /\b(?:failed|didn't pass|did not pass|doesn't work|damaged|broken|not (?:working|usable|tested|ready)|unusable|too short|not enough|dead (?:drop|cable|jack)|(?:drop|cable|jack) is bad|no longer|didn't reach|won't reach|was wrong|not sure|scratch that|never mind|take that back|cancel that|ignore that)\b/;
const additional = /\b(?:pull|run|fish|replace|reroute|repair|extend|add|install|re-?terminate)\b.{0,40}\b(?:cat ?[56]a?|ethernet|wiring|cabling|cables?|drops?|runs?|wires?|jacks?|lines?)\b/;

// A site-wide assignment prevents inferred AP/camera pulls. It never creates
// quantities, authorizes trim work or retires a separately ordered route.
export function networkHandoff(sentences: string[]) {
  const text = sentences.map(plain);
  // A broad reassignment or an exception must not settle an earlier
  // network statement. Separate, directly ordered pulls are priced as usual.
  const revised = /\b(?:(?:protech|our crew|you|we) (?:will |should |are )?(?:pull|run|install|handl|do)\w* all (?:the )?(?:network |data |cable )?(?:runs|wiring|drops|cabling)|except (?:the |those |our )?(?:camera|ap|access point|network|outdoor|outside|indoor))\b/;
  const tested = text.some(s => !/\?|\b(?:not|never|maybe|if|unless|might|some|only|except)\b/.test(s) &&
    /\b(?:tested (?:network |data )?(?:jacks|drops)|(?:drops|jacks) (?:our |the )?(?:electrician|contractor|installer) tested)\b/.test(s));
  let uncertain = false;
  for (let index = text.length - 1; index >= 0; --index) {
    const s = text[index];
    // A failed test means review, never a billable replacement by default.
    uncertain ||= disputed.test(s);
    if (revised.test(s) || /\b(?:they|he|she|the contractor) (?:can't|cannot|won't|will not|isn't|aren't)\b/.test(s)) return;
    if (tested && noPulls.test(s)) return { status: uncertain ? 'unknown' as const : 'reuse' as const, index };
    const direct = trade.exec(s);
    const finishOnly = direct && /\b(?:putting in|installing|terminating) all (?:the )?(?:keystones|jacks|drops|cables)\b/.test(s) &&
        /\btesting (?:the )?(?:lines|cables|drops)\b.*\b(?:each|every) (?:device|endpoint)[.!]?$/.test(s) &&
        !/\?|\b(?:if|not|maybe|might|could|unless|except)\b/.test(s);
    const subject = direct ?? /^(?:he|she|they)\b/.exec(s);
    if (!subject || (!finishOnly && !assigned.test(s.slice(subject[0].length)))) continue;
    // A pronoun must point to the named trade in this same uninterrupted turn.
    const before = sentences.slice(Math.max(0, index - 3), index);
    const owner = before.findLastIndex(line => trade.test(plain(line)));
    if (!direct && (owner < 0 || speaker.test(sentences[index]) ||
        before.slice(owner + 1).some(line => !line || speaker.test(line) || /\b(?:installer|protech|builder|contractor|electrician|crew)\b/i.test(line)))) continue;
    const actor = direct ? index : index - before.length + owner;
    const voice = sentences.slice(0, actor + 1).findLast(line => !line || speaker.test(line));
    // “Our installer” inside a seller's turn can be a ProTech subcontractor.
    const seller = /^(?:pro ?tech|installer|ben|consultant|technician|integrator):/i.test(voice ?? '');
    if (seller ? /^(?:our|my) /.test(text[actor]) : /^your /.test(text[actor])) continue;
    if (finishOnly) return { status: 'unknown' as const, index };
    const statement = text.slice(actor, index + 1).join(' ');
    if (!/\b(?:network|data|ethernet|cat ?6|computer|it (?:contractor|installer|team)|patch panel|uplinks?|cabling)\b/.test(statement)) continue;
    return { status: uncertain ? 'unknown' as const : 'others' as const, index };
  }
}

// Only use original, cited, unambiguous evidence to recover responsibility.
// Do not derive any time or cable counts from these observations.
export function inPlace(
  row: PrewireRoute & { cites?: number[] }, source: string, at: number,
  safe: string[], raw: string[], handoff: ReturnType<typeof networkHandoff>,
) {
  if (!row.cites?.includes(at + 1) || row.provisional || row.cuts || row.transition ||
      !['unknown','finished'].includes(row.access) || !['reuse','others'].includes(row.status)) return false;
  const s = plain(source);
  const proof = row.cites.map(n => plain(safe[n-1]));
  if (raw.slice(at).some((line, i) => {
    const words = plain(line);
    return disputed.test(words) || (i + at !== handoff?.index &&
      (additional.test(words) || /\b(?:do not|don't|never|cannot|can't|won't) (?:use|reuse|keep)\b/.test(words)));
  })) return false;
  if (handoff && row.status === handoff.status && row.cites.includes(handoff.index + 1) &&
      ['camera','ap','data'].includes(row.endpoint)) {
    if (handoff.status === 'others') return true;
    const observed = /\b(?:tested (?:network |data )?(?:jacks|drops)|(?:drops|jacks) .{0,25}tested|(?:there's|there is) (?:a |one )?(?:data )?cable)\b/;
    return !/\?|\b(?:if|could|maybe|unless|not|never|might|no)\b/.test(s) &&
      (observed.test(s) || (/\b(?:checked|tested)\b/.test(s) && proof.some(p => observed.test(p) && !p.includes('?'))) ||
        (/^(?:yes|yeah|right)\b.*\b(?:both|each)\b/.test(s) && /\b(?:data|network) cables\b.*\?/.test(plain(safe[at-1] ?? ''))));
  }
  if (/\?|\b(?:if|unless|except|maybe|might|could|would|unsure|not|never|can't|don't|won't|previous|other job)\b/.test(s)) return false;
  if (row.status === 'others') {
    if (row.endpoint === 'camera' && /\b(?:video |network )?contractor is (?:handling|taking care of)\b.{0,70}\bcabling\b/.test(s)) return true;
    if (row.endpoint === 'other' && /\belectrician\b.*\bhandle all (?:the )?(?:mains|line[ -]voltage) connections\b/.test(s))
      return proof.some(p => /^(?:yes|right|correct)\b/.test(p));
    // Bringing a device with its own cord says nothing about installing
    // a building route. Do not turn this into a promise of work by others.
    if (row.endpoint === 'display' && /^(?:we're|we are|i'm|i am) bringing\b.*\bits (?:own )?hdmi (?:lead|cord)[.!]?$/.test(s) &&
        !proof.some(p => /\b(?:through|in[ -]wall|pull|fish|conduit|chase)\b/.test(p))) return 'local';
    return false;
  }
  if (row.endpoint === 'display' && /\bhdmi\b.*\bfrom\b.*\bto\b.*\bwas tested\b/.test(s)) return true;
  if (['display','data'].includes(row.endpoint) &&
      /\b(?:use (?:the |that )?(?:spare |live )?network (?:port|jack)|(?:live|working) network (?:jack|port|cables?))\b/.test(s)) return true;
  if (row.endpoint === 'data' && /^(?:i've got|i have|we have|we've got) (?:the |a )?network cord[.!]?$/.test(s))
    return proof.some(p => /\b(?:next to|beside) (?:the |our )?router\b/.test(p));
  if (row.endpoint === 'ap' && row.locations === 1 && row.cablesPerLocation === 1 &&
      /\btested (?:the|that) cable\b/.test(s) && /\b(?:powered|poe) port\b/.test(s) &&
      proof.some(p => /\b(?:a|one|1) (?:powered|poe) (?:network |data )?drop\b/.test(p) && !p.includes('?'))) return 'single';
  if (row.endpoint !== 'speaker' && row.endpoint !== 'other') return false;
  if (/\b(?:speaker lines|volume control cable)\b.*\blabel(?:l)?ed in (?:the |our )?cabinets?\b/.test(s))
    return proof.some(p => /\b(?:we|i) have all (?:the )?wiring\b/.test(p));
  if (row.endpoint !== 'speaker') return false;
  if (/^(?:just|only) (?:the )?power cords? to (?:the )?outlets?[.!]?$/.test(s))
    return proof.some(p => /\b(?:fish|pull|run) speaker wire\b.*\?/.test(p)) && 'local';
  if (/\buse (?:the )?speaker (?:wires|cables) (?:the |our |your )?(?:builder|installer|electrician) left\b/.test(s)) return true;
  if (/\b(?:all .{0,24}speaker (?:wires|lines|cables)|(?:lower|ceiling) runs)\b.*\b(?:checked out|passed|tested good)\b/.test(s))
    return proof.some(p => /\b(?:use|reuse)\b.*\b(?:existing wiring|speaker (?:leads|wires|cables))\b/.test(p));
  if (/\bcap (?:off )?the (?:other|spare|unused) (?:\w+ )?(?:wires|cables)\b/.test(s) &&
      /\bleave (?:them|those)\b/.test(s) && /\b(?:speaker wire|speaker cable)\b/i.test(safe[at-1] ?? '')) return 'local';
  if (/\b(?:wire tails|builder left a speaker cable)\b/.test(s))
    return proof.some(p => /\b(?:both|all) .{0,15}speaker (?:wires|lines) come\b.*\bback to\b/.test(p));
  if (/\b(?:all (?:the )?speaker lines come into|one for (?:the )?.{0,24}soundbar)\b/.test(s))
    return proof.some(p => /\buse the cables (?:that are )?here\b/.test(p)) &&
      proof.some(p => /^(?:yes|right|correct)\b.*\b(?:have|got) all\b/.test(p));
  return false;
}

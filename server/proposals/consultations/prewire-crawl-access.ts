import type { PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';

const speaker = /^([^:]{1,40}):\s*/;
const installer = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|technician|estimator|integrator)$/i;
const client = /^(?:client|owner|homeowner|customer|manager|buyer|resident)$/i;
const crawl = /\bcrawl[ -]?space\b/;
const words = (s: string) => spokenMeasures(s).replace(/\btelevision\b/g,'tv').replace(/[^a-z0-9]+/g, ' ').trim();
const mentions = (s: string, target: string) => (' ' + words(s) + ' ').includes(' ' + target + ' ');
const uncertain = /\?|\b(?:maybe|possibly|probably|if|unless|might|would|could|later|eventually|not|no|never|don't|won't|can't|cannot|instead|either|or|tentative|optional|example|think|guess|perhaps|should be)\b/;
const house = /\b(?:last|different|other|another|previous|old) (?:job|house|property|project|building|site|home)\b/;
const reversal = /\b(?:never mind|scratch that|cancel\w*|skip|omit|defer\w*|hold off|forget|change (?:it|that|the)|make (?:that|it)|instead|don't|do not|won't|can't|cannot|no longer|not (?:now|possible|accessible|usable)|by others|take over|blocked|closed off|inaccessible|locked|flooded|sealed|too tight|no access)\b/;
const under = /\b(?:from |in |through )?(?:underneath|below|under the floor)\b/;

// A crawl space elsewhere on the property cannot choose an access
// tier. Check the route to the hatch, the specific destination and the
// installer's recap independently. This only refines a confirmed pull.
export function confirmedCrawlSpace(
  row: PrewireRoute & { cites?: number[] },
  safe: string[],
  raw: string[],
): boolean {
  const { cites, locations, cablesPerLocation: count } = row;
  if (!cites?.length || !cites.every(id => !!safe[id-1]) || safe.length !== raw.length ||
      row.status !== 'new' || !['data', 'display'].includes(row.endpoint) || row.provisional ||
      locations !== 1 || !count || ![2,3,4].includes(count) || row.cuts || row.transition ||
      !['unknown','basement'].includes(row.access) || !row.evidence) return false;
  const destination = /^(.+) (cabinet|console|desk|workstation|counter|credenza)$/.exec(words(row.room));
  if (!destination || /^(?:the|this|that|room|wall|here|there)$/.test(destination[1])) return false;
  const [, room, station] = destination;
  let voice = '';
  const turns = raw.map((line,i) => {
    // Redacted lines can contradict a claim but cannot provide positive
    // words or recover a speaker identity for a later unlabeled statement.
    const visible = safe[i] === line ? line : '';
    voice = visible ? speaker.exec(visible)?.[1] ?? voice : '';
    const text = spokenMeasures(visible.replace(speaker,'')).replace(/\bwhere you won't see it[.!]?$/,'');
    return { i, text, cited:cites.includes(i+1), seller:installer.test(voice), owner:client.test(voice) };
  });
  const hits = turns.filter(t => safe[t.i].includes(row.evidence));
  if (hits.length !== 1 || !hits[0].cited) return false;
  const pull = hits[0];
  const data = /\b(?:we|i)(?:'d|'ll| will) (?:run|pull|fish) (\d+) (?:separate |new |dedicated )*(?:cat ?[56]a?|ethernet|network|data) (?:lines|cables|runs|drops)\b/;
  const qty = data.exec(pull.text);
  const ports = ['','','double','triple','quad'][count];
  if (!pull.seller || uncertain.test(pull.text) || Number(qty?.[1]) !== count ||
      !data.test(spokenMeasures(row.evidence)) || !mentions(pull.text,ports)) return false;
  // The first route may serve a different floor. A single unambiguous
  // crawl-space route and an accessible hatch must be established first.
  const below = turns.filter(t => t.cited && t.owner && crawl.test(t.text) && !uncertain.test(t.text) &&
    /\b(?:goes|runs|leads|opens|drops|ends)\b.*\b(?:to|into|in|at)\b/.test(t.text));
  if (below.length !== 1 || turns.filter(t => crawl.test(t.text) && /\b(?:goes|leads|runs|opens|drops|ends)\b/.test(t.text)).length !== 1)
    return false;
  const path = below[0], hatch = turns[path.i+1];
  if (path.i >= pull.i || pull.i - path.i > 16 || !hatch?.owner || uncertain.test(hatch.text) ||
      !/\b(?:we|i) (?:can|will) (?:open|unlock) (?:the |that |this )?(?:access |crawl[ -]?space )?hatch\b/.test(hatch.text)) return false;
  if (!/\b(?:conduit|pipe|chase)\b/.test(path.text) && !(
      /\b(?:other|second) 1\b/.test(path.text) && turns.slice(Math.max(0,path.i-5), path.i).some(t =>
        t.seller && /\b2 (?:empty |open )?(?:pipes|chases|conduits)\b/.test(t.text)))) return false;
  const atRoom = turns.slice(hatch.i+1,pull.i).find(t => t.cited && t.seller &&
    mentions(t.text,room) && /\b(?:look|see|check|inspect|wall)\b/.test(t.text) && !uncertain.test(t.text));
  const outlet = atRoom && turns.slice(atRoom.i+1,pull.i).find(t => t.cited && t.owner &&
    mentions(t.text,station) && /\b(?:plate|outlet|jack)\b/.test(t.text) && !uncertain.test(t.text));
  const entry = turns[pull.i-1];
  if (!atRoom || !outlet || !entry?.seller || !entry.cited || entry.i <= outlet.i || uncertain.test(entry.text) ||
      /\b(?:another|other|different|instead|elsewhere)\b/.test(outlet.text) ||
      !/\b(?:come|bring|fish|pull|run) (?:it |them )?up\b/.test(entry.text) || !under.test(entry.text)) return false;
  const recap = turns.slice(pull.i+1).filter(t => t.cited && t.seller && !uncertain.test(t.text) &&
    /\b(?:we|i)(?:'ll| will)\b/.test(t.text) && under.test(t.text) &&
    new RegExp('\\b(?:get|run|pull|fish|bring) (?:the |those |all )?' + count + '\\b').test(t.text));
  if (recap.length !== 1) return false;
  return !raw.some((line,i) => {
    const text = spokenMeasures(line.replace(speaker,'')).replace(/\bwhere you won't see it[.!]?$/,'');
    if (house.test(text) || (i >= path.i && reversal.test(text))) return true;
    if (i > path.i && /\b(?:basement|cellar|slab|second crawl[ -]?space)\b/.test(text)) return true;
    if (i > atRoom.i && i < entry.i && i !== outlet.i &&
        /\b(?:another|different|other|room|cabinet|desk|plate|jack)\b/.test(text)) return true;
    if (i >= path.i && /\b(?:only serves?|doesn't reach|doesn't go|wrong hatch|no way|no path|no route|not enough room)\b/.test(text)) return true;
    if (i > pull.i && (/\b(?:electrician|builder|contractor|homeowner|client|owner)\b.*\b(?:run|wire|pull|handle|install)\b/.test(text) ||
        (!turns[i].seller && /\b(?:i|we)(?:'ll| will) (?:run|pull|feed|fish)\b/.test(text)))) return true;
    return i > pull.i && /\b(?:these|those|that|the) (?:lines|runs|cables|double|triple|quad)\b/.test(text) &&
      /\b(?:above|attic|new route|later|next year|might|maybe|rather than)\b/.test(text);
  });
}

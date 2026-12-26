import type { PrewireRoute } from '@shared/schema/consultations';

type Route = Omit<PrewireRoute, 'evidence'> & { evidence?: string };
const wallOpening = /\b(?:(?:(?:have to|need to|will) open |open(?:ing)? (?:up (?:the |a |these |those )?|(?:the |a |these |those )))(?:finished |existing )?(?:walls?|ceilings?|drywall|plaster)|cut(?:ting)? (?:an? |the )?(?:access )?(?:holes?|openings?) (?:in|into|through) (?:the |a )?(?:walls?|ceilings?|drywall|plaster))\b/i;
const hardWall = /\b(?:through|drill(?:ing)?|penetrat(?:e|ing)|cut(?:ting)?(?: into)?|bore|open(?:ing)? up) (?:the |a |this |that |existing |finished |exterior |old ){0,3}(stucco|plaster[ -](?:(?:and|&)[ -])?lath|lath[ -](?:(?:and|&)[ -])?plaster)\b/i;
const rejected = /\?|\b(?:if|unless|may|might|maybe|possibly|would|could|example|usually|typically|optional|future|later|already|instead|other job|last job|old house|don't|won't|can't|not|no|never|avoid|without|skip|cancel|omit|reuse|spare|existing (?:hole|sleeve|opening|conduit)|by others|electrician|builder|contractor|homeowner|client|owner|customer)\b/i;
const wire = /\b(?:cat ?[56][ae]?|ethernet|data|network|cables?|wir(?:e|ing)|pulls?|drops?|runs?|access points?|aps?|cameras?)\b/i;
const norm = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

// A material mentioned in a walkthrough isn't a penetration. Require the
// actual work in the recorded route or a uniquely identified destination.
// Don't propagate an exterior hole to every indoor drop in the house.
export function surfaceAccess(routes: Route[], transcript: string) {
  const names = routes.map(r => norm(r.room)).filter(s => s.length >= 3);
  const statements = transcript.split(/\r?\n|(?<=[.!?;])\s+/).map(norm).filter(s =>
    /\b(?:stucco|plaster|lath|open|opening|walls?|cut|drill|penetration)\b/.test(s)).map(s => {
    const words = ' ' + s.replace(/[^a-z0-9]/g, ' ') + ' ';
    const named = names.filter(n => words.includes(' ' + n + ' '));
    return { s, named };
  });
  return (r: Route) => {
    if (r.status !== 'new' || !statements.length) return;
    const area = norm(r.room);
    const unique = area && names.filter(n => n === area).length === 1;
    const evidence = norm(r.evidence ?? '');
    let result: 'stucco' | 'plaster and lath' | 'wall opening' | undefined;
    for (const { s, named } of statements) {
      if (named.some(n => n !== area)) continue;
      if (result && /\b(?:no|not|won't|don't|avoid|without|skip|cancel|instead|no longer|no need|by others)\b/.test(s)) return;
      const quoted = evidence.length >= 10 && (s.includes(evidence) || evidence.includes(s));
      if (!quoted && !(unique && named.includes(area))) continue;
      if (rejected.test(s) || !wire.test(s) || !/\b(?:run|pull|drill|cut|fish|open|bore|penetrate|route|prewire|running|pulling|drilling|cutting|fishing|opening|routing)\b/.test(s)) continue;
      if ((r.locations ?? 0) > 1 && !r.path && !/\b(?:each|every|all)\b/.test(s)) continue;
      const hard = hardWall.exec(s);
      if (hard) result = hard[1] === 'stucco' ? 'stucco' : 'plaster and lath';
      else if (wallOpening.test(s)) result ??= 'wall opening';
    }
    return result;
  };
}

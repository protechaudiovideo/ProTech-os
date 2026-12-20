import type { DraftPlan } from '@shared/schema/consultations';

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

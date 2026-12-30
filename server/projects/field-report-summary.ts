// Extractive fallback when the optional paid formatter is off. Rank sentences
// within each topic by how closely they relate to other statements. Always
// return source phrases, never generate quantities, owners or completion.
import type { FieldReportSection, FieldReportSections } from '@shared/projects/field-reports';
import { safeFieldTranscript } from './field-report-ai';

const classes: [FieldReportSection, RegExp][] = [
  ['goals', /\b(?:goal|plan was|supposed to|came to|intended to|aim was)\b/i],
  ['changes', /\b(?:requested|client wants|customer wants|asked (?:us |for )|change order|scope|approved|instead of|add-on)\b/i],
  ['parts', /\b(?:need(?:ed)? (?:to (?:order|bring|buy|pick up)|parts|another|an? |two |three |\d+ )|parts? (?:needed|to order)|backorder|on order|out of stock|bring (?:an? |the |\d+ )|order (?:an? |the |\d+ ))/i],
  ['left', /\b(?:left to|still need|need to|to do|have to|has to|next (?:time|visit|step)|tomorrow|come back|go back|return to|follow up|remaining|not (?:done|finished|installed|complete)|waiting (?:on|for)|pending|didn.t (?:get to|finish)|will (?:install|return|test|confirm|check))\b/i],
  ['didntGoWell', /\b(?:trouble|issue|problem|difficult|failed|failure|broken|damaged|couldn.t|could not|can.t|cannot|unable|intermittent|doesn.t|not working|didn.t|blocked|conflict|missing|drops? out|no signal|won.t)\b/i],
  ['wentWell', /\b(?:smoothly|easy|seamless|went (?:really )?well|worked (?:great|well|perfectly)|helped|happy|pleased|went great)\b/i],
  ['done', /\b(?:installed|completed|tested|commissioned|terminated|drilled|mounted|adjusted|relocated|connected|passed|ran|configured|programmed|pulled|labeled|labelled|set up|finished|fixed|repaired|resolved|replaced|wired|routed|calibrated|verified|documented|marked|measured|updated|removed|moved|delivered|trained|checked|cleaned|photographed|hung|patched|paired|reset|rebooted|cut in|set the)\b/i],
  ['notes', /\b(?:note|rememb\w+|important|located|stored|closet|rack|panel|inside|behind|above|under|location|left (?:the|in|on|at)|agreed|decided|confirmed|discussed|technician|electrician|carpenter|contact|keep|leave|requires|avoid|make sure|do not|warning)\b/i],
];
const common = /^(?:the|and|that|this|then|with|from|for|was|had|got|have|there|just|were|should|today|about|also|our|they|but|what|into|did|all|very|really|are|going|some|these)$/;
const words = (s:string) => new Set((s.toLowerCase().match(/[a-z0-9-]+/g) ?? []).filter(t => !common.test(t) && (t.length>2 || /\d/.test(t))));
function similarity(a:Set<string>,b:Set<string>) {
  let shared=0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (Math.sqrt(a.size*b.size) || 1);
}

export function summarizeFieldWork(transcript:string) {
  const groups = new Map<FieldReportSection, { text:string; tokens:Set<string>; index:number; score:number }[]>();
  const result:FieldReportSections = {};
  const sentences = safeFieldTranscript(transcript).split(/\n|;\s+|,?\s+(?:and |but )(?=(?:we |I )?(?:still need|need to|couldn.t|have to|didn.t|tomorrow|the client|next time)\b)/i);
  let candidates = 0;
  for (const sentence of sentences) {
    const text=sentence.replace(/^(?:(?:um+|uh+|well|so|yeah|okay|anyway|you know|basically|alright|and then)[, ]+)+/i,'').trim();
    if (candidates>=400) break;
    if (text.length<5 || text.length>420 || /\?$/.test(text)) continue;
    let section=classes.find(([,pattern])=>pattern.test(text))?.[0];
    if (!section) continue;
    if (section==='done' && /\b(?:not|no|never|probably|maybe|may|might|will|should|could|waiting|would|unsure|plan|planned|hasn.t|wasn.t|weren.t|haven.t|isn.t|aren.t)\b/i.test(text)) section='notes';
    const tokens=words(text);
    const group=groups.get(section) ?? [];
    if (!tokens.size || group.some(o=>o.text.toLowerCase()===text.toLowerCase())) continue;
    const score=Number(/\d|\b(?:must|before|safety|never|urgent)\b/i.test(text)) + Math.min(tokens.size,9)/10;
    group.push({text,tokens,index:candidates++,score});
    groups.set(section,group);
  }
  let kept=0;
  for (const [section,group] of groups) {
    for (const unit of group)
      unit.score+=group.reduce((n,b)=>n+similarity(unit.tokens,b.tokens),0)/group.length;
    const selected=group.sort((a,b)=>b.score-a.score).slice(0,section==='done'||section==='left'?7:4);
    result[section]=selected.sort((a,b)=>a.index-b.index).map(row=>row.text);
    kept+=selected.length;
  }
  return {sections:result, kept};
}

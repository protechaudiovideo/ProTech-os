import { workType, type WorkType } from '@shared/timeclock/work-type';
import { getPayrollDateKey } from '@shared/timeclock/payroll-period';
import type { TimeEntry } from '@shared/schema/timeclock';

type Entry = Pick<TimeEntry, 'clockInTime' | 'clockOutTime' | 'userId' | 'locationType' | 'projectId' | 'notes'>;

// A note can describe one task within a longer shift. Even an exact match
// remains a suggestion unless someone explicitly tags the work block.
const cues: [WorkType, RegExp][] = [
  ['programming', /\b(?:re)?program(?:med|ming)\b/i],
  ['prewire', /\b(?:pre[- ]?wir(?:e|ed|ing)|rough[- ]?in|pull(?:ed|ing)? (?:cables?|wire))\b/i],
  ['installation', /\binstall(?:ed|ing|ation)\b/i],
  ['training', /\b(?:trained|training|walked (?:the )?(?:customer|client) through)\b/i],
  ['troubleshooting', /\b(?:troublesho(?:oting|t)|diagnostics?)\b/i],
  ['addition', /\b(?:change order|customer addition)\b/i],
  ['warranty', /\b(?:warranty|callback)\b/i],
  ['preparation', /\b(?:staging|preparation|prep)\b/i],
];
function suggestWork(notes: string | null) {
  if (!notes || /\[|\?|\b(?:not|never|no|might|will|need|skip|without|cancelled|instead|pending)\b/i.test(notes)) return null;
  const matches = cues.filter(([, pattern]) => pattern.test(notes));
  return matches.length === 1 ? matches[0]![0] : null;
}

export function workReview<T extends Entry>(entries: T[]) {
  const siteProjects = new Map<string, Set<string | null>>();
  const key = (e: T) => e.userId + ':' + getPayrollDateKey(e.clockInTime);
  for (const e of entries) {
    if (e.locationType !== 'on-site') continue;
    const projects = siteProjects.get(key(e)) ?? new Set();
    projects.add(e.clockOutTime && e.clockOutTime > e.clockInTime ? e.projectId : null);
    siteProjects.set(key(e), projects);
  }
  return entries.map(entry => {
    const recorded = workType(entry.notes);
    const candidates = siteProjects.get(key(entry));
    const remote = entry.locationType === 'remote';
    return {
      ...entry,
      workType: recorded,
      suggestedWorkType: !recorded && (remote || entry.locationType === 'on-site') ? suggestWork(entry.notes) : null,
      possibleProjectId: remote && !entry.projectId && candidates?.size === 1 ? [...candidates][0] ?? null : null,
    };
  });
}

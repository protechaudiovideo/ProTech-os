// Existing enrollments are pinned to stored versions. Translate only these exact
// starter lines at read time. IDs, answer keys and assessment records are unchanged.
import type { onbContentVersions } from '@shared/schema';

const lines = new Map([
  ["**Upload to:** the **matching CompanyCam project**. Check the project name before uploading.", "In **Photos**, check the project name and address before uploading."],
  ["I check the CompanyCam project before uploading", "I check the project in Photos before uploading"],
  ["Approved documents go to Projects; photos go to the matching CompanyCam project.", "Save documents in Projects and job photos in the matching project in Photos."],
  ["- **Project photos** → the **matching CompanyCam project**.", "- **Project photos** → the matching project in **Photos**."],
  ["I know documents go to Projects and photos to CompanyCam", "I save documents in Projects and job photos in Photos"],
  ["CompanyCam, because it's an image", "Photos, because it's an image"],
  ["Check the CompanyCam project matches the job", "Check the project in Photos matches the job"],
  ["You uploaded six rack photos and then notice they went into a different client's CompanyCam project.", "You uploaded six rack photos to the wrong client’s project in Photos."],
  ["You've photographed the TV mount and the kitchen speaker. CompanyCam's recent projects list shows \"Training Residence\" and \"Sample Office Suite\" (both TRAINING DATA).", "You photographed the TV mount and the kitchen speaker. Photos lists \"Training Residence\" and \"Sample Office Suite\" (both TRAINING DATA)."],
  ["Photos go to the matching CompanyCam project.", "Open the matching project in Photos."],
  ["Photos uploaded to the matching CompanyCam project", "Job photos uploaded to the matching project in Photos"],
]);

type Version = typeof onbContentVersions.$inferSelect;
export function starter(v: Pick<Version, 'version' | 'publishedByName' | 'ownerApproved' | 'status'>) {
  return v.version === 1 && v.publishedByName === 'Launchpad starter curriculum' && !v.ownerApproved && v.status === 'published';
}

export const photoLine = (value: string) => lines.get(value) ?? value;
const labeled = <T extends { text: string }>(item: T) => ({ ...item, text: photoLine(item.text) });

export function photoQuestions<T extends { scenario: string | null; options: { id: string; text: string }[] }>(items: T[]) {
  return items.map(q => ({ ...q, scenario: q.scenario && photoLine(q.scenario), options: q.options.map(labeled) }));
}

export function photoGuidance(v: Version): Version {
  if (!starter(v)) return v;
  return {
    ...v, summary: v.summary && photoLine(v.summary),
    blocks: v.blocks.map(b => {
      if (b.type === 'text') return { ...b, md: b.md.split('\n').map(photoLine).join('\n') };
      if (b.type === 'checklist') return { ...b, items: b.items.map(labeled) };
      return b;
    }),
    steps: v.steps.map(s => ({ ...s, md: photoLine(s.md), answerKey: s.answerKey && {
      ...s.answerKey, explanation: photoLine(s.answerKey.explanation),
    } })),
    rubric: v.rubric.map(labeled),
  };
}

export const fieldOutcomes = { worked: 'Worked', stuck: 'Still stuck', different: 'Different fix' } as const;
export type FieldOutcome = keyof typeof fieldOutcomes;
export type FieldGuide = { title: string; url: string };
export type FieldDraft = { requestId: string; question: string; photoIds: string[]; parentId: string | null };
export type FieldTurn = FieldDraft & {
  id: string;
  answer: string | null;
  error: string | null;
  guides: FieldGuide[];
  outcome: FieldOutcome | null;
  fix: string | null;
  reportDate: string | null;
  createdAt: string;
};
export type FieldHistory = { name: string; turns: FieldTurn[] };
export const maxFieldPhotos = 4;

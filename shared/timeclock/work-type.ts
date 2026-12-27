// Explicit single-work-block tag in the existing, audited notes field. No
// overlap with locationType, payroll class, drive rules or service tickets.
export const WORK_TYPES = [
  'installation', 'prewire', 'programming', 'troubleshooting', 'addition',
  'warranty', 'training', 'preparation',
] as const;
export type WorkType = typeof WORK_TYPES[number];

function prefix(notes?: string | null) {
  const match = /^\s*\[([a-z]+)\](?:[ \t]+|(?=\r?\n|$))/i.exec(notes ?? '');
  const type = WORK_TYPES.find(t => t === match?.[1]?.toLowerCase());
  return type && match ? { type, length: match[0].length } : null;
}

export function workType(notes?: string | null): WorkType | null {
  const first = prefix(notes);
  return first && !prefix(notes?.slice(first.length)) ? first.type : null;
}

export function withWorkType(notes: string | null | undefined, type: WorkType | null): string {
  const body = (notes ?? '').slice(prefix(notes)?.length ?? 0);
  return type ? '[' + type + ']' + (body ? ' ' + body : '') : body;
}

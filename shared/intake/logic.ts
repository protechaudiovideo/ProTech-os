// Intake rules shared by the server and the screens. The question config itself is
// `sections.ts`, copied unchanged from the Replit app (feature INT-009).
import { SECTIONS, type Question, type Section } from './sections';

export { SECTIONS, type Question, type Section };

/** `notes` are staff notes; `clientNotes` are what the client wrote through their link (staff notes stay hidden from them). */
export type Answer = { value?: string; values?: string[]; other?: string; notes?: string; clientNotes?: string };
export type Answers = Record<string, Answer>;

export const SCHEMA_VERSION = 1;

/**
 * Answers that are secrets: codes and passwords. Encrypted at rest and shown only to people with
 * Intake "edit" (audit A-INT-01). Notes on these questions are treated the same way.
 */
export const SENSITIVE_IDS = new Set<string>([
  'gate_code', 'entry_code', 'alarm_code', 'wifi_password',
  ...SECTIONS.find((s) => s.id === 'credentials')!.questions.map((q) => q.id).filter((id) => id !== 'cred_handling'),
]);

/** Sections a client sees through their link. "PM recon & field notes" (quote and gut-read notes) stays with staff. */
export const STAFF_ONLY_SECTIONS = new Set(['recon']);
export const clientSections = () => SECTIONS.filter((s) => !STAFF_ONLY_SECTIONS.has(s.id));

export const QUESTIONS = new Map<string, Question & { sectionId: string }>(
  SECTIONS.flatMap((s) => s.questions.map((q) => [q.id, { ...q, sectionId: s.id }] as const)),
);
export const TOTAL_QUESTIONS = QUESTIONS.size;

/** INT-018: when a question counts as answered. Notes never count. */
export function isAnswered(q: Question, a?: Answer): boolean {
  if (!a) return false;
  if (q.type === 'multi') return (a.values?.length ?? 0) > 0 || !!a.other?.trim();
  return (!!a.value && a.value !== '—') || !!a.other?.trim();
}

export function sectionCompletion(sec: Section, answers: Answers) {
  return { answered: sec.questions.filter((q) => isAnswered(q, answers[q.id])).length, total: sec.questions.length };
}

/** INT-019: answered ÷ all questions, rounded to a whole percent. */
export function progress(answers: Answers, sections: Section[] = SECTIONS) {
  let answered = 0;
  let total = 0;
  for (const s of sections) {
    const c = sectionCompletion(s, answers);
    answered += c.answered;
    total += c.total;
  }
  return { answered, total, pct: total ? Math.round((answered / total) * 100) : 0 };
}

/** One answer as copy-as-text shows it. A select set to "Other" shows the typed text (audit A-INT-03). */
export function answerText(q: Question, a?: Answer): string {
  if (!a) return '—';
  if (q.type === 'multi') {
    const parts: string[] = [];
    if (a.values?.length) parts.push(a.values.join(', '));
    if (a.other?.trim()) parts.push(`other: ${a.other.trim()}`);
    return parts.length ? parts.join(' · ') : '—';
  }
  if (a.value === 'Other') return a.other?.trim() ? `other: ${a.other.trim()}` : 'Other';
  if (a.value) return a.value;
  if (a.other?.trim()) return `other: ${a.other.trim()}`;
  return '—';
}

/** INT-022: the whole intake as plain text, in the Replit app's exact format. */
export function intakeAsText(name: string, answers: Answers, sections: Section[] = SECTIONS): string {
  const lines: string[] = ['elevate. — project intake', `project: ${name}`, ''];
  sections.forEach((sec) => {
    const n = SECTIONS.indexOf(sec) + 1;
    lines.push(`${String(n).padStart(2, '0')} — ${sec.title.toUpperCase()}`, '');
    for (const q of sec.questions) {
      const a = answers[q.id];
      lines.push(`  ${q.label}`, `    ${answerText(q, a)}`);
      if (a?.notes?.trim()) lines.push(`    notes: ${a.notes.trim()}`);
      if (a?.clientNotes?.trim()) lines.push(`    client notes: ${a.clientNotes.trim()}`);
      lines.push('');
    }
    lines.push('');
  });
  return lines.join('\n');
}

/**
 * The same fact asked twice (audit A-INT-12, kept for parity): the later question shows the
 * earlier answer as a hint.
 */
export const EARLIER_ANSWER: Record<string, string> = {
  cred_wifi_password: 'wifi_password',
  lead_disclosure: 'pre_1978',
  shoes_off: 'booties',
  newborn_sleep: 'children',
};

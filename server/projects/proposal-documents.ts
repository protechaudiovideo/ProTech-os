import { isProjectLibrary } from '@shared/projects/document-names';
import type { ProjectDocument } from '@shared/schema/projects';

// Imported proposals don't always have their category. Match named proposals,
// quotes and signed D-Tools copies even when filed as Other. A quote number on
// its own also appears on crew equipment schedules and isn't enough.
export function isProjectProposal(category: string, fileName: string): boolean {
  const text = (category + ' ' + fileName).normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  return text.includes('proposal') || /(?:^| )(?:quotes?|estimates?)(?: |[0-9]|$)/.test(text) ||
    (/(?:^| )q ?[0-9]+(?: |$)/.test(text) && /(?:^| )(?:signed|accepted)(?: |$)/.test(text));
}

// Never infer the accepted version from upload order.
export function originalProposalDocumentId(docs: ProjectDocument[]): string | undefined {
  const pdfs = docs.filter(d => !isProjectLibrary(d.category) && d.mimeType === 'application/pdf' && isProjectProposal(d.category, d.fileName));
  if (pdfs.length === 1) return pdfs[0]!.id;
  const signed = pdfs.filter(d => /(?:^|[^a-z0-9])signed(?:[^a-z0-9]|$)/i.test(d.fileName));
  return signed.length === 1 ? signed[0]!.id : undefined;
}

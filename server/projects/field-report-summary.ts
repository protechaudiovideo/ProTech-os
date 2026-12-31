// Manual review path. Never rank, classify or silently drop work details because
// the writer is unavailable, or because the author prefers their own wording.
import type { FieldReportSections } from '@shared/projects/field-reports';
import { badRequest } from '../lib/http';
import { reviewTranscript } from './field-report-ai';

export function summarizeFieldWork(transcript: string) {
  const { lines, filtered } = reviewTranscript(transcript);
  const sections: FieldReportSections = {};
  if (lines.length) {
    if (lines.length <= 100 && lines.every(line => line.length <= 5000)) sections.notes = lines;
    else {
      // Preserve long dictations within the same per-bullet limits as the save form.
      const notes: string[] = [];
      let rest = lines.join(' ');
      while (rest.length > 5000) {
        const split = rest.lastIndexOf(' ', 5000);
        if (split <= 0) throw badRequest('Add a space to break up long notes.');
        notes.push(rest.slice(0, split));
        rest = rest.slice(split + 1);
      }
      sections.notes = [...notes, rest];
    }
  }
  return { sections, filtered, kept: lines.length };
}

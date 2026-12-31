// The contractual source is the v4 PDF. Restore its reading order without editing the source text.
import pages from './terms-v4.json';

function paragraphs() {
  const lines = pages.map((page) => page.filter((line) => line !== 'v 4.0'));
  // The PDF extractor appended the labor rate table after the non-member section.
  const policies = lines[1];
  policies.splice(4, 0, ...policies.splice(14));

  // In v4 these pages begin mid-paragraph. Keep the remaining page starts as paragraph breaks.
  for (const page of [6, 8, 10, 11, 12, 13, 14, 16, 17, 18, 19]) {
    const previous = lines[page - 2];
    previous[previous.length - 1] += ' ' + lines[page - 1].shift();
  }
  // Two clauses wrap across extracted blocks on the same page.
  for (const page of [lines[12], lines[17]]) {
    const i = page.findIndex(
      (line) => line.endsWith('Products and Services and') || line.endsWith('Liability, Notices,'),
    );
    if (i >= 0) page[i] += ' ' + page.splice(i + 1, 1)[0];
  }
  return lines.flat().flatMap((line) =>
    line
      .replace('Provision Of The Services; Fees We', 'Provision Of The Services; Fees\nWe')
      .replace('General Support Terms. SUPPORT EVENT', 'General Support Terms.\nSUPPORT EVENT')
      .replace('THIS AGREEMENT. PLEASE READ', 'THIS AGREEMENT.\nPLEASE READ')
      .split(/\n| (?=Advanced Coordination$|ADVANCED SUPPORT :)/),
  );
}

const subheads = new Set(['Proactive System Health Monitoring', 'Advanced Coordination', 'Advanced Support']);
const sections = new Set([
  'Provision Of The Services; Fees',
  'Limitations of Service and Support',
  'Notices, Governing Law And Jurisdiction',
]);

type Block = { type: 'title' | 'subhead' | 'section' | 'paragraph'; text: string; lead?: string };

const original = paragraphs().map((text, i): Block => {
  if (i === 0) return { type: 'title', text };
  if (subheads.has(text)) return { type: 'subhead', text };
  const standaloneHeading =
    text.length < 85 && /^[A-Z][^.!?:]+[.?:]$/.test(text) && !text.startsWith('See ') && !text.startsWith('Unless ');
  if (sections.has(text) || standaloneHeading) return { type: 'section', text };
  const lead = text.match(/^([^.:?]{1,78}[:?]|[^.]{1,55}\.|(?:Standard|Preferred) Hourly Rate)(?= )/)?.[0];
  return { type: 'paragraph', text, lead };
});

// The original PDF and transcription stay unchanged for agreements issued under 4.0.
const updatedAddress = original.map((block) => {
  if (block.text === 'Business Address: 1300 S Columbus Blvd #1145, Philadelphia, PA 19147')
    return { ...block, text: 'Business Address: 1800 N American St, Philadelphia, PA 19122' };
  if (block.text === 'Document last updated: 4.23.26') return { ...block, text: 'Document last updated: 12.31.26' };
  return block;
});

export const termsFlow = {
  '4.0': original,
  '4.1': updatedAddress,
  '4.2': updatedAddress.map((block) =>
    block.text.startsWith('Entire Agreement.') && block.text.endsWith('herein. We reserve the right to')
      ? { ...block, text: block.text.slice(0, -' We reserve the right to'.length) }
      : block,
  ),
};

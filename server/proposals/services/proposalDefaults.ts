import type { QuoteContent } from '@shared/proposals/schemas';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { PROTECH_INTRO, PROTECH_TERMS } from '@shared/proposals/protech-copy';

/** Only for new or unshared, editable ProTech drafts. A project summary is
 * project evidence, never the place for company marketing. A few drafts
 * already have a D-Tools profile in that field, so move it intact. */
export function withProTechCopy(content: QuoteContent): QuoteContent {
  const oldIntro = !content.companyIntro?.trim() && /^Philosophy\r?\n/i.test(content.summary.trim()) &&
    /\nCompany Profile (?:&|and) Services\r?\n/i.test(content.summary);
  return {
    ...content,
    companyIntro: oldIntro ? content.summary : content.companyIntro?.trim() ? content.companyIntro : PROTECH_INTRO,
    summary: oldIntro ? '' : content.summary,
    serviceTerms: content.serviceTerms?.trim() ? content.serviceTerms : PROTECH_TERMS,
    // The schedule and the actual agreement already specify the due events.
    // Only remove Fieldline's literal sample paragraph, never custom terms.
    terms: content.terms === QUOTE_DEFAULTS.terms ? '' : content.terms,
  };
}

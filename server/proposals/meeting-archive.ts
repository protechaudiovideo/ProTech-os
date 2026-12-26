import { sql } from 'drizzle-orm';
import type { QuoteContent } from '@shared/proposals/schemas';
import type { Db } from '../db';
import { dtools } from '../integrations/dtools';
import { opportunityLite, quoteDetail, quoteLite } from '../datamove/dtools/shapes';
import { buildImportedQuote, importedQuoteStatus } from '../datamove/dtools/quote-content';
import { PROTECH_TENANT } from './services/tenants';

type Link = { quote: string; opportunity: string; client: string | null; name: string };
type Source = {
  content: QuoteContent;
  modifiedAt?: string;
  sourceTotalCents: number | null;
  status: 'open' | 'presented';
  externalId: string;
};
export type ArchiveCheck = { ok: true; source: Source } | { ok: false; reason: string };
const hold = (reason: string): ArchiveCheck => ({ ok: false, reason });
const closed = /\b(?:won|lost|rejected|cancelled|canceled|closed|accepted|converted|archived|signed)\b/i;

// Read only the linked opportunity. No historical sync, name-based lookup or write to D-Tools.
export async function checkMeetingArchive(db: Db, quoteId: string): Promise<ArchiveCheck> {
  const [link] = (
    await db.execute<Link>(sql`
   select q.dtools_id as quote, o.dtools_id as opportunity, person.dtools_id as client, o.name
   from proposals.quotes q join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
   join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
   join core.customers person on person.id=c.customer_id
   where q.tenant_id=${PROTECH_TENANT} and q.id=${quoteId} and q.source='dtools'
    and q.status in ('open','presented') and o.stage not in ('won','lost')
    and person.merged_into_id is null and person.removed_at is null
 `)
  ).rows;
  if (!link?.quote || !link.opportunity) return hold('Missing active quote or opportunity link.');
  try {
    const opp = opportunityLite.parse(await dtools.opportunity(link.opportunity));
    if (
      opp.id !== link.opportunity ||
      opp.isArchived ||
      opp.actualCloseDate ||
      closed.test([opp.stage, opp.stageGroup, opp.systemState].join(' ')) ||
      (link.client && opp.clientId !== link.client)
    )
      return hold('The D-Tools customer or open opportunity could not be verified.');
    const list = (await dtools.quotes(link.opportunity))
      .map((v) => quoteLite.parse(v))
      .filter((x) => !x.isServiceQuote);
    if (list.some((l) => importedQuoteStatus(l) === 'accepted'))
      return hold('D-Tools reports an accepted proposal. Use a change order.');
    const linked = list.find((x) => x.id === link.quote);
    if (!linked || importedQuoteStatus(linked) === 'declined')
      return hold('The linked quote is no longer active.');
    const siblings = list.filter((x) => x.id !== link.quote && importedQuoteStatus(x) !== 'declined');
    if (siblings.some((x) => x.number === linked.number && (x.version ?? 0) >= (linked.version ?? 0)))
      return hold('A later or competing quote needs review.');
    const raw = await dtools.quote(link.quote);
    const q = quoteDetail.parse(raw);
    if (
      q.id !== link.quote ||
      (q.opportunityId && q.opportunityId !== link.opportunity) ||
      q.isServiceQuote ||
      (q.version != null && linked.version != null && q.version !== linked.version)
    )
      return hold('Quote identity or version changed.');
    if (
      !q.items.length ||
      !Array.isArray((raw as { items?: unknown }).items) ||
      (raw as { items: unknown[] }).items.length !== q.items.length
    )
      return hold('No complete equipment list on the linked D-Tools quote.');
    const built = buildImportedQuote(q, { opportunityName: link.name });
    if (
      built.status === 'accepted' ||
      built.status === 'declined' ||
      q.isArchived ||
      q.isDeleted ||
      (!q.state && !q.systemState) ||
      !built.content.lines.length ||
      built.skippedLines.some((x) => x.reason !== 'quantity 0')
    )
      return hold('D-Tools scope is closed or the full equipment list could not be verified.');
    const dates = [q.modifiedDate, linked.modifiedDate].filter(
      (s): s is string => !!s && Number.isFinite(Date.parse(s)),
    );
    return {
      ok: true,
      source: {
        content: built.content,
        modifiedAt: dates.sort((a, b) => Date.parse(b) - Date.parse(a))[0],
        sourceTotalCents: built.dtoolsTotalCents,
        status: built.status,
        externalId: q.id,
      },
    };
  } catch {
    return hold('D-Tools could not verify the current quote. No archived prices were substituted.');
  }
}

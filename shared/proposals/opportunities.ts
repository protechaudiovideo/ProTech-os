import type { Client, Opportunity, Quote } from './schemas';

export type OpportunityRow = Opportunity & {
  client?: Client;
  clientName: string;
  jobName: string;
  versions: Quote[];
};

// Some imports use the client as the job name, too. Prefer the recorded job,
// then a descriptive proposal title, without changing any stored names.
export function jobName(name: string, client: string, versions: readonly Quote[]) {
  const useful = (title: string) => title && title.toLowerCase() !== client.toLowerCase()
    && !/^(?:untitled |new )?(?:proposal|quote|opportunity)$/i.test(title);
  if (useful(name)) return name;
  return versions.find(q => useful(q.title.trim()))?.title.trim() ?? '';
}

// Imported version numbers can restart. Keep the workspace creation order
// and display the original version number on the respective proposal.
export function newestVersionFirst(a: Quote, b: Quote) {
  return (b.original?.localVersion ?? b.version) - (a.original?.localVersion ?? a.version);
}

export function opportunityRows(opportunities: Opportunity[], clients: Client[], quotes: Quote[]): OpportunityRow[] {
  const byClient = new Map(clients.map(client => [client.id, client]));
  const byOpportunity = new Map<string, Quote[]>();
  for (const quote of quotes) {
    const versions = byOpportunity.get(quote.opportunityId);
    if (versions) versions.push(quote);
    else byOpportunity.set(quote.opportunityId, [quote]);
  }
  return opportunities.map(o => {
    const client = byClient.get(o.clientId);
    const clientName = client?.name.trim() || 'Unknown client';
    const versions = byOpportunity.get(o.id) ?? [];
    versions.sort(newestVersionFirst);
    return { ...o, client, clientName, jobName: jobName(o.name.trim(), clientName, versions), versions };
  });
}

export function matchesOpportunity(o: OpportunityRow, needle: string) {
  return !needle || [o.clientName, o.jobName, o.name].some(value => value.toLowerCase().includes(needle));
}

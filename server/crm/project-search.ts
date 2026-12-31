import { ilike, or, sql } from 'drizzle-orm';
import { customers, projects } from '@shared/schema';

// Only an explicitly assigned property belonging to this job's current client
// is a project address. Keep client-wide directory suggestions out of search.
export const projectSiteAddress = sql<string | null>`(
  select site.address from intake.property_keys site
  where site.id = ${projects.propertyId} and site.customer_id = ${customers.id}
    and ${customers.mergedIntoId} is null and ${customers.removedAt} is null
)`;

// Rank before pagination so an exact job is still reachable in a short picker.
// Each caller keeps its own permissions, filters and ordering within each rank.
export function projectSearch(query?: string) {
  if (!query) return { match: undefined, order: [] };
  const exact = query.replace(/[%_\\]/g, (char) => `\\${char}`);
  const part = `%${exact}%`;
  return {
    match: or(ilike(projects.number, part), ilike(projects.name, part), ilike(customers.displayName, part), ilike(projectSiteAddress, part)),
    order: [sql`case
      when ${ilike(projects.number, exact)} then 0
      when ${ilike(projects.name, exact)} then 1
      when ${ilike(customers.displayName, exact)} then 2
      else 3 end`],
  };
}

import { desc, inArray } from 'drizzle-orm';
import { salesInquiries } from '@shared/schema';
import { channelLabel } from '@shared/inquiries';
import type { Db } from '../db';

/** Original evidence stays behind the CRM editor permission. */
export async function callSources(db: Db, leadIds: string[]): Promise<Map<string, { label: string; href: string }[]>> {
  const result = new Map<string, { label: string; href: string }[]>();
  if (!leadIds.length) return result;
  const rows = await db
    .select({ id: salesInquiries.id, leadId: salesInquiries.leadId, channel: salesInquiries.channel })
    .from(salesInquiries)
    .where(inArray(salesInquiries.leadId, leadIds))
    .orderBy(desc(salesInquiries.receivedAt), salesInquiries.id);
  for (const row of rows) {
    const items = result.get(row.leadId!) ?? [];
    items.push({ label: channelLabel[row.channel], href: '/pipeline?inquiry=' + row.id });
    result.set(row.leadId!, items);
  }
  return result;
}

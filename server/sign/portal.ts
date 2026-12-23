import { eq, sql } from 'drizzle-orm';
import { signDocuments } from '@shared/schema';
import { conflict, HttpError } from '../lib/http';
import type { Conn, Doc } from './core';

// The private, write-once PDF key follows a Sign copy or a saved template. Use the
// source record even after a signer is replaced. Older change orders kept only
// the latest document id, but the original upload is still in the Sign audit.
// Uploaded agreements with similar titles or filenames remain ordinary Sign docs.
const portalFiles = sql`select source.prepared_key from sign.documents source
  join (
    select sign_document_id as id from proposals.signature_requests
    union all select sign_document_id from core.client_documents where sign_document_id is not null
    union all select document_id from sign.audit where action='Document uploaded' and actor='ProTech OS'
      and (detail like 'Made from shared proposal %' or detail like 'Made from change order %')
  ) origin on origin.id=source.id`;

export const portalManaged = sql<boolean>`${signDocuments.preparedKey} in (${portalFiles})`;

export async function managedByPortal(c: Conn, documentId: string) {
  const [row] = await c.select({ managed: portalManaged }).from(signDocuments).where(eq(signDocuments.id, documentId));
  if (!row) throw new HttpError(404, 'Document not found.');
  return row.managed;
}

export async function requireIndependentFile(c: Conn, preparedKey: string) {
  const { rows } = await c.execute(sql`select 1 where ${preparedKey} in (${portalFiles})`);
  if (rows.length) throw conflict('Manage this proposal or change order on the original client page. Sign cannot issue a separate invitation or copy.');
}

/** A client may still sign the current published copy. Replaced and detached
 * copies cannot be signed with an older bearer, even before Sign expiry. */
export async function requireCurrentPortalDocument(c: Conn, d: Doc) {
  if (!await managedByPortal(c, d.id)) return;
  const { rows } = await c.execute<{ publication_id: string | null }>(sql`
    select s.publication_id from proposals.signature_requests s
      where s.sign_document_id=${d.id} and s.status='waiting' and s.customer_id=${d.customerId}
    union all
    select null from core.client_documents cd
      join core.change_orders co on co.id=cd.change_order_id and co.job_id=cd.job_id and co.status='sent'
      join core.projects job on job.id=cd.job_id and job.customer_id=cd.customer_id
      where cd.sign_document_id=${d.id} and cd.kind='change_order' and cd.customer_id=${d.customerId}
        and cd.ref_id=co.id::text and cd.declined_at is null and cd.accepted_at is null and cd.signed_at is null`);
  if (rows.length === 1 && d.customerId) {
    if (!rows[0]!.publication_id) return;
    const { canSignPublication } = await import('../proposals/os/client-link');
    if (await canSignPublication(d.customerId, rows[0]!.publication_id)) return;
  }
  throw new HttpError(410, 'Please open the current document on your ProTech page.');
}

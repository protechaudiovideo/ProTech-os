import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { customers, photos, projects, properties } from '@shared/schema';
import type { Principal } from '../access/permissions';
import { visibleCustomer } from '../crm/visible';
import type { Db } from '../db';
import { badRequest, notFound, uuidParam } from '../lib/http';
import { photoAddress } from './address';
import { assertTake, filterConditions } from './service';

export const importTarget = z.strictObject({ jobId: uuidParam.optional(), customerId: uuidParam.optional() });
export const importCheck = importTarget.extend({ clientIds: z.array(uuidParam).min(1).max(500) });

// Resolve the upload destination directly. A new job won't appear in the nonempty Photos directory yet.
async function destination(db: Db, p: Principal, { jobId, customerId }: z.infer<typeof importTarget>) {
  assertTake(p);
  if (!!jobId === !!customerId) throw badRequest('Choose one job or one client.');
  if (jobId) {
    const [job] = await db.select({
      jobId: projects.id, customerId: projects.customerId, label: projects.name, propertyId: projects.propertyId,
    }).from(projects).leftJoin(customers, eq(customers.id, projects.customerId))
      .where(and(eq(projects.id, jobId), visibleCustomer()));
    if (!job) throw notFound('That job was not found.');
    return job;
  }
  const [client] = await db.select({ customerId: customers.id, label: customers.displayName })
    .from(customers).where(and(eq(customers.id, customerId!), visibleCustomer()));
  if (!client) throw notFound('That client was not found.');
  return { ...client, jobId: null, propertyId: null };
}

export async function importSite(db: Db, p: Principal, target: z.infer<typeof importTarget>) {
  const { propertyId, ...folder } = await destination(db, p, target);
  // Never substitute another address for a linked property. With no link, require one service site.
  const sites = folder.customerId ? await db.select({
    address1: properties.address1, address2: properties.address2, city: properties.city,
    state: properties.state, postalCode: properties.postalCode,
  }).from(properties).where(and(
    eq(properties.customerId, folder.customerId), eq(properties.isBilling, false),
    propertyId ? eq(properties.id, propertyId) : undefined,
  )).limit(2) : [];
  const address = sites.length === 1 ? photoAddress(sites[0])?.replace('\n', ', ') ?? null : null;
  // CRM properties have no verified coordinates. The phone geocodes the address locally.
  return { ...folder, address, lat: null, lng: null, userId: p.userId };
}

export async function checkImports(db: Db, p: Principal, input: z.infer<typeof importCheck>) {
  const { jobId, customerId } = await destination(db, p, input);
  const ids = [...new Set(input.clientIds)];
  const refs = await db.select({ ref: photos.sourceRef }).from(photos).where(and(
    eq(photos.source, 'app'), inArray(photos.sourceRef, ids.map(id => 'app:upload:' + id)),
    ...filterConditions({
      takenById: p.userId, jobId: jobId ?? undefined, noJob: !jobId, folderOnly: true,
      customerId: customerId ?? undefined, noCustomer: !customerId,
    }),
  ));
  const found = new Set(refs.map(row => row.ref));
  return { existing: ids.filter(id => found.has('app:upload:' + id)) };
}

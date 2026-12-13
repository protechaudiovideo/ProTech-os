// GrokBot tools for Photos (PHO-070, PHO-071): list a job's photos and add a caption. Image links are ProTech OS
// paths that need the bot's token; there are no public URLs.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { photos } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { audit } from '../core/audit';
import { listPhotos, loadEditable, photoWithNames } from './service';

registerTool({
  name: 'photos_list', module: 'photos', access: 'read',
  description: 'Photos of a job (or a customer), newest first: when and by whom each was taken, caption, tags, whether it is marked up, GPS when the phone recorded it, and the image path (fetch it with the same bot token).',
  input: {
    jobId: z.string().uuid().optional().describe('The CRM job (project) id'),
    customerId: z.string().uuid().optional().describe('A customer id (all their jobs’ photos)'),
    tag: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  },
  async handler(args, { db, principal }) {
    if (!args.jobId && !args.customerId) throw new Error('Give a jobId or a customerId.');
    const out = await listPhotos(db, principal, { jobId: args.jobId, customerId: args.customerId, tag: args.tag?.toLowerCase() }, { limit: args.limit ?? 50, offset: 0 });
    return {
      total: out.total,
      photos: out.photos.map((p) => ({
        id: p.id, job: p.jobName, customer: p.customerName, takenAt: p.takenAt, takenBy: p.takenByName, caption: p.caption, tags: p.tags,
        markedUp: p.hasMarkup, lat: p.lat, lng: p.lng, source: p.source, image: p.urls.annotated ?? p.urls.display,
      })),
    };
  },
});

registerTool({
  name: 'photos_add_caption', module: 'photos', access: 'write',
  description: 'Set or extend a photo’s caption (for example from a call summary: "Rack location before drywall"). append=true adds the text on a new line instead of replacing it.',
  input: {
    photoId: z.string().uuid(),
    caption: z.string().trim().min(1).max(2000),
    append: z.boolean().optional(),
  },
  async handler(args, { db, principal, req }) {
    const row = await loadEditable(db, principal, args.photoId);
    const caption = args.append && row.caption ? `${row.caption}\n${args.caption}`.slice(0, 2000) : args.caption;
    const [updated] = await db.update(photos).set({ caption, updatedAt: new Date(), updatedById: principal.userId }).where(eq(photos.id, row.id)).returning();
    await audit(db, req, { module: 'photos', action: 'photo.updated', entity: 'photo', entityId: row.id, before: { caption: row.caption }, after: { caption } });
    const view = await photoWithNames(db, principal, updated!);
    return { id: view.id, caption: view.caption, job: view.jobName };
  },
});

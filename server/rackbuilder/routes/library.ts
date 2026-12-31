import { powerFields } from '@shared/rack-power';
// Device library (D-42): the short device list with favorites, an 8-field add/edit form (brand, model, category, RU,
// depth, watts, weight + optional ports, PoE, outlets, half-width, image), and the two rack settings.
// Prices (msrp, dealer cost) are only shown to and set by Rack Builder managers.
import { rackArtwork } from '@shared/rack-art';
import { Router, raw } from 'express';
import { and, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, devices, favorites } from '../db';
import { requireRole, type AuthedRequest, type LocalUser } from '../lib/auth';
import { assetUrl, makeAsset, ownedAsset, readAsset } from '../lib/private-assets';
import { InputError, id } from '../lib/proposal-common';
import { addFavorite } from '../lib/products';
import { getSettings, saveSettings, settingsSchema } from '../lib/racks';

const router = Router();
const user = (req: unknown) => (req as AuthedRequest).localUser;
const publicUser = (u: LocalUser) => ({ id: u.id, email: u.email, role: u.role });
export const deviceOut = (d: typeof devices.$inferSelect, favorite: boolean, admin: boolean) => {
  const { createdAt: _c, updatedAt: _u, msrp, dealerCost, ...fields } = d;
  const load = powerFields(d);
  return {
    ...fields, ...load, favorite, rackArtwork: rackArtwork({ ...d, isRackItem: true }),
    ...(admin ? { msrp, dealerCost } : {}),
    btu: d.btuOverride ?? (load.watts === null ? null : load.watts * 3.412141633),
  };
};
// ProTech OS (D-41): manufacturer + model is unique in the library (devices_manufacturer_model_unique). A repeat is a
// 409 with a clear message. Drizzle wraps the Postgres error, so the code (23505) may be on the error or its cause.
const DUPLICATE_DEVICE = 'A device with this manufacturer and model is already in the library.';
const isDuplicateDevice = (err: unknown) => [err, (err as { cause?: unknown } | null)?.cause].some((e) => {
  const pg = e as { code?: unknown; constraint?: unknown } | null;
  return pg?.code === '23505' && pg.constraint === 'devices_manufacturer_model_unique';
});

const amount = z.number().finite().min(0).max(100000).nullable();
const count = z.number().int().min(0).max(1000).nullable();
export const deviceInput = z.object({
  manufacturer: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(60),
  ru: z.number().int().min(1).max(60).nullable(),
  depthIn: amount.optional(),
  watts: amount.optional(),
  weightLb: amount.optional(),
  width: z.enum(['full', 'half']).nullable().optional(),
  networkPorts: count.optional(),
  poeDrawW: amount.optional(),
  poeBudgetW: amount.optional(),
  outletCount: count.optional(),
  btuOverride: amount.optional(),
  powerCapacityW: amount.optional(),
  rackMountable: z.boolean().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  productUrl: z.string().url().max(500).nullable().optional(),
  msrp: amount.optional(),
  dealerCost: amount.optional(),
}).strict();
const fail = (res: any, parsed: z.ZodSafeParseResult<any>) => res.status(400).json({ error: 'Check the device fields', details: parsed.success ? undefined : parsed.error.flatten() });
const pricesNeedManager = (req: unknown, body: Record<string, unknown>) =>
  user(req).role !== 'admin' && ('msrp' in body || 'dealerCost' in body);

router.get('/me', requireRole('view'), (req, res) => res.json(publicUser(user(req))));

// @mcp rackbuilder_list_devices
router.get('/devices', requireRole('view'), async (req, res) => {
  const { q, category } = req.query;
  if ([q, category].some((v) => v !== undefined && typeof v !== 'string')) return res.status(400).json({ error: 'Invalid filters' });
  if (req.query.archived === 'true' && user(req).role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const term = (q as string | undefined)?.trim();
  const rows = await db.select().from(devices).where(and(
    eq(devices.archived, req.query.archived === 'true'),
    category ? eq(devices.category, category as string) : undefined,
    term ? or(ilike(devices.manufacturer, `%${term}%`), ilike(devices.model, `%${term}%`), ilike(devices.category, `%${term}%`), sql`${term} ILIKE ANY(${devices.aliases})`) : undefined,
  )).orderBy(sql`${devices.manufacturer} collate "C"`, sql`${devices.model} collate "C"`).limit(500);
  const fav = await db.select({ deviceId: favorites.deviceId }).from(favorites).where(eq(favorites.userId, user(req).id));
  const selected = new Set(fav.map((f) => f.deviceId));
  const out = rows.filter((d) => req.query.favorite !== 'true' || selected.has(d.id)).map((d) => deviceOut(d, selected.has(d.id), user(req).role === 'admin'));
  // Favorites first (D-42), then by brand and model.
  return res.json(out.sort((a, b) => Number(b.favorite) - Number(a.favorite)));
});

router.post('/devices', requireRole('edit'), async (req, res) => {
  const parsed = deviceInput.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  if (pricesNeedManager(req, parsed.data)) return res.status(403).json({ error: 'Only Rack Builder managers can set prices' });
  try {
    const [d] = await db.insert(devices).values({ ...parsed.data, verified: rackArtwork({ ...parsed.data, isRackItem: true }).status === 'ready' }).returning();
    return res.status(201).json(deviceOut(d!, false, user(req).role === 'admin'));
  } catch (err) {
    if (isDuplicateDevice(err)) return res.status(409).json({ error: DUPLICATE_DEVICE });
    throw err;
  }
});
// @mcp rackbuilder_list_devices
router.get('/devices/:id', requireRole('view'), async (req, res) => {
  const [d] = await db.select().from(devices).where(eq(devices.id, id(req.params.id)));
  if (!d || (d.archived && user(req).role !== 'admin')) return res.status(404).json({ error: 'Device not found' });
  const [f] = await db.select().from(favorites).where(and(eq(favorites.userId, user(req).id), eq(favorites.deviceId, d.id)));
  return res.json(deviceOut(d, !!f, user(req).role === 'admin'));
});
router.patch('/devices/:id', requireRole('edit'), async (req, res) => {
  const deviceId = id(req.params.id);
  const parsed = deviceInput.partial().safeParse(req.body);
  if (!parsed.success || !Object.keys(parsed.data).length) return res.status(400).json({ error: 'Invalid or empty change' });
  if (pricesNeedManager(req, parsed.data)) return res.status(403).json({ error: 'Only Rack Builder managers can set prices' });
  let d: typeof devices.$inferSelect | undefined;
  try {
    [d] = await db.update(devices).set({ ...parsed.data,
      // A photo or a former model's approval cannot verify a new identity.
      ...((parsed.data.manufacturer || parsed.data.model) && {
        verified: !!parsed.data.manufacturer && !!parsed.data.model &&
          rackArtwork({ ...parsed.data, isRackItem: true }).status === 'ready',
      }), updatedAt: new Date() }).where(eq(devices.id, deviceId)).returning();
  } catch (err) {
    if (isDuplicateDevice(err)) return res.status(409).json({ error: DUPLICATE_DEVICE });
    throw err;
  }
  if (!d) return res.status(404).json({ error: 'Device not found' });
  return res.json(deviceOut(d, false, user(req).role === 'admin'));
});
router.delete('/devices/:id', requireRole('manage'), async (req, res) => {
  const [d] = await db.update(devices).set({ archived: true, updatedAt: new Date() }).where(eq(devices.id, id(req.params.id))).returning();
  if (!d) return res.status(404).json({ error: 'Device not found' });
  return res.status(204).end();
});
// @mcp rackbuilder_add_favorite
router.put('/devices/:id/favorite', requireRole('edit'), async (req, res) => {
  await addFavorite(user(req).id, id(req.params.id));
  return res.status(204).end();
});
router.delete('/devices/:id/favorite', requireRole('edit'), async (req, res) => {
  await db.delete(favorites).where(and(eq(favorites.userId, user(req).id), eq(favorites.deviceId, id(req.params.id))));
  return res.status(204).end();
});

// Device picture (optional "More" field): one PNG, JPEG or WebP up to 4 MB, checked, stored privately, shown to the team.
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
router.put('/devices/:id/image', requireRole('edit'), raw({ type: () => true, limit: 4 * 1024 * 1024 }), async (req, res) => {
  const deviceId = id(req.params.id);
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (!IMAGE_TYPES.includes(type)) throw new InputError('Use a PNG, JPEG or WebP picture');
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const [d] = await db.select().from(devices).where(eq(devices.id, deviceId));
  if (!d) throw new InputError('Device not found', 404);
  const asset = await makeAsset(user(req).id, bytes, type, `${d.manufacturer} ${d.model}`.slice(0, 200), null, true);
  const [updated] = await db.update(devices).set({ artworkUrl: assetUrl(asset.id), artworkProvenance: 'upload', updatedAt: new Date() })
    .where(eq(devices.id, deviceId)).returning();
  return res.json(deviceOut(updated!, false, user(req).role === 'admin'));
});
router.get('/assets/:id/content', requireRole('view'), async (req, res) => {
  const a = await ownedAsset(id(req.params.id), user(req).id, true);
  if (a.status !== 'ready') throw new InputError('Not available');
  const bytes = await readAsset(a);
  res.set({ 'Content-Type': a.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=300',
    'Content-Disposition': a.contentType.startsWith('image/') ? 'inline' : 'attachment' });
  res.send(bytes);
});

// The two rack settings (D-42): the vent gap above amps and the "heavy gear low" threshold.
// @mcp rackbuilder_settings
router.get('/settings', requireRole('view'), async (_req, res) => res.json(await getSettings()));
router.put('/settings', requireRole('manage'), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  return res.json(await saveSettings(parsed.data));
});

export default router;

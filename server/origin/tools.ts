import './spec-tools';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { auditLog, originDatasheets, originSavedConfigs as configs, type OriginSavedConfig } from '@shared/schema';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { getStorage } from '../platform/files';
import { loadPdfParse } from '../platform/pdf-parse';
import { configMetadata as metadata, revokeShare, insertConfig, ownedConfig, updateConfig } from './configs';
import { z } from 'zod';
import { badRequest, conflict, notFound } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { datasheetFiles, loadCatalog, speakerDetails } from './catalog';
import { calculateProject, checkMatching, findAmplifier, type Catalog } from './engine';

const productId = z.string().regex(/^[1-9]\d{0,9}$/).refine(id => Number(id) <= 2147483647)
  .describe('Exact string ID returned by origin_catalog.');
const quantity = z.number().int().min(1).max(500);
const selection = {
  speakerId: productId,
  impedanceMode: z.enum(['lowZ', 'hiZ']),
  tapWattage: z.number().positive().max(10000).nullish().describe('Required for hiZ. Use a listed transformer tap in watts.'),
};
const group = z.strictObject({
  ...selection, quantity,
  loZWattage: z.number().positive().max(10000).nullish().describe('Optional lowZ watts per speaker override.'),
  longWireRun: z.boolean().optional().describe('For lowZ runs of at least 100 feet.'),
});

// The engine skips unknown IDs and supplies a default tap. Fail closed for agents so
// an obsolete ID or incomplete request cannot silently produce an undersized design.
function selectedSpeaker(catalog: Catalog, input: Omit<z.infer<typeof group>, 'quantity'>) {
  const speaker = catalog.speakers.get(input.speakerId);
  if (!speaker) throw notFound('Speaker not found. Refresh origin_catalog.');
  if (input.impedanceMode === 'hiZ') {
    if (!speaker.hasHiZ || input.tapWattage == null || !speaker.hiZTaps.some(t => t.wattage === input.tapWattage))
      throw badRequest('Choose a supported hiZ tap from origin_catalog for speaker ' + speaker.id + '.');
    if (input.loZWattage != null || input.longWireRun) throw badRequest('Lo-Z overrides require lowZ mode.');
  } else if (!speaker.hasLowZ || input.tapWattage != null) {
    throw badRequest('Use a lowZ speaker without a transformer tap.');
  }
  return speaker;
}

const read = { module: 'origin', access: 'read', strictInput: true } as const;

registerTool({
  ...read, name: 'origin_catalog',
  description: 'Search Origin speakers or ProA amplifiers by model, series or manufacturer. Page using nextOffset. Supply id alone with kind for exact specs including a private datasheet path when available for a speaker.',
  input: {
    kind: z.enum(['speaker', 'amplifier']), id: productId.optional(), q: z.string().trim().min(1).max(120).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(), limit: z.number().int().min(1).max(50).optional(),
  },
  async handler({ kind, id, q, offset, limit }, { db }) {
    if (id && (q || offset !== undefined || limit !== undefined)) throw badRequest('Use kind and id alone for exact lookup.');
    if (id && kind === 'speaker') return { kind, item: await speakerDetails(db, Number(id)) };
    const catalog = await loadCatalog(db);
    if (id) {
      const item = catalog.amps.find(a => a.id === id);
      if (!item) throw notFound('Amplifier not found.');
      return { kind, item };
    }
    const products = kind === 'speaker' ? [...catalog.speakers.values()] : catalog.amps;
    const needle = q?.toLowerCase();
    const matches = products.filter(p => !needle || [p.name, p.series, p.manufacturer].some(s => s?.toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name) || Number(a.id) - Number(b.id));
    const start = offset ?? 0;
    const items = matches.slice(start, start + (limit ?? 20));
    const next = start + items.length;
    return { kind, items, total: matches.length, nextOffset: next < matches.length ? next : null };
  },
});

registerTool({
  ...read, name: 'origin_match',
  description: 'Check a specific Origin speaker against a ProA amplifier. Returns channel capacity, utilization, status and engine notes. Use origin_catalog IDs.',
  input: { ...selection, amplifierId: productId },
  async handler(args, { db }) {
    const catalog = await loadCatalog(db);
    const speaker = selectedSpeaker(catalog, args);
    const amp = catalog.amps.find(a => a.id === args.amplifierId);
    if (!amp) throw notFound('Amplifier not found.');
    return checkMatching(speaker, amp, args.impedanceMode, args.tapWattage ?? null);
  },
});

registerTool({
  ...read, name: 'origin_find_amplifier',
  description: 'Size a ProA amplifier rack for a single group of Origin speakers, with channel assignments and cost. For Dante, long runs or multiple groups use origin_calculate_project.',
  input: { ...selection, quantity },
  async handler(args, { db }) {
    const catalog = await loadCatalog(db);
    selectedSpeaker(catalog, args);
    return findAmplifier(catalog, args.speakerId, args.quantity, args.impedanceMode, args.tapWattage ?? null);
  },
});

registerTool({
  ...read, name: 'origin_calculate_project',
  description: 'Calculate an unsaved Origin multi-zone design with ProA channel assignments, loads, warnings and cost. Up to 500 speakers total. Use origin_catalog IDs. Defaults to price optimization without Dante.',
  input: {
    zones: z.array(z.strictObject({
      name: z.string().trim().min(1).max(120), speakerGroups: z.array(group).min(1).max(50),
    })).min(1).max(50),
    requireDante: z.boolean().optional(), optimizeFor: z.enum(['price', 'consolidation']).optional(),
  },
  async handler(args, { db }) {
    const groups = args.zones.flatMap(z => z.speakerGroups);
    if (groups.reduce((n, g) => n + g.quantity, 0) > 500) throw badRequest('At most 500 speakers per calculation.');
    const catalog = await loadCatalog(db);
    for (const g of groups) selectedSpeaker(catalog, g);
    const zones = args.zones.map(zone => ({
      name: zone.name, speakerGroups: zone.speakerGroups.map(g => ({ ...g, tapWattage: g.tapWattage ?? null })),
    }));
    return calculateProject(catalog, zones, args.requireDante, args.optimizeFor);
  },
});

const write = { module: 'origin', access: 'write', strictInput: true } as const;
const configId = z.number().int().min(1).max(2147483647);
const expectedVersion = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().trim().min(1).max(200);
const requestId = z.string().uuid().describe('Generate once for this operation and reuse on retry.');
const design = z.strictObject({
  zones: z.array(z.strictObject({
    name: z.string().trim().min(1).max(120),
    speakerGroups: z.array(group.extend({ tapVoltage: z.string().trim().min(1).max(30).nullish() })).min(1).max(50),
  })).min(1).max(50),
});
const filters = {
  q: z.string().trim().min(1).max(150).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
// Legacy UI projects can contain text-valued numbers and a cached calculation.
// Expose only the builder inputs, never an arbitrary stored JSON object or a share token.
const storedNumber = z.union([z.number(), z.string().max(30).regex(/^\d*(?:\.\d+)?$/)]).nullish();
const stored = z.object({ zones: z.array(z.object({
  name: z.string().max(300),
  speakerGroups: z.array(z.object({
    speakerId: z.string().max(30), quantity: storedNumber, impedanceMode: z.enum(['hiZ', 'lowZ']).optional(),
    tapWattage: storedNumber, tapVoltage: z.string().max(30).nullish(), loZWattage: storedNumber, longWireRun: z.boolean().optional(),
  })).max(500),
})).max(500) });

registerTool({
  ...read, name: 'origin_configs',
  description: 'List your own saved Origin designs by name, or use configId for exact zone inputs and version. Unsupported legacy data returns config=null. Includes shared status without access tokens. Duplicate shared designs before editing or use origin_revoke_share with explicit permission.',
  input: { ...filters, configId: configId.optional() },
  async handler({ configId, q, limit = 20, offset = 0 }, { db, principal }) {
    if (configId) {
      if (q || offset) throw badRequest('Use configId alone for exact lookup.');
      const [row] = await db.select().from(configs).where(ownedConfig(principal.userId, configId));
      if (!row) throw notFound('Config not found');
      const parsed = stored.safeParse(row.config);
      return { ...metadata(row), config: parsed.success ? parsed.data : null };
    }
    const rows = await db.select().from(configs).where(and(eq(configs.userId, principal.userId),
      q ? ilike(configs.name, '%' + q.replace(/[%_\\]/g, c => '\\' + c) + '%') : undefined,
    )).orderBy(desc(configs.updatedAt), desc(configs.id)).limit(limit + 1).offset(offset);
    return { items: rows.slice(0, limit).map(metadata), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

type Save = { name: string; config: z.infer<typeof design>; requestId: string };
type Duplicate = { configId: number; expectedVersion: string; requestId: string };
type Update = { configId: number; expectedVersion: string; name?: string; config?: Save['config'] };
async function save(args: Save | Duplicate | Update, { db, principal, req }: ToolContext) {
  const owner = principal.userId;
  return db.transaction(async tx => {
    const action = !('configId' in args) ? 'config.created' : 'requestId' in args ? 'config.duplicated' : 'config.updated';
    // Serial IDs belong to the app. Serialize retry claims and store the request
    // fingerprint alongside the record ID in the same transaction as the write.
    const key = 'requestId' in args ? sha256(owner + ':' + args.requestId.toLowerCase()) : null;
    const fingerprint = sha256(JSON.stringify(args));
    if (key) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'origin:' + key}))`);
      const [prior] = await tx.select({ entityId: auditLog.entityId, after: auditLog.after }).from(auditLog)
        .where(and(eq(auditLog.actorUserId, owner), eq(auditLog.module, 'origin'), eq(auditLog.entity, 'config'),
          sql`${auditLog.after}->>'requestKey' = ${key}`)).limit(1);
      if (prior) {
        if ((prior.after as { fingerprint: string }).fingerprint !== fingerprint) throw conflict('This requestId was already used with different inputs.');
        const [row] = await tx.select().from(configs).where(ownedConfig(owner, Number(prior.entityId)));
        if (!row) throw conflict('The saved design no longer exists.');
        return { ...metadata(row), replayed: true };
      }
    }
    let original: OriginSavedConfig | undefined;
    if ('configId' in args) {
      [original] = await tx.select().from(configs).where(ownedConfig(owner, args.configId)).for('update');
      if (!original) throw notFound('Config not found');
      if (metadata(original).version !== args.expectedVersion) throw conflict('Design changed. Read it again with origin_configs.', 'stale');
      if (!key && original.shareToken) throw conflict('Duplicate shared designs before editing.');
    }
    if ('config' in args && args.config) {
      const groups = args.config.zones.flatMap(z => z.speakerGroups);
      if (groups.reduce((n, g) => n + g.quantity, 0) > 500) throw badRequest('At most 500 speakers per design.');
      const catalog = await loadCatalog(tx);
      for (const g of groups) {
        const speaker = selectedSpeaker(catalog, g);
        if (g.tapVoltage && !speaker.hiZTaps.some(t => t.voltage === g.tapVoltage && t.wattage === g.tapWattage))
          throw badRequest('Choose a listed voltage and tap pair.');
      }
    }
    let row: OriginSavedConfig;
    if (!('configId' in args)) row = await insertConfig(tx, owner, args.name, args.config);
    else if ('requestId' in args) row = await insertConfig(tx, owner, original!.name + ' (Copy)', original!.config);
    else {
      if (!args.name && !args.config) throw badRequest('Specify a name or design.');
      row = await updateConfig(tx, owner, args.configId, { name: args.name, config: args.config });
    }
    const result = metadata(row);
    await audit(tx, req, {
      module: 'origin', action, entity: 'config', entityId: String(row.id),
      before: original && { id: original.id, version: metadata(original).version },
      after: { requestKey: key, fingerprint, version: result.version },
    });
    return { ...result, replayed: false };
  });
}

registerTool({
  ...write, name: 'origin_save_config',
  description: 'Save a new private Origin design with validated zones and at most 500 speakers. Reuse requestId on retry. Read back using origin_configs.',
  input: { name, config: design, requestId }, handler: save,
});
registerTool({
  ...write, name: 'origin_duplicate_config',
  description: 'Make a private copy of your own saved design without its share link or CRM job. Use the current version and reuse requestId on retry.',
  input: { configId, expectedVersion, requestId }, handler: save,
});
registerTool({
  ...write, name: 'origin_update_config',
  description: 'Rename your own private design or replace all zones. A zones replacement clears cached results. Read the latest version with origin_configs first and after a conflict.',
  input: { configId, expectedVersion, name: name.optional(), config: design.optional() }, handler: save,
});

const isPdf = (filename: string) => filename.endsWith('.pdf') && !filename.includes('..') && !/[\\/]/.test(filename);
registerTool({
  ...read, name: 'origin_datasheets',
  description: 'Search stored Origin PDF filenames, or list upload metadata records. Only stored PDFs can be read with origin_read_datasheet.',
  input: { ...filters, source: z.enum(['pdf', 'uploads']).optional() },
  async handler({ q, source = 'pdf', limit = 20, offset = 0 }, { db }) {
    const rows = source === 'pdf'
      ? (await datasheetFiles(db)).filter(f => isPdf(f.filename)).map(f => ({ id: f.id, filename: f.filename, size: f.size }))
      : await db.select({ id: originDatasheets.id, filename: originDatasheets.filename, type: originDatasheets.type,
        status: originDatasheets.status, createdAt: originDatasheets.createdAt }).from(originDatasheets);
    const matches = rows.filter(row => !q || row.filename.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => a.filename.localeCompare(b.filename) || String(a.id).localeCompare(String(b.id)));
    return { source, items: matches.slice(offset, offset + limit), total: matches.length, nextOffset: offset + limit < matches.length ? offset + limit : null };
  },
});
registerTool({
  ...read, name: 'origin_read_datasheet',
  description: 'Read one text page from a stored Origin PDF by exact fileId from origin_datasheets. Page numbering starts at 1. Images and diagrams require separate visual review.',
  input: { fileId: z.string().uuid(), page: z.number().int().min(1).max(10000).optional(), offset: filters.offset },
  async handler({ fileId, page = 1, offset = 0 }, { db }) {
    const file = (await datasheetFiles(db)).find(f => f.id === fileId && isPdf(f.filename));
    if (!file) throw notFound('Datasheet not found.');
    if (file.size > 20 * 1024 * 1024) throw badRequest('Use the authenticated file path for PDFs over 20 MB.');
    const bytes = await getStorage().get(file.storageKey).catch(() => null);
    if (!bytes) throw notFound('Datasheet not found.');
    try {
      const { PDFParse } = await loadPdfParse();
      const parser = new PDFParse({ data: new Uint8Array(bytes), verbosity: 0 });
      try {
        const result = await parser.getText({ partial: [page] });
        const text = result.pages.find(p => p.num === page)?.text ?? '';
        if (page > result.total) throw new Error('Invalid page');
        const next = offset + 12000;
        return { fileId, filename: file.filename, page, pageCount: result.total, text: text.slice(offset, next), nextOffset: next < text.length ? next : null };
      } finally { await parser.destroy(); }
    } catch { throw badRequest('Unable to read that PDF page. Verify the page number and file.'); }
  },
});

registerTool({
  ...write, name: 'origin_revoke_share',
  description: 'Disable the current public link for your own design only when explicitly requested. Use the version from origin_configs. An already private design remains unchanged. Never returns a link.',
  input: { configId, expectedVersion },
  async handler({ configId, expectedVersion }, { db, req }) {
    return revokeShare(db, req, configId, expectedVersion);
  },
});

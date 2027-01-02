import { z } from 'zod';
import { assessMediaBox, coverClearance, arrangeMediaBox, mediaBoxDocSchema } from '@shared/media-box';
import { mediaBoxCatalog } from '@shared/media-box-catalog';
import { registerTool } from '../platform/mcp';
import { mediaBoxLibrary } from './lib/media-box-library';
import { changeMediaBox, copyBox, getMediaBox, listMediaBoxes, mediaBoxHistory, newBox, restoreBox, saveBox, version } from './lib/media-boxes';

const read = { module: 'rackbuilder', access: 'read', strictInput: true } as const;
const write = { ...read, access: 'write' } as const;
const boxId = z.string().uuid();
const search = { jobId: z.string().uuid().optional(), q: z.string().trim().min(1).max(100).optional() };

registerTool({
  ...read, name: 'rackbuilder_media_boxes',
  description: 'List in-wall media boxes by core job ID or search box, job, address or customer. Includes item count, enclosure model, last edit, version and lock status.',
  input: search,
  handler: (args, ctx) => listMediaBoxes(ctx.db, args.jobId, args.q),
});
registerTool({
  ...read, name: 'rackbuilder_media_box_get',
  description: 'Read an in-wall media box at its current or specified saved version, with dimensions in inches, items, ports, wiring, fit checks, a versioned labels PDF link and optional history. Use viewingLockedBy, viewingCreatedAt and viewingCreatedBy for historical snapshots. Confirm viewingVersion equals version before editing.',
  input: { boxId, version: version.optional(), history: z.boolean().optional() },
  async handler(args, { db }) {
    const view = await getMediaBox(db, args.boxId, args.version);
    const labelsPdf = '/api/rackbuilder/media-boxes/' + view.id + '/labels.pdf?version=' + view.viewingVersion;
    return { ...view, labelsPdf, coverGapIn: coverClearance(view.doc), assessment: assessMediaBox(view.doc), ...(args.history && { history: await mediaBoxHistory(db, args.boxId) }) };
  },
});
registerTool({
  ...read, name: 'rackbuilder_media_box_library',
  description: 'Find enclosure or part choices including templates, dimensions in inches, sources and ports. Use enclosures or parts for editor choices, catalog for product data and equipment for assigned project lines, quantities and reserved units. Supply jobId and Projects read access for job items. Confirm usable dimensions and plug depth before reporting a fit.',
  input: { ...search, source: z.enum(['catalog', 'equipment', 'enclosures', 'parts']), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(100).optional() },
  async handler({ source, q, jobId, offset = 0, limit = 25 }, { db, principal }) {
    const data = await mediaBoxLibrary(db, principal, jobId);
    const choices = source === 'enclosures' || source === 'parts'
      ? mediaBoxCatalog([...data.catalog, ...data.equipment])[source === 'enclosures' ? 'boxes' : 'parts']
      : data[source];
    const rows = choices.filter(row => !q || [row.name, row.model, row.location, 'brand' in row && row.brand,
      'manufacturer' in row && row.manufacturer, 'partNumber' in row && row.partNumber].filter(Boolean).join(' ').toLowerCase().includes(q.toLowerCase()));
    return { total: rows.length, items: rows.slice(offset, offset + limit), nextOffset: rows.length > offset + limit ? offset + limit : null };
  },
});
registerTool({
  ...read, name: 'rackbuilder_media_box_assess',
  description: 'Check a proposed enclosure layout without saving. Optionally auto-arrange first. Dimensions in inches. Include actual housing, mounting, port, plug and cable bend clearances. Unknown dimensions require review. coverGapIn is the remaining measured depth under the cover, negative for interference, null for missing measurements.',
  input: { doc: mediaBoxDocSchema, arrange: z.boolean().optional() },
  async handler({ doc, arrange }) {
    const checked = arrange ? arrangeMediaBox(doc) : doc;
    return { doc: checked, coverGapIn: coverClearance(checked), assessment: assessMediaBox(checked) };
  },
});
registerTool({
  ...write, name: 'rackbuilder_media_box_create',
  description: 'Create an unlocked media box for the exact core job ID. Read project equipment before assigning projectItemId and one-based unit. Does not change purchases, inventory or install status.',
  input: newBox.shape,
  handler: (input, { db, req }) => changeMediaBox(db, req, { action: 'create', input }),
});
registerTool({
  ...write, name: 'rackbuilder_media_box_save',
  description: 'Save a complete unlocked media box as a new version. Get the current version first and preserve all unspecified parts, measurements and connections. Re-read on a conflict.',
  input: { boxId, ...saveBox.shape },
  handler: ({ boxId, ...input }, { db, req }) => changeMediaBox(db, req, { action: 'save', id: boxId, input }),
});
registerTool({
  ...write, name: 'rackbuilder_media_box_restore',
  description: 'Restore a saved version of an unlocked media box as a new revision, preserving history. Use the latest expectedVersion and the historical version to restore.',
  input: { boxId, ...restoreBox.shape },
  handler: ({ boxId, ...input }, { db, req }) => changeMediaBox(db, req, { action: 'restore', id: boxId, input }),
});
registerTool({
  ...write, name: 'rackbuilder_media_box_duplicate',
  description: 'Duplicate a media box on the same job, optionally from a historical version. Keeps dimensions and wiring. Clears assigned project units, installation lock, cable tests and test notes.',
  input: { boxId, ...copyBox.shape },
  handler: ({ boxId, ...input }, { db, req }) => changeMediaBox(db, req, { action: 'duplicate', id: boxId, input }),
});
registerTool({
  ...write, name: 'rackbuilder_media_box_lock',
  description: 'Lock the reviewed current version for installation only on explicit instruction. Requires a successful fit check without conflicting project unit assignments.',
  input: { boxId, expectedVersion: version },
  handler: ({ boxId, ...input }, { db, req }) => changeMediaBox(db, req, { action: 'lock', id: boxId, input }),
});
registerTool({
  ...write, name: 'rackbuilder_media_box_unlock',
  description: 'Reopen a locked media box only on explicit manager instruction. Requires Rack Builder manage access. Existing floor plan links remain pinned to their saved version.',
  input: { boxId, expectedVersion: version },
  permitted: p => p.access.rackbuilder === 'manage',
  handler: ({ boxId, ...input }, { db, req }) => changeMediaBox(db, req, { action: 'unlock', id: boxId, input }),
});

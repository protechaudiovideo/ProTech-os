// The apps whose files move (docs/phase-6-plan.md "Files"): which paths each export may send, the size cap,
// the storage key the module reads each file from, and where the module's rows reference files (for the
// "referenced but never arrived" check). The export script (server/assets/datamove/export-files.cjs) lists
// the same folders; this file is the server's own, authoritative copy of the rules.
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';

const MB = 1024 * 1024;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

export interface FileApp {
  key: string;
  label: string;
  /** Where the files are in the Replit app, for the page. */
  where: string;
  /** Folders (relative to the app's storage folder) the export reads. */
  prefixes: string[];
  /** Exact path shapes accepted; anything else is refused. */
  patterns: RegExp[];
  maxBytes: number;
  /** The ProTech OS storage key for an accepted path (the module reads the file from there). */
  storageKey(path: string): string;
  /** Storage keys the module's rows reference, plus references that are not in file storage at all. */
  references(db: Db): Promise<{ keys: Map<string, string>; elsewhere: string[] }>;
}

async function column(db: Db, query: ReturnType<typeof sql>): Promise<string[]> {
  const res = await db.execute<{ v: string | null }>(query);
  return res.rows.map((r) => r.v).filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** "/objects/<rel>" (the Replit apps' object path) → "<module>/<rel>". Already-mapped keys pass through. */
export function keyFromObjectPath(module: string, ref: string): string | null {
  if (ref.startsWith(`${module}/`)) return ref;
  if (ref.startsWith('/objects/')) return `${module}/${ref.slice('/objects/'.length)}`;
  return null;
}

export const FILE_APPS: FileApp[] = [
  {
    key: 'projects',
    label: 'Projects',
    where: 'Replit file storage: manuals/ and project-documents/',
    prefixes: ['manuals/', 'project-documents/'],
    patterns: [/^manuals\/[A-Za-z0-9][A-Za-z0-9._-]{0,499}$/, /^project-documents\/[A-Za-z0-9_-]{1,100}\/[A-Za-z0-9][A-Za-z0-9._-]{0,599}$/],
    // Projects' manuals and documents are 50 MB at most (the app's upload limits).
    maxBytes: 50 * MB,
    // server/projects/replit_integrations/object_storage.ts keeps every object under projects/<object name>.
    storageKey: (p) => `projects/${p}`,
    async references(db) {
      const keys = new Map<string, string>();
      const elsewhere: string[] = [];
      for (const url of await column(db, sql`select file_url as v from projects.product_manuals`)) {
        if (url.startsWith('/os-manuals/')) keys.set(`projects/${url.slice('/os-manuals/'.length)}`, `manual ${url}`);
        else if (url.startsWith('/uploads/')) elsewhere.push(`manual ${url} (on the old app's own disk)`);
      }
      for (const k of await column(db, sql`select storage_key as v from projects.project_documents`)) keys.set(`projects/${k}`, `project document ${k}`);
      return { keys, elsewhere };
    },
  },
  {
    key: 'protrack',
    label: 'ProTrack',
    where: 'Replit file storage: package photos in uploads/',
    prefixes: ['uploads/'],
    patterns: [new RegExp(`^uploads/${UUID}$`)],
    maxBytes: 25 * MB,
    // server/protrack/objects.ts: protrack/objects/uploads/<id>, id lowercased.
    storageKey: (p) => `protrack/objects/${p.toLowerCase()}`,
    async references(db) {
      const keys = new Map<string, string>();
      const elsewhere: string[] = [];
      const refs = [
        ...(await column(db, sql`select unnest(photos) as v from protrack.packages`)),
        ...(await column(db, sql`select photo_url as v from protrack.unassigned_photos`)),
      ];
      for (const ref of refs) {
        if (/^\/objects\/uploads\//i.test(ref)) keys.set(`protrack${ref.toLowerCase()}`, `photo ${ref}`);
        else elsewhere.push(`photo ${ref}`);
      }
      return { keys, elsewhere };
    },
  },
  {
    key: 'rackbuilder',
    label: 'Rack Builder',
    where: 'Replit file storage: verified/ and uploads/ (artwork, imports)',
    prefixes: ['verified/', 'uploads/'],
    patterns: [new RegExp(`^(verified|uploads)/${UUID}$`)],
    // The app refuses files over 10 MB (server/rackbuilder/lib/private-assets.ts).
    maxBytes: 10 * MB,
    // assets.object_path holds the storage key: the app's /objects/verified/<id> becomes rackbuilder/verified/<id>.
    storageKey: (p) => `rackbuilder/${p}`,
    async references(db) {
      const keys = new Map<string, string>();
      const elsewhere: string[] = [];
      for (const ref of await column(db, sql`select object_path as v from rackbuilder.assets`)) {
        const key = keyFromObjectPath('rackbuilder', ref);
        if (key) keys.set(key, `asset ${ref}`);
        else elsewhere.push(`asset ${ref}`);
      }
      return { keys, elsewhere };
    },
  },
  {
    key: 'sign',
    label: 'Sign',
    where: 'Replit file storage: agreements/ (original, prepared and signed PDFs, signatures, certificates)',
    prefixes: ['agreements/'],
    patterns: [/^agreements\/[A-Za-z0-9_-]{1,100}\.(pdf|png|docx)$/],
    // Sign reads stored files up to 30 MB (server/sign/files.ts fileBytes).
    maxBytes: 30 * MB,
    // server/sign/files.ts: sign/agreements/<id>.<ext>; the app's rows said /objects/agreements/<id>.<ext>.
    storageKey: (p) => `sign/${p}`,
    async references(db) {
      const keys = new Map<string, string>();
      const elsewhere: string[] = [];
      const refs = [
        ...(await column(db, sql`select unnest(array[original_key, prepared_key, final_key, certificate_key]) as v from sign.documents`)),
        ...(await column(db, sql`select value as v from sign.fields where value like 'sign/%' or value like '/objects/%'`)),
        ...(await column(db, sql`select (regexp_matches(data::text, '"((?:sign|/objects)/agreements/[^"]+)"', 'g'))[1] as v from sign.templates`)),
      ];
      for (const ref of refs) {
        const key = keyFromObjectPath('sign', ref);
        if (key) keys.set(key, `Sign file ${ref}`);
        else elsewhere.push(`Sign file ${ref}`);
      }
      return { keys, elsewhere };
    },
  },
  {
    key: 'inventory',
    label: 'Inventory',
    where: "The app's own uploads/ folder (item photos)",
    prefixes: [''],
    // The names Inventory serves (server/inventory/routes.ts GET /uploads/:file).
    patterns: [/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}\.(png|jpe?g|webp|gif)$/i],
    maxBytes: 10 * MB,
    storageKey: (p) => `inventory/uploads/${p}`,
    async references(db) {
      const keys = new Map<string, string>();
      const elsewhere: string[] = [];
      for (const url of await column(db, sql`select image_url as v from inventory.items`)) {
        if (url.startsWith('/uploads/') && !url.slice('/uploads/'.length).includes('/')) keys.set(`inventory${url}`, `item photo ${url}`);
        else elsewhere.push(`item photo ${url}`);
      }
      return { keys, elsewhere };
    },
  },
];

export function getFileApp(key: string): FileApp | undefined {
  return FILE_APPS.find((a) => a.key === key);
}

/** Why a path is refused for this app, or null when it is accepted. */
export function refusePath(app: FileApp, path: unknown): string | null {
  if (typeof path !== 'string' || !path) return 'No file path.';
  if (path.length > 700) return 'The file path is too long.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path) || path.startsWith('/') || path.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    return 'Not a plain file path.';
  }
  if (!app.patterns.some((re) => re.test(path))) return `Not one of ${app.label}'s file folders (${app.prefixes.filter(Boolean).join(', ') || 'uploads/'}).`;
  return null;
}

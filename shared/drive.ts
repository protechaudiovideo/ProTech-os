// Files (docs/features/files.md): what the server sends and the client shows. A place in Files is addressed by a
// "location" string:
//   root                 the top level (company folders, then Customers)
//   customers            every customer (each one's folder exists without anyone making it)
//   folder:<uuid>        a folder (company, or one made inside a customer's or job's folder)
//   customer:<uuid>      a customer's folder
//   job:<uuid>           a job's folder
export const TRASH_DAYS = 30;
/** Files up to this size go through the server; bigger ones go from the browser straight to Vercel Blob. */
export const DRIVE_SERVER_UPLOAD_BYTES = 4 * 1024 * 1024;
/** The largest file Files accepts (videos of a finished install, big PDFs). */
export const DRIVE_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export type DriveLocation = 'root' | 'customers' | `folder:${string}` | `customer:${string}` | `job:${string}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseLocation(value: unknown): { kind: 'root' } | { kind: 'customers' } | { kind: 'folder' | 'customer' | 'job'; id: string } | null {
  if (value === 'root' || value === undefined || value === null || value === '') return { kind: 'root' };
  if (value === 'customers') return { kind: 'customers' };
  if (typeof value !== 'string') return null;
  const m = /^(folder|customer|job):(.+)$/.exec(value);
  if (!m || !UUID.test(m[2]!)) return null;
  return { kind: m[1] as 'folder' | 'customer' | 'job', id: m[2]!.toLowerCase() };
}

export interface DriveCrumb { label: string; at: DriveLocation }

export interface DriveFolderEntry {
  /** Where opening it goes. */
  at: DriveLocation;
  id: string | null;
  name: string;
  kind: 'folder' | 'customer' | 'job' | 'customers';
  adminsOnly: boolean;
  updatedAt: string | null;
  /** Folders people made can be renamed, moved and trashed; customer and job folders cannot. */
  canEdit: boolean;
}

export interface DriveFileEntry {
  id: string;
  name: string;
  contentType: string;
  size: number;
  updatedAt: string;
  uploadedByName: string | null;
  canEdit: boolean;
  /** Read through the server, which checks access on every request. */
  url: string;
}

/** A document another module already keeps for this customer or job, shown read-only ("From Sign"). */
export interface DriveLinkedEntry {
  id: string;
  name: string;
  contentType: string;
  size: number | null;
  updatedAt: string | null;
  source: string;
  /** Where the record lives in its own module, when there is a page for it. */
  sourceHref: string | null;
  note: string | null;
  url: string;
}

export interface DriveListing {
  at: DriveLocation;
  name: string;
  kind: 'root' | 'customers' | 'folder' | 'customer' | 'job';
  folderId: string | null;
  adminsOnly: boolean;
  breadcrumbs: DriveCrumb[];
  /** Add files and make folders here. */
  canUpload: boolean;
  /** Admins can mark a company folder "admins only". */
  canSetAdminsOnly: boolean;
  folders: DriveFolderEntry[];
  files: DriveFileEntry[];
  linked: DriveLinkedEntry[];
}

export interface DriveTrashEntry {
  type: 'file' | 'folder';
  id: string;
  name: string;
  contentType: string | null;
  size: number | null;
  deletedAt: string;
  deletedByName: string | null;
  /** Where it was: "Customers › Smith Residence". */
  where: string;
  purgeOn: string;
}

export interface DriveSearchHit {
  type: 'file' | 'folder';
  id: string | null;
  name: string;
  at: DriveLocation;
  where: string;
  contentType: string | null;
  size: number | null;
  url: string | null;
}

export type DriveUploadPlan =
  | { id: string; mode: 'server'; url: string }
  | { id: string; mode: 'direct'; pathname: string; clientToken: string; completeUrl: string };

/** Whether the browser can show a file in the page. */
export function previewKind(contentType: string): 'image' | 'pdf' | 'video' | 'audio' | null {
  if (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(contentType)) return 'image';
  if (contentType === 'application/pdf') return 'pdf';
  if (/^video\/(mp4|webm|quicktime)$/i.test(contentType)) return 'video';
  if (/^audio\/(mpeg|mp4|m4a|x-m4a|wav|webm|ogg|aac)$/i.test(contentType)) return 'audio';
  return null;
}

export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\\/\u0000-\u001f\u007f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 200);
}

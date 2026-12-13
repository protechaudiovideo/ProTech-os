// STUB of the Photos module's contract (the F2 Photos build implements this file; its real version replaces this
// one at merge). The CompanyCam move (server/datamove/companycam/*) writes photos only through these two functions.
// Until the real module is here, both throw, so the move records each photo as failed instead of losing it.
import type { Db } from '../db';

export interface PhotoBlob { data: Buffer; contentType: string }
export interface PhotoInput {
  jobId: string | null; customerId: string | null;
  takenAt: Date; takenByUserId?: string | null; takenByName?: string | null;
  caption?: string | null; tags?: string[]; lat?: number | null; lng?: number | null;
  source: 'app' | 'companycam'; sourceRef?: string | null;          // e.g. 'companycam:photo:<id>'
  original: PhotoBlob;                                               // the full photo
  display?: PhotoBlob | null; thumbnail?: PhotoBlob | null;          // smaller copies if the caller already has them
  annotated?: PhotoBlob | null;                                      // a marked-up render, if any
  extra?: Record<string, unknown>;                                   // anything else worth keeping (comments, original URLs)
}

const NOT_HERE = 'The Photos module is not in this build yet (server/photos/api.ts is a stub), so photos cannot be stored.';

/** Stores the photo's files and row. Idempotent on (source, sourceRef): a second call returns the same photo. */
export async function savePhoto(_db: Db, _input: PhotoInput): Promise<{ photoId: string; created: boolean }> {
  throw new Error(NOT_HERE);
}

/** Whether a photo with this (source, sourceRef) is already stored. */
export async function photoExists(_db: Db, _source: 'app' | 'companycam', _sourceRef: string): Promise<boolean> {
  throw new Error(NOT_HERE);
}

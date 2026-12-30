import { z } from 'zod';
import { fieldPrivate } from '../field-visits';
import type { PhotoView } from '../photos';

export interface ProjectNote {
  id: string;
  projectId: string;
  author: string;
  createdAt: string;
  body: string;
  photos: PhotoView[];
  voiceId: string | null;
}
export interface ProjectNoteDestination { projectId: string; projectName: string }
export interface ProjectNotePage { data: ProjectNote[]; total: number }

export const PROJECT_NOTE_MAX_PHOTOS = 12;
export const PROJECT_NOTE_MAX_BODY = 16_000;
const projectId = z.string().trim().min(1).max(255).refine(s => !s.includes('\0'))
  .describe('Exact materials project ID from projects_list_projects.');
const uuid = z.string().uuid().toLowerCase();
const limit = z.number().int().min(1).max(100);
const offset = z.number().int().min(0).max(10_000_000);
export const noteFilter = z.strictObject({ projectId, limit: limit.optional(), offset: offset.optional() });
export const noteQuery = noteFilter.extend({
  limit: z.coerce.number().pipe(limit).optional(), offset: z.coerce.number().pipe(offset).optional(),
});
export const noteDestinationQuery = z.strictObject({ photoId: uuid });
const privateDetails = /\b(?:confidential|off the record|do not share|private (?:notes?|comments?)|(?:gate|security|door|entry|alarm|garage|access|lock|keypad) (?:codes?|keys?|pin|combo|combination)|(?:wi-?fi|network) (?:key|login|passphrase)|ssid|paychecks?|salary|credit card|card number|bank account|balance due)\b|\bpin\s*(?:is|:|=|\d)/i;
export const noteInput = z.strictObject({
  requestId: uuid.describe('A new UUID per post, kept for identical retries only.'),
  projectId,
  body: z.string().trim().max(PROJECT_NOTE_MAX_BODY).refine(value => {
    const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ');
    return !text.includes('\0') && !fieldPrivate.test(text) && !privateDetails.test(text);
  }, 'Keep prices, private links and credentials out of project notes.'),
  photoIds: z.array(uuid).max(PROJECT_NOTE_MAX_PHOTOS)
    .refine(ids => new Set(ids).size === ids.length, 'Choose each photo only once.'),
  voiceId: uuid.optional(),
}).refine(v => !!(v.body || v.photoIds.length || v.voiceId), 'Write a note, add a photo or record a voice note.');
export type ProjectNoteInput = z.infer<typeof noteInput>;

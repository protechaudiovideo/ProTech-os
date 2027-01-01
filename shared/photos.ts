// Photos (docs/features/photos.md): sizes, the markup format and the upload framing shared by the browser and the
// server. The browser makes every copy (original ≤ 2560 px, display ≈ 1600 px, thumbnail ≈ 400 px, the marked-up
// render), so the server never resizes an image and each upload stays under the 4 MB request limit.
import { z } from 'zod';
import { DEVICE_MAP } from './layout/devices';

export const PHOTO_SIZES = { original: 2560, display: 1600, thumb: 400 } as const;
export const PHOTO_QUALITY = 0.85;
/** One upload (all copies plus the details) stays under this many bytes (the server's limit is 4 MB). */
export const PHOTO_UPLOAD_BUDGET = 3_900_000;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'] as const;

export const VIDEO_SECONDS = 300;
export const VIDEO_MAX_BYTES = 64 * 1024 * 1024;
// Leave room below Vercel's request limit. Small clips stay in the original framed upload.
export const VIDEO_PART_BYTES = 3 * 1024 * 1024;
export const VIDEO_TYPES = ['video/mp4', 'video/webm'] as const;
export type VideoType = (typeof VIDEO_TYPES)[number];
export const isVideoType = (value: unknown): value is VideoType => VIDEO_TYPES.some(type => type === value);

/** Markup colors (red, yellow, green, blue, white, black). */
export const MARKUP_COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff', '#111111'] as const;
/** Stroke widths as a fraction of the photo's longer side (small, medium, large). */
export const MARKUP_WIDTHS = [0.004, 0.008, 0.014] as const;

const num = z.number().finite().min(-1).max(2);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const width = z.number().positive().max(0.1);
const angle = z.number().min(-180).max(180).optional();
/**
 * One drawn shape. Coordinates are fractions of the photo's width and height (0..1), so the drawing fits any copy
 * of the photo. Width is a fraction of the longer side (text height is 5 × w and icon size is w).
 * Angle is clockwise in degrees around the mark's center. Older marks default to zero degrees.
 */
export const markupShapeSchema = z.discriminatedUnion('t', [
  z.object({ t: z.enum(['pen', 'highlighter']), c: color, w: width, angle, pts: z.array(num).min(2).max(20_000) }),
  z.object({ t: z.enum(['line', 'arrow', 'rect', 'circle']), c: color, w: width, angle, x1: num, y1: num, x2: num, y2: num }),
  z.object({ t: z.literal('text'), c: color, w: width, x: num, y: num, text: z.string().min(1).max(200), angle }),
  z.object({
    t: z.literal('icon'), c: color, w: z.number().positive().max(0.5), x: num, y: num, angle,
    labelScale: z.number().min(0.5).max(2).optional(),
    key: z.string().max(80).refine((key) => Object.prototype.hasOwnProperty.call(DEVICE_MAP, key)),
  }),
]);
/**
 * Crop and rotate (PHO-036): the photo is first turned clockwise by `rotate` degrees, then cut to `crop` (fractions
 * of the turned photo). The shapes are then fractions of that edited frame, so text stays upright. Version 1 had
 * only shapes (no crop, no turn) and still reads the same.
 */
export const MARKUP_ROTATIONS = [0, 90, 180, 270] as const;
const frac = z.number().finite().min(0).max(1);
export const markupCropSchema = z.object({ x: frac, y: frac, w: z.number().finite().min(0.02).max(1), h: z.number().finite().min(0.02).max(1) })
  .refine((c) => c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001, 'The crop must stay inside the photo.');
export const markupSchema = z.object({
  v: z.union([z.literal(1), z.literal(2)]),
  shapes: z.array(markupShapeSchema).max(500),
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  crop: markupCropSchema.nullable().optional(),
});
export type MarkupShape = z.infer<typeof markupShapeSchema>;
export type Markup = z.infer<typeof markupSchema>;
export type MarkupCrop = z.infer<typeof markupCropSchema>;
export type MarkupRotation = (typeof MARKUP_ROTATIONS)[number];

/** Whether a saved edit changes anything (shapes, a turn or a crop smaller than the whole photo). */
export function markupChangesPhoto(m: Pick<Markup, 'shapes' | 'rotate' | 'crop'>) {
  const c = m.crop;
  const cropped = !!c && (c.x > 0.0005 || c.y > 0.0005 || c.w < 0.999 || c.h < 0.999);
  return m.shapes.length > 0 || (m.rotate ?? 0) !== 0 || cropped;
}

export const PHOTO_TAG_MAX = 40;
export const normalizeTag = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, PHOTO_TAG_MAX);
export const tagsSchema = z.array(z.string().max(80)).max(30).transform((ts) => [...new Set(ts.map(normalizeTag).filter(Boolean))]);

/** The details sent with an upload from the app (the first part of the framed body). */
export const uploadMetaSchema = z.object({
  clientId: z.string().uuid(),
  jobId: z.string().uuid().nullable(),
  customerId: z.string().uuid().nullable(),
  takenAt: z.string().datetime({ offset: true }).nullable(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  caption: z.string().max(2000).nullable().optional(),
  tags: tagsSchema.optional(),
  filename: z.string().max(200).optional(),
  markup: markupSchema.optional(),
  durationMs: z.number().int().positive().max(VIDEO_SECONDS * 1000).optional(),
  video: z.object({ type: z.enum(VIDEO_TYPES), size: z.number().int().min(VIDEO_PART_BYTES + 1).max(VIDEO_MAX_BYTES) }).optional(),
  parts: z.array(z.object({ name: z.enum(['original', 'display', 'thumbnail', 'annotated']), type: z.string().max(60), size: z.number().int().min(1) })).min(1).max(4),
});
export type UploadMeta = z.infer<typeof uploadMetaSchema>;

/**
 * Framed body: 4-byte big-endian length of the JSON details, the JSON (UTF-8), then each part's bytes in the order
 * the details list them. One request carries a photo and all its copies, so a retry is all or nothing.
 */
export function frameHeader(meta: unknown): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + json.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  return out;
}

/** The photo list as the API returns it (no prices or money anywhere in Photos). */
export interface PhotoView {
  id: string;
  jobId: string | null; jobName: string | null;
  customerId: string | null; customerName: string | null;
  takenAt: string; takenById: string | null; takenByName: string | null;
  caption: string | null; tags: string[];
  lat: number | null; lng: number | null;
  source: 'app' | 'companycam';
  width: number | null; height: number | null;
  hasMarkup: boolean;
  /** Clips use the original for playback and JPEG posters for display and thumb. */
  videoType?: VideoType;
  durationMs?: number;
  deletedAt: string | null;
  canEdit: boolean;
  urls: { thumb: string; display: string; original: string; appOriginal?: string; annotated: string | null };
}

import { z } from "zod";
import type { LunchRecord } from "./paid-lunch";

// Only the reviewed timeline crosses the device boundary. No location samples,
// site IDs, addresses, worker selector, rates or punch mutation fields.
const instant = z.iso.datetime({ offset: true })
  .refine(value => Number.isFinite(Date.parse(value)))
  .transform(value => new Date(value).toISOString());
const text = z.string().trim().max(240).refine(value =>
  !/[\p{Cc}]/u.test(value) && !/-?\d{1,3}\.\d{3,}\s*[,; ]\s*-?\d{1,3}\.\d{3,}/.test(value));

export const fieldDaySubmission = z.strictObject({
  id: z.uuid().toLowerCase(),
  start: instant,
  end: instant,
  confirmed: z.literal(true),
  interruption: z.boolean(),
  lunchStart: instant.nullish().default(null),
  lunchMinutes: z.number().int().min(0).max(1440),
  segments: z.array(z.strictObject({
    start: instant,
    activity: z.enum(["drive", "job", "supplier", "warehouse", "other", "management", "service", "pickup"]),
    label: text, // Drive can have an empty label.
    project: text.nullish().default(null),
    automatic: z.boolean(),
  })).min(1).max(256),
}).refine(day => {
  const start = Date.parse(day.start), end = Date.parse(day.end);
  if (start >= end || end - start > 25 * 3600000 || start < Date.UTC(2000, 0, 2) ||
    end > Date.now() + 120000) return false;
  if (day.lunchMinutes === 0 ? day.lunchStart !== null :
    !day.lunchStart || Date.parse(day.lunchStart) < start ||
      Date.parse(day.lunchStart) + day.lunchMinutes * 60000 > end) return false;
  return day.segments.every((s, i) => s.start < day.end &&
    (i === 0 ? s.start === day.start : s.start > day.segments[i - 1].start));
}, "Check the shift, lunch and stop times before submitting.");

export const fieldDayReview = z.strictObject({ status: z.enum(["reviewed", "flagged"]) });
export const fieldDayQuery = z.strictObject({
  date: z.iso.date().refine(value => value >= "2000-01-01" && value <= "2100-12-31").optional(),
  offset: z.number().int().min(0).max(100000).optional(),
});
export type FieldDaySubmission = z.infer<typeof fieldDaySubmission>;
export type FieldDay = FieldDaySubmission & {
  workerId: string;
  workerName: string;
  date: string;
  submittedAt: string;
  status: "pending" | "reviewed" | "flagged";
  reviewedAt: string | null;
  comparison: {
    // A phone label is not a job ID. This review never validates labor allocation or pay.
    result: "missing" | "time_only" | "conflict";
    jobCheck: "unverified";
    payCheck: "not_assessed";
    timesAligned: boolean;
    activitiesAligned: boolean;
    // Eastern HH:mm. A missing answer differs from an explicit zero on the official clock.
    officialLunch: Pick<LunchRecord, "start" | "minutes"> | null;
    lunchDiffers: boolean | null; // null when a same-day comparison isn't possible
    lunchNeedsReview?: boolean; // saved lunch no longer fits current punches
    official: Array<{
      start: string;
      end: string | null;
      activity: string;
      project: string | null;
      unpaidMinutes: number;
    }>;
    minutes: number;
    recordedMinutes: number;
    entryCount: number;
    open: boolean;
  };
};
export type FieldDayPage = { days: FieldDay[]; nextOffset: number | null };

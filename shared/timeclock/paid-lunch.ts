import { z } from "zod";

const date = z.iso.date().min(10).refine(day => day >= "2000-01-02" && day <= "2100-12-30");
export const paidLunch = z.strictObject({
  date,
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  minutes: z.number().int().min(0).max(1440),
  expectedVersion: z.number().int().min(0),
}).refine(row => (row.start === null) === (row.minutes === 0));

export type LunchAnswer = z.infer<typeof paidLunch>;
export type LunchRecord = Omit<LunchAnswer, "expectedVersion"> & { workerId: string; version: number; lunchNeedsReview?: boolean };

export const lunchDates = z.strictObject({ from: date, through: date }).refine(
  ({ from, through }) => from <= through && Date.parse(through) - Date.parse(from) < 31 * 86_400_000,
);

import { z } from "zod";
import { isCompanyCamUrl } from "./company-cam";

const id = z.string().trim().min(1).max(128);
const comment = z.object({
  id,
  text: z.string().trim().max(4000),
  author: z.string().default(""),
  at: z.string().default(""),
  link: z.string().trim().max(2000).refine(isCompanyCamUrl).optional(),
  documentId: id.optional(),
}).refine(c => c.text || c.link || c.documentId, "Add a comment, photo or CompanyCam link");
const step = z.object({
  id,
  text: z.string().trim().min(1).max(2000),
  done: z.boolean(),
  comments: z.array(comment).max(150),
});
const task = step.extend({
  warning: z.string().max(2000),
  steps: z.array(step).max(150),
});
const tech = z.object({
  id,
  name: z.string().trim().min(1).max(120),
  summary: z.string().max(500),
  tasks: z.array(task).max(150),
});
export const dailyChecklistSchema = z.object({
  date: z.iso.date().refine(value => !value.startsWith("0000")),
  revision: z.number().int().min(0).max(2147483646),
  critical: z.string().max(10000),
  intent: z.string().max(10000),
  crew: z.array(tech).max(50),
  updatedAt: z.string().optional(),
}).refine(({ crew }) => {
  const ids = crew.flatMap(t => [t.id, ...t.tasks.flatMap(task =>
    [task, ...task.steps].flatMap(row => [row.id, ...row.comments.map(c => c.id)]))]);
  return new Set(ids).size === ids.length;
}, "Checklist entries must have unique IDs");

export type Day = z.infer<typeof dailyChecklistSchema>;
export type Tech = z.infer<typeof tech>;
export type Task = z.infer<typeof task>;
export type Step = z.infer<typeof step>;
export type Comment = z.infer<typeof comment>;

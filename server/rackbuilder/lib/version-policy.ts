import { CreateProjectRackBody } from "../api-zod";
import { z } from "zod";

// Orval strips unknown nested keys by default. Reject unexpected history/actor
// metadata instead of silently accepting client-authored fields.
const generatedDoc = CreateProjectRackBody.shape.doc;
export const saveInput = CreateProjectRackBody.extend({
  doc: generatedDoc.extend({
    rack: generatedDoc.shape.rack.strict(),
    devices: generatedDoc.shape.devices.element.strict().array().max(500),
  }).strict(),
}).strict();
export type RackDoc = z.infer<typeof saveInput>["doc"];
export function nextVersion(current: number, expected: number) {
  return Number.isSafeInteger(expected) && expected === current ? current + 1 : null;
}
export function afterRackChangeStatus(status: "preliminary" | "design" | "approved" | "as-built") {
  return status === "approved" ? "as-built" : status;
}
export function duplicatedProjectStatus(status: "preliminary" | "design" | "approved" | "as-built") {
  return status === "design" ? "design" : "preliminary";
}
export function emptySummary() {
  return { knownRu: 0, unknownRu: 0, knownWatts: 0, unknownWatts: 0, knownBtu: 0, unknownBtu: 0,
    knownWeightLb: 0, unknownWeight: 0, knownPoeDrawW: 0, unknownPoeDraw: 0 };
}
export type Summary = ReturnType<typeof emptySummary>;
export function mergeSummary(target: Summary, source: Summary) {
  for (const key of Object.keys(target) as (keyof Summary)[]) target[key] += source[key];
  return target;
}
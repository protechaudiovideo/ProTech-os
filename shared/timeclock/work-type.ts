import { z } from "zod";

// These are employee choices for actual work, never inferred from a job or role.
export const workTypes = {
  installation: "Installation",
  prewire: "Prewire",
  programming: "Programming",
  troubleshooting: "Troubleshooting",
  addition: "Addition",
  warranty: "Warranty",
  training: "Training",
  preparation: "Preparation",
  pm: "Project management",
} as const;

export type WorkType = keyof typeof workTypes;
const type = z.enum(Object.keys(workTypes) as [WorkType, ...WorkType[]]).nullable();
export const workTypeChange = z.strictObject({ expected: type, selected: type });
export type WorkTypeChange = z.infer<typeof workTypeChange>;

export function canChooseWorkType(location: string) {
  return location === "on-site" || location === "remote";
}

// Keep the original spelling and spacing unless the employee changes the choice.
export function leadingWorkTag(notes?: string | null) {
  const match = notes?.match(/^(\s*)\[([^\]]+)\](?=\s|$)/);
  if (!match) return null;
  const raw = match[2].toLowerCase();
  const key = raw === "project management" ? "pm" : raw;
  if (!Object.hasOwn(workTypes, key)) return null;
  return { key: key as WorkType, prefix: match[1], length: match[0].length };
}

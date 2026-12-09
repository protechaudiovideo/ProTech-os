import type { DropdownOption } from "@shared/schema/projects";

export function sortStatusOptionsForDisplay(options: DropdownOption[]) {
  const sorted = [...options].sort(
    (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0),
  );
  const vanIndex = sorted.findIndex(
    (option) => option.value.trim().toLocaleLowerCase() === "van",
  );

  if (vanIndex < 0) return sorted;

  const [van] = sorted.splice(vanIndex, 1);
  sorted.splice(Math.min(1, sorted.length), 0, van);
  return sorted;
}
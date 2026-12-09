export function canAdjustTimes(role?: string | null): boolean {
  return role === "admin" || role === "project_manager";
}
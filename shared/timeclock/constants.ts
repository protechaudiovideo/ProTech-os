// Timeclock constants shared by the server, the shared calculations and the app's pages (no database imports).
export const LOCATION_TYPES = ["warehouse", "remote", "on-site", "service-call", "consultation", "drive"] as const;
export type LocationType = typeof LOCATION_TYPES[number];

// Location types that count as a project/job for the evening commute boundary.
// The morning boundary also includes warehouse and is defined in drive-time.ts.
export const JOB_LOCATION_TYPES = ["on-site", "service-call", "consultation"] as const;
export const USER_ROLES = ["admin", "technician", "manager", "project_manager"] as const;
export type UserRole = typeof USER_ROLES[number];

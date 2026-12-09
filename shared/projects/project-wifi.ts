import { z } from "zod";

/**
 * Project WiFi Details.
 *
 * Passwords are returned only by single-project reads and by project
 * create/update responses (REST and MCP). They never appear in project lists,
 * exports, AI prompts, audit/activity logs or server logs.
 */
export const WIFI_FIELDS = [
  "wifiCurrentName",
  "wifiCurrentPassword",
  "wifiChangeRequested",
  "wifiNewName",
  "wifiNewPassword",
] as const;

export const WIFI_PASSWORD_KEYS = ["wifiCurrentPassword", "wifiNewPassword"] as const;

export const WIFI_TEXT_MAX = 200;

/** Optional nullable WiFi text: trimmed, at most 200 characters, "" stored as null. */
export const wifiTextField = z
  .string()
  .trim()
  .max(WIFI_TEXT_MAX)
  .transform((value) => (value === "" ? null : value))
  .nullable()
  .optional();

export const wifiChangeRequestedField = z.boolean().optional();

export type ProjectWifi = {
  wifiCurrentName?: string | null;
  wifiCurrentPassword?: string | null;
  wifiChangeRequested?: boolean | null;
  wifiNewName?: string | null;
  wifiNewPassword?: string | null;
};

/** The "New network" section shows when a change is requested or new values exist. */
export function shouldShowNewNetwork(project: ProjectWifi | null | undefined): boolean {
  if (!project) return false;
  return Boolean(
    project.wifiChangeRequested ||
      project.wifiNewName?.trim() ||
      project.wifiNewPassword?.trim(),
  );
}

export const REDACTED = "[redacted]";

/** Returns a copy with WiFi password values replaced by "[redacted]", at any depth. */
export function redactWifiSecrets<T>(value: T, depth = 0): T {
  if (depth > 20 || value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((entry) => redactWifiSecrets(entry, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = (WIFI_PASSWORD_KEYS as readonly string[]).includes(key) && entry !== null && entry !== undefined
      ? REDACTED
      : redactWifiSecrets(entry, depth + 1);
  }
  return out as T;
}

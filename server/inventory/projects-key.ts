// ProTech OS: the key the Projects module uses on Inventory's private 127.0.0.1 server (projects-link.ts).
// It is made fresh in each server process and never stored or sent anywhere else. The app's own
// PROJECTS_API_KEY (for the Replit Projects app) still works when set.
import { randomUUID } from "node:crypto";
import { timingSafeEqual } from "node:crypto";

const key = `projects-${randomUUID()}`;

export function internalProjectsKey(): string {
  return key;
}

export function isInternalProjectsKey(value: unknown): boolean {
  if (typeof value !== "string" || value.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(key));
}

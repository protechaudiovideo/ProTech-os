// ProTech OS: the key the Projects module uses on ProTrack's private 127.0.0.1 server (projects-link.ts), in place
// of the app's EXTERNAL_API_KEY / EXTERNAL_API_KEY_NEXT. It is made fresh in each server process and never stored or
// sent anywhere else; the comparison is constant-time, as the app's key-match.ts was (TRK-109).
import { randomUUID } from "node:crypto";
import { matchKey } from "./key-match";

const key = `protrack-${randomUUID()}`;

export function internalProjectsKey(): string {
  return key;
}

export function isInternalProjectsKey(value: unknown): boolean {
  return matchKey(value, key, undefined) !== "none";
}

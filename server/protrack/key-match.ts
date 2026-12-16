import { createHash, timingSafeEqual } from "node:crypto";

export type KeySlot = "current" | "next" | "none";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Checks a presented key against the current and next configured keys in
 * constant time. Unset or empty keys are ignored, so an empty value never
 * matches. Every configured key is compared before returning.
 */
export function matchKey(
  presented: unknown,
  current: string | undefined,
  next: string | undefined,
): KeySlot {
  const candidates: Array<[KeySlot, string]> = [];
  if (current) candidates.push(["current", current]);
  if (next) candidates.push(["next", next]);
  if (candidates.length === 0) return "none";

  const valid = typeof presented === "string" && presented.length > 0;
  const presentedDigest = digest(valid ? presented : "");
  let matched: KeySlot = "none";
  for (const [slot, key] of candidates) {
    const equal = timingSafeEqual(presentedDigest, digest(key));
    if (valid && equal && matched === "none") matched = slot;
  }
  return matched;
}

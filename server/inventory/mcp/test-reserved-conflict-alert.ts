import { sendTestGavinAlert } from "../integrations/gavin-alert-outbox";

const COOLDOWN_MS = 60_000;
let nextAllowedAt = 0;

export async function sendTestReservedConflictAlert(): Promise<{ httpStatus: number | null; result: string }> {
  const now = performance.now();
  if (now < nextAllowedAt) return { httpStatus: null, result: "cooldown active" };

  // Reserve the process-wide cooldown before awaiting any network I/O.
  nextAllowedAt = now + COOLDOWN_MS;
  try {
    const outcome = await sendTestGavinAlert();
    if (outcome.status === "sent") return { httpStatus: outcome.httpStatus, result: "test alert sent" };
    if (outcome.status === "skipped") {
      return { httpStatus: null, result: outcome.reason === "local_mock_only" ? "local mock only" : "webhook not configured" };
    }
    return { httpStatus: outcome.httpStatus ?? null, result: "test alert delivery failed" };
  } catch {
    return { httpStatus: null, result: "test alert delivery failed" };
  }
}

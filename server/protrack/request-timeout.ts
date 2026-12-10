export const NETWORK_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Adds a deadline without replacing cancellation supplied by the caller.
 *
 * The timeout signal intentionally remains live after fetch() resolves so that
 * a stalled response body is cancelled as well as a stalled header request.
 */
export function boundedRequestSignal(
  callerSignal?: AbortSignal,
  timeoutMs = NETWORK_REQUEST_TIMEOUT_MS,
): AbortSignal {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('Request timeout must be a positive finite number');
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;
}
/** Private image bytes never appear on inbox entries or in assistant results. */
export interface FeedbackBug {
  page: string;
  revision: string | null;
  width: number;
  height: number;
  hasScreenshot: boolean;
  status: 'held' | 'queued' | 'assessing' | 'assessed' | 'blocked';
  canView: boolean;
  canAssess: boolean;
  assessment?: string | null;
}

/** Use only known non-personal contexts for automatic screenshot assessment.
 * Unknown paths and customer or job views always need the owner's review. */
export function isSensitiveBug(page: string, message: string) {
  const ordinary = /^\/(?:|(?:layout(?:\/icons)?|projects(?:\/list)?|inventory|rack-builder|design|catalog|engineering|apps)\/?)$/;
  const risky = /(?:password|passcode|token|secret|api.?key|bearer|credit.?card|bank|payroll|social security|\bssn\b|alarm code|wifi code|\d{3}-\d\d-\d{4}|(?:\d[ -]?){13,19}|\S+@\S+\.\S+|https?:\/\/|\b\d{3}[. -]\d{3}[. -]\d{4}\b)/i;
  return !ordinary.test(page) || risky.test(message);
}

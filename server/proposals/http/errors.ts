import type { ZodError } from 'zod';

export interface Issue {
  path: string;
  message: string;
}

/** Application error with an HTTP status and a stable machine-readable code. Messages are user-safe. */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: { issues?: Issue[]; currentRevision?: number; retryable?: boolean; [k: string]: unknown } = {},
  ) {
    super(message);
  }
}

export const badRequest = (message: string, code = 'bad_request') => new AppError(400, code, message);
export const unauthorized = (message = 'Sign in to continue.') => new AppError(401, 'unauthenticated', message);
export const forbidden = (message = 'This request is not allowed.', code = 'forbidden') => new AppError(403, code, message);
export const notFound = (what = 'Record') => new AppError(404, 'not_found', `${what} was not found.`);
export const conflict = (message: string, code = 'conflict', extra: AppError['extra'] = {}) => new AppError(409, code, message, extra);
export const revisionConflict = (currentRevision: number, what = 'This record') =>
  new AppError(409, 'revision_conflict', `${what} changed since you loaded it. Reload, review the latest version, and apply your change again.`, {
    currentRevision,
  });
export const busy = (message: string) => new AppError(409, 'busy', message, { retryable: true });
export const tooLarge = (message = 'The request body is too large.') => new AppError(413, 'payload_too_large', message);
export const unsupportedMedia = (message = 'Send JSON with Content-Type: application/json.') => new AppError(415, 'unsupported_media_type', message);
export const invalid = (message: string, issues: Issue[] = []) => new AppError(422, 'validation_failed', message, { issues });
export const rateLimited = (message = 'Too many requests. Wait a moment and try again.') => new AppError(429, 'rate_limited', message, { retryable: true });
export const providerError = (message: string, code = 'provider_error', status = 502, retryable = true) => new AppError(status, code, message, { retryable });
export const notConfigured = (message: string, code = 'setup_required') => new AppError(503, code, message, { retryable: false });

export function zodIssues(err: ZodError): Issue[] {
  return err.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));
}

export function fromZod(err: ZodError, message = 'Some fields are invalid.'): AppError {
  return invalid(message, zodIssues(err));
}

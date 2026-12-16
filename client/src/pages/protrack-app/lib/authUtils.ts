export function isUnauthorizedError(error: Error): boolean {
  // ProTech OS answers 401 with its own message (A-TRK-19: the caller then goes to the ProTech OS sign-in page).
  return /^401: /.test(error.message);
}

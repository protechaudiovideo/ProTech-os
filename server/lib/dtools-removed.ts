// D-51 (Ben, Dec 14): Retired migration and merge endpoints stay disabled. The ongoing refresh is separate.
// The routes that only started that work answer 410 Gone with this body; the data already copied stays.
export const DTOOLS_REMOVED_MESSAGE = 'This legacy import is retired. Administrators can use Sync with D-Tools in Proposals.';

/** Works with both Express versions in the server (the Projects sub-app runs on express4). */
export function dtoolsRemoved(_req: unknown, res: { status(code: number): { json(body: unknown): unknown } }) {
  res.status(410).json({ message: DTOOLS_REMOVED_MESSAGE, code: 'dtools_removed' });
}

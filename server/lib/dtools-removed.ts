// D-51 (Ben, Dec 14): D-Tools is no longer used, so ProTech OS no longer imports, syncs, merges or compares with it.
// The routes that only started that work answer 410 Gone with this body; the data already copied stays.
export const DTOOLS_REMOVED_MESSAGE = 'D-Tools is no longer used in ProTech OS (D-51): nothing is imported, synced or merged from it any more.';

/** Works with both Express versions in the server (the Projects sub-app runs on express4). */
export function dtoolsRemoved(_req: unknown, res: { status(code: number): { json(body: unknown): unknown } }) {
  res.status(410).json({ message: DTOOLS_REMOVED_MESSAGE, code: 'dtools_removed' });
}

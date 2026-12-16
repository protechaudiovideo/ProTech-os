// Other modules hear when a Sign document is completed (every signer signed) or declined, after the signing
// transaction has committed. Proposals uses it to accept a proposal the client signed (plan 5.9). A listener's
// error is logged and never undoes the signature.
type Listener = (documentId: string, status: 'Completed' | 'Declined') => Promise<void> | void;
const listeners = new Set<Listener>();

export function onSignDocumentFinished(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function signDocumentFinished(documentId: string, status: 'Completed' | 'Declined'): Promise<void> {
  for (const fn of listeners) {
    try {
      await fn(documentId, status);
    } catch (err) {
      console.error('[sign] document listener failed', err instanceof Error ? err.message : err);
    }
  }
}

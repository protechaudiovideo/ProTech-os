// Only authenticated ciphertext survives a tab reload. The key arrives with
// the current lead's private response and never goes into browser storage.
export type ReportCopy<T> = {
  value?: T;
  available: boolean;
  unreadable?: boolean;
  save: (value: T) => Promise<boolean>;
  clear: () => void;
};

function encode(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

export async function privateReportCopy<T>(slot: string, secret?: string): Promise<ReportCopy<T>> {
  let revision = 0;
  const clear = () => {
    revision++;
    try { sessionStorage.removeItem(slot); } catch { /* Browser storage may be blocked. */ }
  };
  const unavailable: ReportCopy<T> = { available: false, save: async () => false, clear };
  if (!secret || !globalThis.crypto?.subtle) return unavailable;
  try {
    const key = await crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['decrypt', 'encrypt']);
    const additionalData = new TextEncoder().encode(slot);
    const stored = sessionStorage.getItem(slot);
    const copy: ReportCopy<T> = {
      available: true, clear,
      async save(value) {
        const current = ++revision;
        try {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const text = new TextEncoder().encode(JSON.stringify(value));
          const result = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, text);
          // A slower save must never undo a later keystroke or a successful filing.
          if (current === revision) sessionStorage.setItem(slot, encode(iv) + '.' + encode(new Uint8Array(result)));
          return true;
        } catch { return false; }
      },
    };
    if (stored) {
      try {
        const [iv, data] = stored.split('.');
        const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv!), additionalData }, key, decode(data!));
        copy.value = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        // A fresh sign-in, stale or corrupted copy never restores someone else's words.
        copy.unreadable = true;
      }
    }
    return copy;
  } catch { return unavailable; }
}

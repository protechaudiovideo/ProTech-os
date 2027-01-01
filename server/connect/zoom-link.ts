// Parse only a participant URL, never a start link, redirect, personalized registration
// address or host token. Check the raw path before URL can normalize dot segments.
export function parseZoomLink(url: string): { roomId: string; joinUrl: string } | null {
  if (typeof url !== 'string' || url.length > 1024 || /[\s\\#]/.test(url)) return null;
  const match = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?zoom\.us\/j\/([1-9]\d{8,10})(?:\?pwd=[\w.~%-]{1,512})?$/.exec(url);
  if (!match) return null;
  // Zoom adds omn to distinguish separate uses of a personal room. Only pwd is eligible.
  const pwd = new URL(url).searchParams.get('pwd');
  if (pwd !== null && !/^[\w.~=-]+$/.test(pwd)) return null;
  return { roomId: match[1]!, joinUrl: url };
}

export interface Room {
  roomId: string;
  joinUrl: string;
  /** Exact Google event instance ID. Never a series ID, calendar name or customer reference. */
  occurrenceId: string | null;
}

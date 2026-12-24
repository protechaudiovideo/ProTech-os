/** Hand a single number to the JustCall app. Never dial or send an extension. */
export function justCallHref(value: string | null | undefined): string | undefined {
  const raw = value?.trim().replace(/\s*(?:x|ext\.?|extension|#)\s*\d+$/i, '').trim();
  if (!raw || !/^\+?[\d().\s-]+$/.test(raw)) return undefined;
  const number = raw.replace(/[^\d+]/g, '');
  if (/^\d{10}$/.test(number)) return 'justcall://+1' + number;
  if (/^1\d{10}$/.test(number)) return 'justcall://+' + number;
  return /^\+[1-9]\d{6,14}$/.test(number) ? 'justcall://' + number : undefined;
}

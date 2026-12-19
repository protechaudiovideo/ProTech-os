// Some older rows stored a coordinate pair in place of a street address.
export function displayAddress(value: string | null | undefined) {
  const text = value?.trim();
  if (!text || /\d+\.\d+[^\d]+\d+\.\d+/.test(text)) return null;
  const street = text.replace(/\b(?:gps|coordinates?|lat(?:itude)?|lon(?:gitude)?|lng)\b/gi, "");
  return /\p{L}{2}/u.test(street) ? text : null;
}

// US phone numbers shown and typed as "(215) 555-0142" (Ben, Dec 12). Shared by every client, customer and contact
// form and the places that show their numbers; Auto SMS uses the same display rule (A-SMS-26).

/** "(215) 555-0142" for any 10-digit or +1 number; anything else (international, extensions) unchanged. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length === 10) return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  return phone;
}

/**
 * Formats a phone box as it is typed: "(215", "(215) 555", "(215) 555-0142". A number starting with "+" or holding
 * letters (an extension, "ext 12") is left as typed, as is anything longer than a US number.
 */
export function formatPhoneInput(value: string): string {
  if (/^\s*\+/.test(value) || /[a-z]/i.test(value)) return value;
  let d = value.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length > 10) return value;
  if (!d.length) return '';
  if (d.length <= 3) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

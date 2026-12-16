// A proposal client's address is stored as one text (it prints on proposals as is). The client form edits it as
// street, city, state and ZIP (Ben, Dec 12) and joins them as "Street\nCity, ST 12345".

export interface AddressParts {
  street: string;
  city: string;
  state: string;
  zip: string;
}

const EMPTY: AddressParts = { street: '', city: '', state: '', zip: '' };

/** "Street\nCity, ST 12345"; parts left empty are left out. */
export function joinAddress(p: AddressParts): string {
  const street = p.street.trim();
  const city = p.city.trim();
  const stateZip = [p.state.trim().toUpperCase(), p.zip.trim()].filter(Boolean).join(' ');
  const second = [city, stateZip].filter(Boolean).join(', ');
  return [street, second].filter(Boolean).join('\n');
}

/**
 * Splits a stored address into the form's parts. Understands "Street, City, ST 12345" on one line or several;
 * anything it can't read stays whole in Street, so nothing is lost when the form is saved again.
 */
export function splitAddress(text: string | null | undefined): AddressParts {
  const raw = (text ?? '').trim();
  if (!raw) return { ...EMPTY };
  const flat = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(', ');
  const full = /^(.+?),\s*([^,]+?),?\s+([A-Za-z]{2})\.?,?\s+(\d{5}(?:-\d{4})?)$/.exec(flat);
  if (full) return { street: full[1]!.trim(), city: full[2]!.trim(), state: full[3]!.toUpperCase(), zip: full[4]! };
  const noZip = /^(.+?),\s*([^,]+?),\s*([A-Za-z]{2})$/.exec(flat);
  if (noZip) return { street: noZip[1]!.trim(), city: noZip[2]!.trim(), state: noZip[3]!.toUpperCase(), zip: '' };
  return { street: raw, city: '', state: '', zip: '' };
}

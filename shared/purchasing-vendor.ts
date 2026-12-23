// Both the purchasing form and the request handler use the same validation.
// A vendor name identifies a seller. Keep credentials and billing data out.
export function vendorNameIssue(raw: string): string | null {
  const name = raw.trim();
  if (!name || name.length > 120 || !/[\p{L}\p{N}]/u.test(name))
    return 'Enter a vendor name of up to 120 characters.';
  if (
    /^(?:n[./ ]?a\.?|none|tbd|other(?: vendor)?|unknown|not applicable|not sure|pending|to be (?:confirmed|determined))$/i.test(
      name,
    )
  )
    return 'Enter the actual vendor name.';
  if (
    !/^(snapav\.com|ui\.com)$/i.test(name) &&
    /(?:^|\s)[\w-]+\.(?:com|net|org|io|biz|shop|store|co|us)(?:\s|$)/i.test(name)
  )
    return 'Use the seller name without the website address.';
  if (
    /[\p{Cc}\p{Cf}<>@]|(?:\w+:\/\/|www\.|[a-z0-9]\.[a-z]{2,}\/)|^(?:javascript|data|mailto|tel):/iu.test(name)
  )
    return 'Use the vendor name only. Leave out links and contact details.';
  if (
    /(?:\d[ ()-]*){9,}|\b(?:cvv|cvc|password|passcode|api[ _-]?key|token|secret|routing number|(?:account|card) (?:no|number)|bearer)\b/i.test(
      name,
    )
  )
    return 'Leave out payment details and login information.';
  return null;
}

import { isFreightQuote } from './review-evidence';
// Pure extraction only. Mail is never a request to open a link or log into a store.
type Carrier = 'ups' | 'fedex' | 'usps';
type Candidate = { trackingNumber: string; carrier: Carrier };
type Evidence = {
  unifi: boolean;
  order?: string;
  actionable: boolean;
  candidates: Candidate[];
  status?: 'shipped' | 'out_for_delivery' | 'delivered';
};

const carriers = {
  ups: { domain: 'ups.com', keys: ['tracknum', 'trackingnumber', 'inquirynumber1', 'tracknums'], id: /^1Z[A-Z0-9]{16}$/ },
  fedex: { domain: 'fedex.com', keys: ['tracknumbers', 'tracknumber', 'trackingnumber', 'tracking_id', 'tracking_ids', 'trknbr'], id: /^(?:\d{12}|\d{15}|\d{20}|96\d{20})$/ },
  usps: { domain: 'usps.com', keys: ['tlabels', 'tracknumbers', 'trackingnumber'], id: /^(?:9[1-5]\d{18}(?:\d{2})?|[A-Z]{2}\d{9}US)$/ },
};

function onDomain(host: string, domain: string) {
  return host === domain || host.endsWith('.' + domain);
}

function carrierFor(host: string) {
  return (Object.keys(carriers) as Carrier[]).find(carrier => onDomain(host, carriers[carrier].domain));
}

// Only trust the top Gmail Authentication-Results supplied by the mailbox reader.
// A pass for another From domain, a forwarded result or a body snippet won't do.
export function authenticated(auth: string, domain: string) {
  if (auth.length > 8192 || !/^\s*mx\.google\.com\s*;/i.test(auth)) return false;
  const results = auth.toLowerCase().split(';').filter(part => /^\s*dmarc\s*=/.test(part));
  if (results.length !== 1) return false;
  const match = /^\s*dmarc=pass\s+(?:\([^()]*\)\s+)?header\.from=([a-z0-9.-]+)\s*$/.exec(results[0]);
  return match?.[1] === domain;
}

function subjectStatus(subject: string): Evidence['status'] {
  if (/\?|^(?:re|fwd?):|\b(?:not|no|cannot|unable|undeliverable|attempt\w*|fail\w*|delay\w*|missed|exception|problem|expect\w*|estimat\w*|(?:re)?scheduled|tomorrow|soon|will|may be|should|could|might|to be|pending|cancel\w*|before|when|if|until)\b|n['’]t\b/i.test(subject)) return;
  if (/(?:^|[:–—-] *|\b(?:package|shipment|parcel|order|item|was|been|successfully|status) )delivered\b|\bdelivery confirmation\b/i.test(subject)) return 'delivered';
  if (/\bout for delivery\b/i.test(subject)) return 'out_for_delivery';
  if (/\b(?:shipped|in transit|on (?:its|the) way)\b/i.test(subject)) return 'shipped';
}

const urlToken = /\bhttps?(?::|%(?:25)?3a)(?:\/|%(?:25)?2f){2}[^\s"'<>]+/gi;
const nestedKey = /^(?:url|u|link|target|to|dest|destination|redirect(?:_?url)?|tracking_?url)$/i;

function readLink(raw: string, add: (carrier: Carrier, value: string) => void, depth = 0) {
  if (raw.length > 4096 || depth > 2) return;
  try {
    for (let n = 0; n < 2 && /^https?(?:%|:%)/i.test(raw); n++) raw = decodeURIComponent(raw);
    if (!/^https?:\/\//i.test(raw) || raw.includes('\\')) return;
    const url = new URL(raw);
    if (url.username || url.password || url.port) return;
    const carrier = carrierFor(url.hostname);
    for (const [key, value] of url.searchParams) {
      if (carrier && carriers[carrier].keys.includes(key.toLowerCase())) {
        for (const id of value.split(',')) add(carrier, id.trim());
      } else if (nestedKey.test(key)) {
        readLink(value, add, depth + 1);
      }
    }
    // Some click trackers put the encoded destination in a path segment.
    for (const segment of url.pathname.split('/')) {
      if (/^https?(?:%|:%)/i.test(segment)) readLink(segment, add, depth + 1);
    }
  } catch {
    // Invalid escaping or a broken URL should only cost us this link.
  }
}

export function shippingEvidence(input: { from: string; subject: string; body: string; auth: string }): Evidence {
  const from = input.from.trim().toLowerCase();
  const address = /^[^<>]*<([^<>]+)>$/.exec(from)?.[1] ?? from;
  const domain = /^[^\s@<>,]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(address)?.[1] ?? '';
  const unifi = onDomain(domain, 'ui.com') || address === 'sales@ubnt.com';
  const sender = carrierFor(domain);
  const subject = input.subject.slice(0, 1024).replace(/\s+/g, ' ').trim();
  const result: Evidence = { unifi, actionable: false, candidates: [] };
  if (/\b(?:returns?|returning|returned|refund\w*|rma|prepaid label|free shipping|free delivery|shipping sale|save now|promo\w*|coupon|deal[s]?|special offer|newsletter|sale ends|unsubscribe)\b|\d+\s*%\s*off/i.test(subject)) return result;

  if (isFreightQuote(subject)) return result;
  const ids = new Map<string, Candidate>();
  const add = (carrier: Carrier, raw: string) => {
    const trackingNumber = raw.toUpperCase();
    if (ids.size < 50 && carriers[carrier].id.test(trackingNumber)) ids.set(trackingNumber, { carrier, trackingNumber });
  };
  const body = input.body.slice(0, 256_000)
    .replace(/&(?:amp|#38|#x26);/gi, '&').replace(/&(?:#61|#x3d);/gi, '=').replace(/&(?:nbsp|#160);/gi, ' ');
  let links = 0;
  const text = (subject + '\n' + body).replace(urlToken, raw => {
    if (++links <= 128) readLink(raw.replace(/[).,;]+$/, ''), add);
    return ' ';
  }).replace(/<[^<>]{0,4096}>/g, ' ').replace(/\s+/g, ' ');

  if (unifi) result.order = /\border ?(?:number|no\.?|id)? ?[:#]? ?(US\d{7})\b/i.exec(text)?.[1]?.toUpperCase();
  for (const match of text.matchAll(/\b1Z[A-Z0-9]{16}\b/gi)) add('ups', match[0]);
  for (const match of text.matchAll(/\b(?:(ups|fedex|usps) )?tracking\b®?(?: (?:number|no\.?|id))? ?[:#-]{0,2} ?([a-z0-9]{12,22})\b/gi)) {
    const carrier = (match[1]?.toLowerCase() as Carrier | undefined) ?? sender;
    if (carrier) add(carrier, match[2]);
    else add('usps', match[2]); // USPS has a distinctive format. Bare numeric order IDs aren't FedEx evidence.
  }
  result.candidates = [...ids.values()];
  result.actionable = ids.size > 0 ||
    /\b(?:shipped|shipping confirmation|shipment (?:confirmation|notice|update)|tracking (?:details|update|information|number)|delivered|out for delivery|delivery (?:confirmation|update)|in transit|on (?:its|the) way|track (?:your|my|this) (?:order|package|shipment))\b/i.test(subject) ||
    /\b(?:has shipped|out for delivery|track (?:your|this) (?:order|package|shipment)|tracking (?:number|information|id)|your (?:package|shipment) (?:is|was|has))\b/i.test(text.slice(0, 6000)) ||
    !!(result.order && /\b(?:confirmed|confirmation)\b/i.test(text));
  if (sender && ids.size === 1 && result.candidates[0].carrier === sender &&
      input.subject.length <= 1024 && input.body.length <= 256_000 && links <= 128 && authenticated(input.auth, domain)) {
    result.status = subjectStatus(subject);
  }
  return result;
}

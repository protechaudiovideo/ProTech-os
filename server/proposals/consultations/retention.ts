import type { Requirement } from './design';
import { verifiedLocation } from './room-evidence';

export { retentionSkus, sizeRetention, stream } from '@shared/network-retention';

const sizes: Record<string, number> = { eight: 8, ten: 10, sixteen: 16, 'twenty four': 24 };
const normalizedSizes = (text: string) =>
  text
    .toLowerCase()
    .replace(/twenty-four/g, 'twenty four')
    .replace(/\b(eight|ten|sixteen|twenty four)(?=[ -]*(?:tb|terabytes?)\b)/g, (m) => String(sizes[m]))
    .replace(/\b(\d+)[ -]*(?:tb|terabytes?)\b/g, '$1 TB');

export function driveCapacities(text: string) {
  return [...new Set([...normalizedSizes(text).matchAll(/\b(\d+) TB\b/g)].map((m) => Number(m[1])))];
}

// Loss of redundancy describes a risk, never a decision to omit the disk.
// Only remove the explanation itself. A refusal or condition elsewhere
// in the sentence still vetoes the order.
export function storageInstruction(text:string) {
  return text.replace(/\b(?:no|without) (?:a )?(?:second|redundant|backup) (?:copy|copies)(?: if (?:the |a |that )?(?:drive|disk|hdd|it) (?:fails|dies|goes (?:bad|out|down)))?(?=[.!?,]|$)/gi, '');
}

// This is a veto only. A sentence dropped for private or financial details
// can still retract an order, but must never enter a quote, note or question.
export function storageVeto(transcript: string) {
  const storage = /\b(?:drives?|disks?|hdd|storage|terabytes?|tb)\b/i;
  const decline =
    /\b(?:skip|omit|without|cancel\w*|scratch\w*|remove|drop|exclude|decline|hold off|no|not|don['’]t|optional|option|defer|reuse|never ?mind|leave\b.{0,38}\b(?:off|out))\b/i;
  const supplied =
    /\b(?:by others|supplied|supplying|provided by|(?:owner|customer|contractor|builder|client|homeowner) (?:will )?(?:suppl\w*|provide\w*|buy\w*|bring\w*|purchas\w*|order\w*)|bought|ordered|purchased|purchasing|(?:my|our) own|already (?:have|own|got|paid for)|(?:i|we) (?:own|have|bought|paid for) (?:the|that|this) (?:drive|disk|hdd|\d+ TB)|(?:i|we)(?:['’]ll| will| can) (?:buy|purchase|supply|provide|bring|order))\b/i;
  let previousStorage = false;
  for (const sentence of transcript.split(/\r?\n|(?<=[.!?])\s+/)) {
    if (!sentence.trim()) continue;
    const text = normalizedSizes(
      storageInstruction(sentence)
        .replace(/^\s*(?:\[[\d:.]+\]\s*)?(?:[\w .'-]{1,30}:\s*)?/, '')
        .replace(/\b(?:no|without) (?:redundancy|backup|fault tolerance)\b(?!\s+(?:drives?|disks?|hdd)\b)/gi, '')
        .replace(/\bstorage (?:room|closet|area|shed)\b/gi, '')
        .replace(/[‐‑–—]/g, '-')
        .replace(/\s+/g, ' '),
    );
    // A computer disk and a view up the driveway are separate subjects.
    const unrelated =
      /\b(?:computer|laptop|desktop|workstation|usb|pc|mac|(?:up|down|along|onto) the drive)\b/i.test(text) &&
      !/\b(?:recorder|unvr|nvr|surveillance|tb|terabytes?)\b/i.test(text);
    const direct = !unrelated && storage.test(text);
    if (direct && (decline.test(text) || supplied.test(text))) return true;
    // A pronoun must be the object of the correction or purchase. An
    // explanation such as "it does not require replacing the recorder"
    // describes expansion and leaves the original storage order intact.
    if (previousStorage && !unrelated) {
      const object =
        /\b(?:skip|omit|cancel|scratch|remove|drop|exclude|decline|hold off on|reuse|defer|leave|make|want|need|include|add|install|order|buy|supply|provide|bring|bought|ordered|purchased|own|have|paid for|charge for) (?:it|that|this)\b/i;
      const decision =
        /\b(?:it|that)(?:['’]s| is| will be) (?:optional|supplied|provided by|by others|cancelled|excluded|not included)\b|\bnever ?mind[.! ]*$/i;
      if (decision.test(text) || (object.test(text) && (decline.test(text) || supplied.test(text)))) return true;
    }
    previousStorage = direct;
  }
  return false;
}

type Cited = Requirement & { quote: string; text: string };

// A rejected computer backup disk can sit beside a separately ordered recorder.
// Identify each object from its own source. Both rows can cite the closing order,
// so neither a shared room nor a shared citation settles which disk was declined.
export function separateBackupDrive(held: Cited, rows: Cited[], room: string | undefined, sentences: string[]) {
  if (held.role !== 'drive' || held.state !== 'exclude' || !room || held.model || !held.anchor) return false;
  const local = (r: Cited) => r.room.toLowerCase() === room.toLowerCase();
  if (held.quantity !== 1 || !local(held) || !verifiedLocation(room, held.text)) return false;
  const anchor = held.anchor.toLowerCase().replace(/^\[\d+\]\s*/, '');
  if (!/\b(?:hard drive|disk|hdd)\b/.test(anchor)) return false;
  const matches = held.cites.filter((n) => sentences[n - 1].toLowerCase().includes(anchor));
  if (matches.length !== 1) return false;
  const old = matches[0];
  const backup = sentences[old - 1] + ' ' + (held.cites.includes(old + 1) ? sentences[old] : '');
  if (
    !/\b(?:computer|laptop|desktop|workstation|pc|mac)\b/i.test(backup) ||
    !/\b(?:back[ -]?up|backed up|backing up|archive)\b/i.test(backup) ||
    /\b(?:new|recorder|unvr|nvr|surveillance|cameras?|all|any|no|not|don['’]t|skip|omit|exclude|without|cancel)\b/i.test(
      sentences[old - 1],
    )
  )
    return false;

  const drives = rows.filter((r) => r.role === 'drive' && r.state === 'include');
  const recorders = rows.filter((r) => r.role === 'recorder');
  const requested = drives[0];
  if (
    drives.length !== 1 ||
    !local(requested) ||
    requested.quantity !== 1 ||
    recorders.length !== 1 ||
    !local(recorders[0]) ||
    recorders[0].state !== 'include' ||
    recorders[0].quantity !== 1 ||
    rows.some((r) => (r.role === 'camera' || r.role === 'doorbell') && r.state === 'unknown')
  )
    return false;
  const order = requested.cites.find((n) => sentences[n - 1] === requested.quote);
  if (!order || order <= old || !verifiedLocation(room, requested.text)) return false;
  const quote = normalizedSizes(requested.quote);
  if (
    !/^(?:[\w .'-]{1,30}:\s*)?(?:please |let['’]s )?(?:do|install|provide|add|include|supply|order|quote|use)\b/.test(
      quote,
    ) ||
    !/\b(?:unvr|nvr|recorder)\b/.test(quote) ||
    quote.match(/\b(?:drives?|disks?|hdd)\b/g)?.length !== 1 ||
    !/\b(?:one|1|an?) (?:new |uni[ -]?fi |ubiquiti |enterprise |surveillance |wd purple pro )*\d+ TB (?:hard )?(?:drive|disk|hdd)\b/.test(
      quote,
    ) ||
    /\?|\b(?:if|consider|might|or|extra|additional|second|two|three|multiple|another|backup|computer|instead|example|separately|owner|customer|contractor)\b/.test(
      quote,
    ) ||
    driveCapacities(requested.model + ' ' + requested.text).length !== 1
  )
    return false;

  return true;
}

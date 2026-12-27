import type { DraftLine } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { adjacentTurns, immediateVeto, orderVeto, selfApproval } from './order-veto';
import type { Requirement } from './design';
import { verifiedLocation } from './room-evidence';
import { networkReply, networkRoom } from './design-named-network';
import { retentionSkus } from '@shared/network-retention';

export { retentionSkus, sizeRetention, stream } from '@shared/network-retention';

const commitment = /^(?:i|we)(?:'ll| will) (?:supply|provide|include|order) /i;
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
export function storageVeto(transcript: string, sellerOrder?: string) {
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
    // Only the verified installer's commitment can be attributed to the
    // dealer. Preserve all other ownership and exclusion language.
    const ownership = sentence.trim() === sellerOrder ? text.replace(commitment, '') : text;
    const direct = !unrelated && storage.test(text);
    if (direct && (decline.test(text) || supplied.test(ownership))) return true;
    // A pronoun must be the object of the correction or purchase. An
    // explanation such as "it does not require replacing the recorder"
    // describes expansion and leaves the original storage order intact.
    if (previousStorage && !unrelated) {
      const object =
        /\b(?:skip|omit|cancel|scratch|remove|drop|exclude|decline|hold off on|reuse|defer|leave|make|want|need|include|add|install|order|buy|supply|provide|bring|bought|ordered|purchased|own|have|paid for|charge for) (?:it|that|this)\b/i;
      const decision =
        /\b(?:it|that)(?:['’]s| is| will be) (?:optional|supplied|provided by|by others|cancelled|excluded|not included)\b|\bnever ?mind[.! ]*$/i;
      if (decision.test(text) || (object.test(text) && (decline.test(text) || supplied.test(ownership)))) return true;
    }
    previousStorage = direct;
  }
  return false;
}

// A request framed as a question can be confirmed by the other
// speaker. Require one specific capacity, one disk, an immediate firm
// commitment and the original, unfiltered sequence of both statements.
export function confirmedDisk(row: Requirement, speech: string[], raw: string) {
  if (row.role!=='drive' || row.state!=='include' || row.quantity!==1) return;
  const request = row.cites.map(n=>speech[n-1]).filter(s=>s && driveCapacities(s).length);
  if (request.length!==1) return;
  const source = request[0], at = speech.indexOf(source), reply=speech[at+1];
  if (!reply || !row.cites.includes(at+2) || !adjacentTurns(raw,source,reply) ||
      selfApproval(raw,source,reply,true,'offer') || !/^(?:yes[, ]+)?(?:will do|absolutely|we(?:'ll| will) do that|you got it)[.!]*$/i.test(
        reply.replace(/^[\w '-]{1,32}:\s*/,'').replace(/[’‘]/g,"'"))) return;
  const ask = normalizedSizes(source).replace(/^[\w '-]{1,32}:\s*/,'').replace(/[’‘]/g,"'")
    .replace(/^(?:i|we) don't want to (?:be )?(?:swap(?:ping)?|chang(?:e|ing)|replac(?:e|ing)) (?:the )?(?:drives?|disks?)(?: again| right away| soon)?, /,'');
  if (!/^(?:could|would|can) you (?:please )?(?:include|install|supply|use|get|order) (?:the|a|one|1) (?:unifi |ubiquiti |enterprise )*\d+ TB (?:unifi |ubiquiti |enterprise |surveillance |hard )*(?:drive|disk|hdd)(?: we (?:discussed|looked at))?\?$/i.test(ask)) return;
  const next = raw.slice(raw.indexOf(reply) + reply.length).trim().split(/\r?\n|(?<=[.!?])\s+/,1)[0];
  if (storageVeto(raw.replace(source,ask)) || immediateVeto(next)) return;
  return source;
}

type Cited = Requirement & { quote: string; text: string };

// The physical order and the retention calculation are separate. For a
// mirrored pair, a buyer can select the per-disk size in the next turn.
// Never double a total capacity or count both alternatives as purchases.
export function mirroredOrder(host: DraftLine, rows: Cited[], speech: string[], raw: string) {
  const recorders = rows.filter(r => r.role === 'recorder');
  const drives = rows.filter(r => r.role === 'drive');
  const recorder = recorders[0], disk = drives[0];
  if (host.clientSupplied || host.quantity !== 1 || host.sku.toUpperCase() !== 'UNVR' ||
      recorders.length !== 1 || drives.length !== 1 || recorder.quantity !== 1 || disk.quantity !== 2 ||
      ![recorder, disk].every(r => r.state === 'include' && r.room.toLowerCase() === host.room.toLowerCase())) return;
  const specs = spokenMeasures([host.name, host.model, recorder.text].join(' '));
  if (!/\b4[ -]bay\b/.test(specs) || !/\bunvr\b/i.test(recorder.text) ||
      /\b(?:unvr[ -](?:pro|instant|g2)|bundled|included|pre[ -]?(?:installed|loaded)|occupied|populated|full|in use|existing|reuse|own|mine|ours|nas)\b/.test(specs)) return;
  const offers = disk.cites.filter(n => {
    if (!recorder.cites.includes(n)) return false;
    const words = spokenMeasures(speech[n-1]).replace(/^[\w '-]{1,32}:\s*/, '');
    const order = words.replace(commitment, '');
    return order !== words && !orderVeto(order) && /\bmirror(?:ed)?\b/.test(order) &&
      /^(?:that|it|the (?:unvr|recorder)) (?:with|and) /.test(order) &&
      /\b(?:pair of|2) (?:uni[ -]?fi|ubiquiti) (?:enterprise )?(?:hard )?(?:drives|disks|hdds)(?: in (?:it|the recorder|the unvr))?[.!]*$/.test(order) &&
      !/\b(?:my|our|your|their|spare|example|maybe|later|included|bundled|used)\b/.test(order);
  });
  if (offers.length !== 1) return;
  const quote = speech[offers[0]-1];
  const answer = networkReply(disk, speech, raw, quote);
  if (!answer || !networkRoom(disk, rows, speech, quote) || answer.between.length !== 1 ||
      !disk.cites.includes(offers[0]+1) || !answer.between[0].endsWith('?') ||
      /\b(?:total|combined|usable|if|unless|provided|included|optional|only|instead)\b/i.test(answer.between[0])) return;
  const size = Number(/^(?:the )?(\d+)(?: ?(?:tb|terabytes?))? (?:each|apiece|per (?:drive|disk))[.!]*$/.exec(answer.reply)?.[1]);
  const options = driveCapacities(answer.between[0]);
  const sku = retentionSkus.find(s => driveCapacities(s)[0] === size && /^UACC-/i.test(s));
  if (!sku || !options.includes(size) || (disk.model && disk.model.toLowerCase() !== sku.toLowerCase())) return;
  const earlier = raw.slice(0, raw.indexOf(quote)).split(/\r?\n|(?<=[.!?])\s+/)
    .filter(s => /\b(?:unvr|recorder|bays?|drives?|disks?|hdds?|nas|raid\d*|terabytes?|\d+\s*tb)\b/i.test(s)).join(' ');
  if (/\b(?:raid\d*|bundled|included|nas|occupied|populated|preloaded|existing|already|purchased|mine|ours)\b/i.test(earlier) ||
      driveCapacities(earlier).length || [...spokenMeasures(earlier).matchAll(/\b(\d+) (?:hard )?(?:drives?|disks?|hdds?)\b/g)].some(m => Number(m[1]) !== disk.quantity) ||
      answer.tail.split(/\r?\n|(?<=[.!?])\s+/).some(s =>
        /\b(?:drives?|disks?|hdds?|unvr|recorders?|bays?|tb|terabytes?|raid\d*|mirror\w*|nas|total capacity|combined capacity)\b/i.test(s) ||
        (/\b(?:them|both|those|these|they)\b/i.test(s) && (orderVeto(s) || /\b(?:included|bundled|come with)\b/i.test(s))))) return;
  return { quote, size, sku, quantity: disk.quantity };
}

// Only count separately ordered disks. The original UNVR has four bays
// (techspecs.ui.com/unifi/physical-security/unvr). Require matching evidence
// and a new, empty host. Never infer usable array capacity from a disk count.
export function orderedDrives(host: DraftLine, rows: Cited[], raw: string, sku: string | undefined, speech: string[]) {
  const recorders = rows.filter(r => r.role === 'recorder');
  const drives = rows.filter(r => r.role === 'drive');
  const recorder = recorders[0], disk = drives[0];
  if (!sku || host.clientSupplied || host.sku.toUpperCase() !== 'UNVR' ||
      recorders.length !== 1 || drives.length !== 1 || recorder.quantity !== 1 ||
      ![recorder, disk].every(r => r.state === 'include' && host.room.toLowerCase() === r.room.toLowerCase() &&
        verifiedLocation(host.room, r.text)) ||
      !disk.quantity || disk.quantity < 2 || disk.quantity > 4 ||
      (disk.model && disk.model.toLowerCase() !== sku.toLowerCase())) return;

  // An order for a new recorder can precede its accepted model. Keep the
  // purchase, model and location together, even when the anchor is the model.
  const citations = recorder.cites.map(n => speech[n - 1]);
  const buy = citations.find(s =>
    /\b(?:supply|provide|order|add|install|include|quote) (?:an?|1|the) (?:new |dedicated |uni[ -]?fi |ubiquiti |video |network )*recorder[.! ]*$/.test(spokenMeasures(s)));
  const model = buy && speech[speech.indexOf(buy) + 1];
  const separate = buy && model && citations.includes(model) && [buy, model].includes(recorder.quote) &&
    verifiedLocation(host.room, buy) && adjacentTurns(raw, buy, model) &&
    /^(?:the |plain |original |standard |uni[ -]?fi )*\d+[ -]bay unvr (?:is (?:fine|good|right|approved)|works)[.! ]*$/.test(spokenMeasures(model));
  const hostOrder = separate ? [buy, model] : [recorder.quote];
  const purchase = spokenMeasures(hostOrder.join(' '));
  const specs = spokenMeasures(host.name + ' ' + host.model) + ' ' + purchase;
  const bays = [...specs.matchAll(/\b(\d+)[ -](?:(?:drive|disk|hdd) )?bays?\b/g)];
  if (!bays.length || bays.some(m => m[1] !== '4') ||
      (!separate && !/\b(?:supply|provide|order|add|install|include|quote) (?:an? |1 |the )?(?:new |original |uni[ -]?fi |ubiquiti |4[ -]bay )*unvr\b/.test(purchase)) ||
      /\b(?:unvr[ -](?:pro|instant|g2)|bundled|included|pre[ -]?(?:installed|loaded)|comes? with|slots?|available|free|empty bays?|occupied|populated|full|in use|\d+\s*tb)\b/.test(specs) ||
      /\b(?:example|would|suggest|consider)\b/.test(purchase) || orderVeto(purchase)) return;

  const order = spokenMeasures(disk.quote);
  if (orderVeto(order)) return;
  // "Two drives at 8 TB each" and "two 8 TB drives" give a per-drive
  // capacity. "Two drives for 8 TB" does not.
  const units = order.replace(/\b((?:hard )?(?:drives|disks|hdds)) (?:at |of )?(\d+[ -]?(?:tb|terabytes?)) each\b/, '$2 $1');
  const command = units.replace(/^(?:[\w .'-]{1,30}:\s*)?(?:please |let's )?/, '')
    .replace(/ (?:in|into) (?:the |that |this )?(?:new )?(?:unvr|recorder)(?= in |[.! ]*$)/, '');
  const target = /(?: in (?:the )?([^.!?]+))?[.! ]*$/.exec(command)!;
  if (target[1] && target[1] !== spokenMeasures(host.room)) return;
  const request = command.slice(0, target.index).replace(/ for (?:it|(?:the |that |this )?(?:new )?(?:unvr|recorder))$/, '');
  const match = /^(?:order|supply|provide|install|put|quote|add|include|start with) (\d+)(?: of)? (?:the |new |uni[ -]?fi(?:'s)? |ubiquiti(?:'s)? |enterprise |surveillance |wd purple pro )*(\d+)[ -]?(?:tb|terabytes?) (?:enterprise |surveillance |hard )*(?:drives|disks|hdds)(?: each)?$/.exec(request);
  if (!match || Number(match[1]) !== disk.quantity || Number(match[2]) !== driveCapacities(sku)[0] ||
      (/\b(?:uni[ -]?fi|ubiquiti|enterprise)\b/.test(order) && !/^UACC-/i.test(sku)) ||
      (/\bwd purple pro\b/.test(order) && !/wd purple pro/i.test(sku))) return;

  // A later correction can be absent from the cited or price-filtered sentences.
  const parts = raw.split(/\r?\n|(?<=[.!?])\s+/)
    .map(s => s.trim().replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*)?(?:Speaker\s*\d+\s*:\s*)?/i, ''))
    .filter(Boolean);
  for (const quote of [...hostOrder, disk.quote]) {
    const at = parts.indexOf(quote);
    if (at < 0 || at !== parts.lastIndexOf(quote) || immediateVeto(parts[at + 1])) return;
  }
  // Empty bays left after installation must reconcile with the purchase.
  // A rack position relative to this recorder does not add a second host.
  const spare = Number(bays[0][1]) - disk.quantity;
  const otherHost = (s: string) => /\b(?:unvr|nvr|recorder|bays?)\b/.test(spokenMeasures(s)
    .replace(/\b(?:over|above|below|under) the recorder\b/, '')
    .replace(/\bleav(?:e|ing) (\d+) (?:drive )?bays? (?:empty|unused|open)[.! ]*$/, (all, n) =>
      !orderVeto(s) && Number(n) === spare ? '' : all));
  if (parts.some(s => s !== disk.quote && (
    /\b(?:raid\d*|mirror\w*|redundan\w*|hard drives?|drives|disks?|hdds?|terabytes?|\d+\s*tb)\b/i.test(s) ||
    /\b(?:total (?:capacity|storage)|combined capacity|(?:make|change) (?:it|that|them) (?:to )?(?:\d+|one|two|three|four))\b/i.test(s) ||
    (!hostOrder.includes(s) && otherHost(s)) ||
    (/\b(?:them|both|those|these|they)\b/i.test(s) &&
      (/\b(?:included|bundled|come with|supplied|provided|instead|nas|gateway)\b/i.test(s) || immediateVeto(s)))
  ))) return;
  return disk.quantity;
}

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

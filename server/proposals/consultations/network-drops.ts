import { networkCoverage } from '@shared/network-coverage';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { routeDigest } from '../../engineering/network-map';

const norm = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');
const inactive =
  /\b(?:dark|unused|spare|future|unpatched|blank|pre[ -]?wire only|no|never|not|skip|omit|without|don['’]t|won['’]t|maybe|optional|wi[ -]?fi only|wireless only)\b/i;
const cat = /\b(?:cat(?:egory)?[ -]?(?:6a?|six(?:es)?)|ethernet|lan)\b/i;
const projector = /\bprojector\b/i;
const tv = /\b(?:television|tv)\b/i;
const bar = /\b(?:sound[ -]?bar|sonos arc)\b/i;
const accessory = /\b(?:mount|bracket|driver|remote|cable|adapter|stand|screen|lens|kit|apple tv)\b/i;

// These exact rack clients can use a LAN connection. A catalog match alone
// reserves space for review. Only direct evidence creates a patch instruction.
const rackClients = [
  { sku: '4S-AMPLTIUS1BLK', make: 'sonos', subject: /\bamp multi\b/i },
  { sku: 'CINEMA50', make: 'marantz', subject: /\b(?:cinema (?:50|fifty)|receiver)\b/i },
  { sku: 'MN893LL/A', make: 'apple', subject: /\bapple tv\b/i },
];

export function planEquipmentLinks(
  plan: DraftPlan,
  rackRoom: string,
  sentences: string[],
  proofOf: (line: DraftLine) => string | undefined,
  ask: (question: string) => void,
) {
  const confirmed: NonNullable<DraftPlan['wiredEquipment']> = [];
  let reserved = 0;
  const pending = new Set<string>();
  const roomLines = (room: string) => plan.lines.filter((l) => norm(l.room) === norm(room) && l.quantity > 0);
  const data = (room: string) =>
    (plan.prewire ?? []).filter((p) => p.endpoint === 'data' && p.status === 'new' && norm(p.room) === norm(room));
  const confirm = (line: DraftLine, route?: PrewireRoute) => {
    if (networkCoverage(line) || confirmed.some((c) => c.lineKey === line.key)) return;
    confirmed.push({
      lineKey: line.key,
      sku: line.sku,
      room: line.room,
      ...(route && { routeDigest: routeDigest(route) }),
    });
  };
  // Only extend a uniquely cited fragment to its immediate continuation.
  // A general mention of Ethernet elsewhere in the walk is not evidence.
  const context = (evidence: string) => {
    const at = sentences.findIndex((s) => s.includes(evidence));
    if (!evidence || at < 0 || sentences.some((s, i) => i !== at && s.includes(evidence))) return [evidence, ''];
    return [sentences[at], sentences[at + 1] ?? ''];
  };

  for (const p of plan.prewire ?? []) {
    if (p.endpoint !== 'display' || p.status !== 'new' || p.locations !== 1 || !p.cablesPerLocation) continue;
    const [source, next] = context(p.evidence);
    if (!cat.test(source) || inactive.test(source) || source.includes('?')) continue;
    if (
      data(p.room).some((d) => d.evidence === p.evidence || /\b(?:tv|projector|soundbar|display)\b/i.test(d.evidence))
    )
      continue;
    const one = (kind: RegExp) => {
      // Readers sometimes qualify the route with its endpoint. Keep the
      // exact route for invalidation and recognize only a literal projector
      // suffix, never another room, a general prefix or an ambiguous route.
      const base = p.room.replace(/\s+[-–—]\s+projector\s*$/i, '');
      const qualified = kind === projector && base !== p.room && !roomLines(p.room).length;
      const room = qualified ? base : p.room;
      if (
        qualified &&
        (data(room).some((d) => d.evidence === p.evidence || projector.test(d.evidence)) ||
          plan.prewire?.some(
            (other) =>
              other !== p &&
              other.endpoint === 'display' &&
              norm(other.room.replace(/\s+[-–—]\s+projector\s*$/i, '')) === norm(room),
          ))
      ) {
        ask('Confirm the wired display equipment in ' + room + ' before assigning LAN ports.');
        return;
      }
      if (
        sentences.some(
          (s) =>
            norm(s).includes(norm(room)) &&
            kind.test(s) &&
            /\b(?:unpatched|leave (?:it |them )?disconnected|(?:don't|don’t|do not|never) (?:connect|patch|hardwire)|wi[ -]?fi only)\b/i.test(
              s,
            ),
        )
      ) {
        ask('Resolve conflicting LAN instructions in ' + p.room + ' before patching.');
        return;
      }
      const matches = roomLines(room).filter((l) => !accessory.test(l.name) && kind.test(l.name));
      if (matches.length === 1 && matches[0].quantity === 1) confirm(matches[0], p);
      else ask('Confirm the wired display equipment in ' + p.room + ' before assigning LAN ports.');
    };
    const split = /\b(?:one|1) (?:to|for) (?:your |the )?(?:sound[ -]?)?bar\b/i;
    const television = /\b(?:one|1) (?:to|for) (?:your |the )?(?:tv|television)\b/i;
    const video = /\b(?:hdmi|hdbaset|extender)\b/i;
    if (p.cablesPerLocation >= 2 && split.test(source) && television.test(source) && !video.test(source)) {
      one(tv);
      one(bar);
    } else {
      // A projector control link and a dedicated video extender can share
      // a route. Only the explicitly identified network link is switched.
      const text = /^(?:one|1) (?:is |goes )?for (?:the )?(?:network|lan|ethernet)\b/i.test(next)
        ? source + ' ' + next
        : source;
      if (
        !inactive.test(text) &&
        !text.includes('?') &&
        projector.test(text) &&
        /\b(?:network|lan|ethernet)\b/i.test(text) &&
        (!video.test(text) ||
          (p.cablesPerLocation >= 2 && /\b(?:one|1) (?:is )?for (?:the )?(?:network|lan|ethernet)\b/i.test(text)))
      )
        one(projector);
    }
  }

  for (const line of roomLines(rackRoom)) {
    const device = rackClients.find(
      (c) => c.sku === line.sku.trim().toUpperCase() && c.make === norm(line.manufacturer),
    );
    if (!device || networkCoverage(line)) continue;
    if (data(rackRoom).some((d) => device.subject.test(d.evidence))) continue;
    const [source, next] = context(proofOf(line) ?? '');
    const direct = /\b(?:hard[ -]?wir(?:e|ed|ing)|wired ethernet|connect (?:it |the .{1,24} )?(?:to|via) ethernet)\b/i;
    const related =
      device.subject.test(next) ||
      /\b(?:hard[ -]?wire (?:it|that|this)(?=[.!]|$)|(?:one|version|model) (?:that )?(?:we|you) can (?:actually )?hard[ -]?wire)\b/i.test(
        next,
      );
    const linked =
      device.subject.test(source) &&
      !inactive.test(source) &&
      ((direct.test(source) && !source.includes('?')) ||
        (related &&
          /\b(?:we['’]ll|we will|let['’]s)\b/i.test(next) &&
          direct.test(next) &&
          !inactive.test(next) &&
          !next.includes('?')));
    const refused = sentences.some(
      (s) =>
        device.subject.test(s) &&
        inactive.test(s) &&
        /\b(?:ethernet|hard[ -]?wir\w*|lan|wi[ -]?fi only|wireless only)\b/i.test(s),
    );
    if (refused) continue;
    if (linked && line.quantity === 1) confirm(line);
    else {
      reserved += Math.ceil(line.quantity);
      pending.add(line.sku);
    }
  }
  if (confirmed.length) plan.wiredEquipment = confirmed;
  else delete plan.wiredEquipment;
  if (reserved)
    ask(
      'The port count includes ' +
        reserved +
        ' tentative rack LAN connection' +
        (reserved === 1 ? '' : 's') +
        ' for ' +
        [...pending].join(', ') +
        '. Confirm before patching.',
    );
  return reserved;
}

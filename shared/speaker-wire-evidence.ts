import { cables } from './conduit/profiles';
import { SPEAKER_WIRES, type SpeakerWire } from './signal-types';

type Material = {
  qty: number | null;
  kind?: string | null;
  group?: string | null;
  brand?: string | null;
  model?: string | null;
  name?: string | null;
  category?: string | null;
  description?: string | null;
};

// Use the same exact Wirepath part numbers as conduit planning. A few
// digits from a part number are not sufficient to infer a cable size.
const wirepath = new Map<string, SpeakerWire>();
for (const spec of SPEAKER_WIRES) {
  const profile = cables.find(c => c.id === 'speaker-' + spec.replace('/', '-'));
  for (const sku of profile?.skus ?? []) wirepath.set(sku, spec);
}

const speakerCable = /\bspeaker[ -]+(?:wire|cable)s?\b/i;
const accessory = /\b(?:connectors?|terminals?|strippers?|testers?|adapters?|plates?|jacks?|plugs?|clips?|brackets?|services?|labor|installation|repair)\b/i;
const size = /\b(\d{2})\s*(?:[\/x×-]\s*(\d)\b|[- ]*(?:awg|ga(?:uge)?)[\s,./-]+(\d)[\s-]*(?:c|cond|conductors?)\b)/gi;

// Materials are project-wide planning evidence, never a run assignment.
// An unresolved speaker cable must not leave another size as a false sole option.
export function projectSpeakerWires(rows: readonly Material[]): SpeakerWire[] {
  const found = new Set<SpeakerWire>();
  for (const row of rows) {
    if (!row.qty || row.qty < 1 || /^(?:labor|service|programming)$/i.test(row.kind?.trim() ?? '')
      || /^returns?$/i.test(row.group?.trim() ?? '')) continue;
    const item = [row.name, row.model, row.category].join(' · ');
    if (accessory.test(item)) continue;
    const sku = !row.brand?.trim() || /^wirepath$/i.test(row.brand.trim())
      ? wirepath.get((row.model?.trim() || row.name?.trim() || '').toUpperCase()) : undefined;
    // A receiver's description can recommend wire. Only use a description
    // to identify a material when the line itself is a wire/cable product.
    const describedWire = /\b(?:wire|cable)s?\b/i.test(item) && speakerCable.test(row.description ?? '');
    if (!sku && !speakerCable.test(item) && !describedWire) continue;
    if (sku) found.add(sku);
    const matches = [...(item + ' ' + (row.description ?? '')).matchAll(size)];
    if (!sku && !matches.length) return [];
    for (const match of matches) {
      const spec = SPEAKER_WIRES.find(w => w === match[1] + '/' + (match[2] ?? match[3]));
      if (!spec) return [];
      found.add(spec);
    }
  }
  return SPEAKER_WIRES.filter(spec => found.has(spec));
}

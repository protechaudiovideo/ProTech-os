import type { DraftLine } from '@shared/schema/consultations';

// Rack-mounted equipment has its own setup time. Only the enclosure
// itself can trigger assembly. A rack sold with fans is still an enclosure.
export function buildsRack({ name, category }: Pick<DraftLine, 'name' | 'category'>) {
  if (!/\bracks?\b/i.test(name)) return false;
  const product = name.replace(/\b(?:with|including) (?:\d+ )?(?:built[- ]in |cooling )?fans?\b/i, '');
  return (
    !/\brack[ -]mount(?:ed|able)?\b|\b(?:shelf|shelves|plate|hardware|screw|blank|panel|bar|rail|fan|kit|adapter|pdu|power|switch|patch|vent|cable|drawer|tray|strip|amplifier|amp|battery|backup|ups|mixer|console|receiver|processor|encoder|decoder|controller|fastener|bracket|display|router|stabilizer|caster|door|light)s?\b/i.test(
      product,
    ) &&
    !/^(?:amplifiers?|control systems?|audio sources?|power protection|networking|speakers?|stage & studio equipment|video production equipment)\b/i.test(
      category,
    )
  );
}

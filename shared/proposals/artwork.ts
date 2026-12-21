import type { CustomerDocument } from './document';

const subjects = {
  commercial: /\b(commercial|offices?|conference|boardroom|restaurant|bar and grill|retail|church|storefront|showroom|hospitality|sports lounge|nightclub|school|hotel|corporate)\b/i,
  cinema: /\b(theat(?:er|re)|cinema|media room|screening room|surround sound|projector)\b/i,
  outdoor: /\b(outdoors?|patio|back ?yard|pergola|pool(?:side| house)?|terrace|garden|landscape|deck)\b/i,
  residence: /\b(whole[- ]home|whole[- ]house|residence|residential|home office|living room)\b/i,
};

function subject(text: string) {
  const clean = text.replace(/home office/gi, 'residence');
  return Object.entries(subjects).find(([, pattern]) => pattern.test(clean))?.[0];
}

/** Match a project illustration locally. The address and project data stay private. */
function proposalArtwork(source: Pick<CustomerDocument, 'proposal' | 'groups' | 'services'>) {
  const title = source.proposal.title;
  let scene = subject(title);
  if (!scene) {
    const items = [...source.groups.flatMap(g => g.items), ...source.services];
    const votes = new Map<string, number>();
    for (const item of items) {
      const match = subject(item.location) ?? subject(item.system) ?? subject(item.name);
      if (!match) continue;
      const count = (votes.get(match) ?? 0) + 1;
      if (count > items.length / 2) { scene = match; break; }
      votes.set(match, count);
    }
  }
  return scene || 'residence';
}

/** A digital proposal can present a sequence. A real property cover stands alone
 * so that unrelated rooms never appear alongside the client's own photographs. */
export function proposalGallery(source: Parameters<typeof proposalArtwork>[0], custom?: string): string[] {
  if (custom) return [custom];
  const title = source.proposal.title;
  const scene = proposalArtwork(source);
  const photos = scene === 'commercial' ? ['business']
    : scene === 'cinema' ? ['screening', 'exterior']
    : /\bkitchen\b/i.test(title) ? ['lakeview', 'terrace', 'exterior']
    : scene === 'outdoor' ? ['terrace', 'exterior', 'lakeview']
    : ['exterior', 'lakeview', 'terrace'];
  return photos.map(name => '/proposal-art/' + name + '.webp');
}

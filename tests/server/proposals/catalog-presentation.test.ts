import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { choicesView } from '@shared/proposals/client-choices';
import { buildCustomerDocument, canonicalJson } from '@shared/proposals/document';
import { quoteContentSchema } from '@shared/proposals/schemas';
import { imageUrl } from '../../../client/src/pages/portal/api';
import { ProposalDocument } from '../../../client/src/pages/proposals/components/proposal/ProposalDocument';
import { lineMatches } from '../../../client/src/pages/proposals/lib/quoteView';
import { proposalPdf } from '../../../server/proposals/os/pdf';

function fixture() {
  const item = {
    id: 'primary', name: 'Ambisonic Marquee In-Wall Speaker', manufacturer: 'Ambisonic Systems',
    model: 'AM3600IW', sku: '1662158', priceCents: 525_000, quantity: 1,
    description: 'A speaker built into the wall for home theater sound.',
    imageUrl: '/api/assets/as_speaker',
  };
  const content = quoteContentSchema.parse({
    title: 'Home theater', paymentSchedule: [{ id: 'deposit', label: 'Deposit', basisPoints: 10_000 }],
    lines: [item, { ...item, id: 'alternate', model: 'AM5600IW', sku: '2222222', optional: true, selected: false }],
  });
  const doc = buildCustomerDocument({
    content, number: 'Q-1001', version: 1, expiresOn: '', projectName: 'Media room',
    company: { name: 'Co', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' },
    client: { name: 'Client', contact: '', email: '', phone: '', address: '' },
  });
  return { content, doc };
}

describe('catalog presentation', () => {
  it('keeps model and SKU searchable and choices distinct without displaying part numbers in preview or print', () => {
    const { content, doc } = fixture();
    const snapshot = canonicalJson(doc);
    const html = renderToStaticMarkup(createElement(ProposalDocument, { document: doc }));
    expect(html).toContain('Ambisonic Marquee In-Wall Speaker');
    expect(html).toContain('A speaker built into the wall for home theater sound.');
    expect(html).toContain('/api/assets/as_speaker');
    expect(html).not.toMatch(/AM3600IW|AM5600IW|1662158|2222222|Ambisonic Systems/);
    expect(canonicalJson(doc)).toBe(snapshot);
    expect(doc.groups[0].items[0]).toMatchObject({ model: 'AM3600IW', sku: '1662158' });
    expect(choicesView(content).options[0]).toMatchObject({ key: 'o1', model: 'AM5600IW', selected: false });
    expect(lineMatches(content.lines[0], '1662158 AM3600IW')).toBe(true);
  });

  it('routes private item and option images through the scoped portal without external requests', () => {
    const { content, doc } = fixture();
    for (const item of [doc.groups[0].items[0], ...choicesView(content).options]) {
      expect(imageUrl('demo-link', item.imageUrl)).toBe('/api/public/portal/demo-link/assets/as_speaker');
    }
  });

  it('renders the customer name without appended codes in a new signature PDF', async () => {
    const { doc } = fixture();
    const { bytes } = await proposalPdf(doc);
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: bytes, disableFontFace: true, verbosity: 0 });
    try {
      const pdf = await task.promise;
      const page = await pdf.getPage(1);
      const text = (await page.getTextContent()).items.map(i => 'str' in i ? i.str : '').join(' ');
      expect(text).toContain('Ambisonic Marquee In-Wall Speaker');
      expect(text).not.toMatch(/AM3600IW|AM5600IW|1662158|2222222|Ambisonic Systems/);
    } finally {
      await task.destroy();
    }
  });
});

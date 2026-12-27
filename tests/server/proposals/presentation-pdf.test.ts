import { expect, it } from 'vitest';
import { buildCustomerDocument, canonicalJson } from '@shared/proposals/document';
import { formatCents } from '@shared/proposals/money';
import { PROTECH_PRESENTATION } from '@shared/proposals/presentation';
import { quoteContentSchema, type Presentation } from '@shared/proposals/schemas';
import { proposalPdf } from '../../../server/proposals/os/pdf';

function fixture(change: Partial<Presentation> = {}) {
  const content = quoteContentSchema.parse({
    title: 'Kitchen audio and network', laborRateCents: 11500, discountBps: 500, taxBps: 600,
    presentation: { ...PROTECH_PRESENTATION, ...change },
    paymentSchedule: [{ id: 'deposit', label: 'Deposit', basisPoints: 10000, due: 'On acceptance' }],
    adjustments: [{ id: 'handling', label: 'Handling', amountCents: 200 }],
    lines: [
      { id: 'speaker', name: 'Ceiling speaker', quantity: 2, priceCents: 12555, laborHours: 0.5,
        manufacturer: 'Acoustic Co', model: 'C65', sku: 'internal-code', description: 'Flush mounted pair.',
        location: 'Kitchen', system: 'Audio' },
      { id: 'volume', name: 'Volume control', quantity: 1, priceCents: 6490, location: 'Kitchen', system: 'Audio' },
      { id: 'wifi', name: 'Access point', quantity: 1, priceCents: 8000, location: 'Kitchen', system: 'Network' },
      { id: 'adapter', name: 'Bluetooth adapter', quantity: 1, priceCents: 3900, optional: true, selected: false },
      { id: 'service', name: 'Programming', kind: 'labor', quantity: 2, priceCents: 11800 },
      { id: 'mounts', name: 'Mounts', kind: 'allowance', quantity: 1, priceCents: 5100 },
      { id: 'fee', name: 'Project management', kind: 'allowance', ruleKey: 'pm', feePercent: 4, quantity: 1, priceCents: 6000 },
    ],
  });
  return buildCustomerDocument({
    content, number: 'Q-101', version: 2, expiresOn: '2030-01-24', projectName: 'Kitchen',
    company: { name: 'ProTech Audio & Video', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' },
    client: { name: 'Example home', contact: '', email: '', phone: '', address: '' },
  });
}

async function readPdf(change: Partial<Presentation> = {}) {
  const doc = fixture(change);
  const snapshot = canonicalJson(doc);
  const { bytes, pageCount } = await proposalPdf(doc);
  expect(canonicalJson(doc)).toBe(snapshot);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: bytes, disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    expect(pdf.numPages).toBe(pageCount);
    const pages: string[] = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const text = (await page.getTextContent()).items.map(i => 'str' in i ? i.str : '').join(' ');
      pages.push(text.replace(/\s+/g, ' ').trim());
    }
    const acceptance = pages.pop();
    expect(acceptance).toContain('Acceptance');
    expect(acceptance).toContain('Q-101 (version 2) for ' + formatCents(doc.totals.totalCents));
    expect(acceptance).toContain('Signature Name Date');
    const body = pages.join(' ');
    expect(body).toContain('valid through 2030-01-24');
    expect(body).toContain('Total $846.00');
    return body;
  } finally {
    await task.destroy();
  }
}

it('keeps the signature PDF in sync with nested equipment totals and independently priced options', async () => {
  const text = await readPdf();
  expect(text).toContain('Kitchen $396.00 Audio $316.00 2 × Ceiling speaker');
  expect(text).toContain('Acoustic Co C65 · Flush mounted pair.');
  expect(text).toContain('Network $80.00 1 × Access point');
  expect(text).toContain('Bluetooth adapter $39.00');
  expect(text).toContain('Installation & labor $351.00 Project management $60.00 Mounts $51.00');
  expect(text).toContain('Discount -$42.90 Handling $2.00 Subtotal $817.10');
  expect(text).not.toMatch(/internal-code|\$125\.55|\$251\.10|\$64\.90|\$118\.00|\$236\.00|\d hr/);
});

it('keeps a hidden discount in the net project price and withholds disabled details', async () => {
  const text = await readPdf({
    showGroupTotals: false, showSystemTotals: false, showQuantity: false, showModelNumbers: false, showDescriptions: false,
    showSubtotal: false, showDiscount: false, showOptionalPrices: false,
  });
  expect(text).toContain('Kitchen Audio Ceiling speaker');
  expect(text).toContain('Project price $815.10 Project management Mounts Handling $2.00');
  expect(text).not.toMatch(/Discount|Subtotal|Acoustic Co|C65|Flush mounted|×|\$(42\.90|39\.00|316\.00|396\.00|60\.00|51\.00)/);
});

it('honors price columns, labor summary and discount percentage independently', async () => {
  const text = await readPdf({
    showItemPrices: true, showUnitPrices: true, showExtendedPrices: false, showLaborHours: true,
    discountAsPercent: true, separateLabor: false, groupBySystem: false,
  });
  expect(text).toContain('Kitchen $396.00 2 × Ceiling speaker (1 hr) $125.55 each');
  expect(text).toContain('Programming (2 hr)');
  expect(text).toContain('Equipment and installation $747.00');
  expect(text).toContain('Discount (5%) -$42.90');
  expect(text).not.toMatch(/\$251\.10|\$236\.00|\$316\.00|internal-code/);
});

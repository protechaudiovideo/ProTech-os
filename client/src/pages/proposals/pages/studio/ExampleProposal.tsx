import { ArrowLeft, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { buildCustomerDocument } from '@shared/proposals/document';
import { quoteContentSchema } from '@shared/proposals/schemas';
import { ProposalDocument } from '../../components/proposal/ProposalDocument';
import { Banner, Button, PageHeader } from '../../components/ui';

const SONOS = 'https://media.sonos.com/images/znqtjj88/production/';

/**
 * A fictional example rendered entirely in the browser with the same document builder
 * used for real proposals. It reads and writes no records.
 */
function exampleDocument() {
  const content = quoteContentSchema.parse({
    title: 'Example — whole-home music, Wi-Fi and lighting',
    summary:
      'This is a fictional example that shows how a Fieldline proposal reads: grouped by room, with device photos, a clear investment summary, milestone payments, and optional support plans. No real client, price or approval is involved.',
    scope:
      'Supply, install, configure and commission:\n• Kitchen: streaming amplifier with a pair of in-ceiling speakers.\n• Primary bedroom: two compact smart speakers.\n• Whole home: managed PoE switch and two Wi-Fi 7 access points.\n• Living room: smart dimmer with a handheld remote.\n\nIncludes programming, testing and a walkthrough of every system.',
    assumptions: 'Attic access is available above the kitchen.\nExisting electrical boxes are suitable for the dimmer.',
    exclusions: 'Patio audio.\nDrywall patching and painting.',
    terms: 'Example terms: payments follow the milestone schedule. Equipment is ordered after the deposit.',
    serviceTerms: 'Example: 1-year workmanship warranty; manufacturer warranties pass through.',
    revisionNote: 'Example revision note: added a second access point upstairs.',
    taxBps: 700,
    adjustments: [{ id: 'adj-1', label: 'Example courtesy credit', amountCents: -15_000, taxable: false }],
    paymentSchedule: [
      { id: 'deposit', label: 'Deposit', basisPoints: 5000, due: 'Due on acceptance' },
      { id: 'installation', label: 'Installation', basisPoints: 4000, due: 'Due before installation begins' },
      { id: 'final', label: 'Final', basisPoints: 1000, due: 'Due on completion' },
    ],
    supportPlans: [
      { id: 'p1', name: 'Essential Care (example)', description: 'Remote support during business hours.', monthlyCents: 4_900, selected: false, terms: 'Example plan terms.' },
      { id: 'p2', name: 'Priority Care 24/7 (example)', description: 'Remote support any time plus an annual visit.', monthlyCents: 14_900, selected: true, terms: 'Example plan terms.' },
    ],
    lines: [
      { id: 'e1', name: 'Sonos Amp', manufacturer: 'Sonos', model: 'Amp', sku: 'AMPG1US1BLK', quantity: 1, priceCents: 69_900, laborHours: 1.5, location: 'Kitchen', system: 'Audio', imageUrl: `${SONOS}b61e87d3437732710e0f32418414225ef3a6c176-2000x2000.png`, description: 'Streaming amplifier, 125 W per channel.' },
      { id: 'e2', name: 'In-ceiling speaker pair (6-inch)', manufacturer: 'Sonos', model: 'In-Ceiling', sku: 'INCLGWW1', quantity: 1, priceCents: 79_900, laborHours: 3, location: 'Kitchen', system: 'Audio' },
      { id: 'e3', name: 'Sonos Era 100', manufacturer: 'Sonos', model: 'Era 100', sku: 'E10G1US1BLK', quantity: 2, priceCents: 24_900, laborHours: 0.5, location: 'Primary bedroom', system: 'Audio', imageUrl: `${SONOS}c730c924a2d9fe4d3a3b9b9cb7432b7afd0ab392-2000x2000.png` },
      { id: 'e4', name: 'Wi-Fi 7 access point', manufacturer: 'Example', model: 'AP-7', sku: 'AP-7', quantity: 2, priceCents: 21_900, laborHours: 1, location: 'Whole home', system: 'Networking' },
      { id: 'e5', name: '24-port PoE switch', manufacturer: 'Example', model: 'SW-24P', sku: 'SW-24P', quantity: 1, priceCents: 99_900, laborHours: 2, location: 'Utility closet', system: 'Networking' },
      { id: 'e6', name: 'Smart dimmer with remote', manufacturer: 'Example', model: 'DIM-1', sku: 'DIM-1', quantity: 1, priceCents: 10_800, laborHours: 0.75, location: 'Living room', system: 'Lighting' },
      { id: 'o1', name: 'Dining room smart dimmer (option)', manufacturer: 'Example', model: 'DIM-1', sku: 'DIM-1', quantity: 1, priceCents: 7_900, laborHours: 0.5, location: 'Dining room', system: 'Lighting', optional: true, selected: false },
      { id: 'l1', kind: 'labor', name: 'Programming & commissioning', quantity: 6, priceCents: 12_500, location: 'Whole home', system: 'Programming', taxable: false },
    ],
  });
  return buildCustomerDocument({
    content,
    number: 'EXAMPLE-1001',
    version: 1,
    expiresOn: '2026-12-31',
    projectName: 'Example residence (fictional)',
    company: { name: 'Example Integrations (fictional)', email: 'hello@example.test', phone: '(555) 010-0000', address: '1 Example Way\nAnytown', logoUrl: '', accentColor: '#11604F', tagline: 'Audio · Video · Networks · Lighting', website: '' },
    client: { name: 'Example Client (fictional)', contact: 'Pat Example', email: 'pat@example.test', phone: '', address: '2 Sample Street\nAnytown' },
  });
}

export default function ExampleProposal() {
  const doc = useMemo(exampleDocument, []);
  return (
    <div className="stack-l">
      <div className="no-print">
        <Link to="/studio" className="small row" style={{ gap: 4 }}>
          <ArrowLeft size={14} aria-hidden /> Proposal Studio
        </Link>
      </div>
      <div className="no-print">
        <PageHeader
          title="Example proposal"
          sub="Fictional sample rendered in your browser. It creates no records and is not a real offer."
          actions={
            <Button icon={<Printer aria-hidden />} onClick={() => window.print()}>
              Print example
            </Button>
          }
        />
        <Banner kind="test" title="Fictional example">
          Names, prices and products below are examples only. Your real proposals use your company settings, client records and catalog prices.
        </Banner>
      </div>
      <ProposalDocument document={doc} />
    </div>
  );
}

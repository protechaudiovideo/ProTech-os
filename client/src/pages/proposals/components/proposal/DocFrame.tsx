import { ArrowLeft, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { CustomerDocument } from '@shared/proposals/document';
import { ButtonLink, Button } from '../ui';
import './docframe.css';

function cssString(s: string): string {
  return `"${s.replace(/[\\"]/g, (m) => `\\${m}`).replace(/[\r\n<>{}]+/g, ' ')}"`;
}

/**
 * Standalone, print-friendly frame for owner-only proposal views. The toolbar is hidden
 * when printing; printed pages repeat the proposal number and company in the page
 * margins and number every page.
 */
export function DocFrame({
  backTo,
  backLabel,
  label,
  actions,
  document: doc,
  children,
}: {
  backTo: string;
  backLabel: string;
  label: ReactNode;
  actions?: ReactNode;
  document?: CustomerDocument | null;
  children: ReactNode;
}) {
  const running = doc ? `${doc.proposal.number} v${doc.proposal.version} · ${doc.proposal.title}` : '';
  const company = doc?.preparedBy.name ?? '';
  return (
    <div className="docframe">
      {doc && (
        <style>{`@page { size: letter; margin: 0.7in 0.6in 0.75in;
  @top-left { content: ${cssString(company)}; font: 8pt sans-serif; color: #6b7280; }
  @top-right { content: ${cssString(running.slice(0, 90))}; font: 8pt sans-serif; color: #6b7280; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt sans-serif; color: #6b7280; }
  @bottom-left { content: ${cssString(doc.proposal.expiresOn ? `Valid through ${doc.proposal.expiresOn}` : '')}; font: 8pt sans-serif; color: #6b7280; } }`}</style>
      )}
      <header className="docframe-bar no-print">
        <ButtonLink variant="ghost" size="s"><Link to={backTo}>
          <ArrowLeft aria-hidden /> {backLabel}
        </Link></ButtonLink>
        <div className="docframe-label grow">{label}</div>
        <div className="row">
          {actions}
          <Button size="s" variant="primary" icon={<Printer aria-hidden />} onClick={() => window.print()} disabled={!doc}>
            Print / Save PDF
          </Button>
        </div>
      </header>
      <main className="docframe-main" id="main">
        {children}
      </main>
    </div>
  );
}

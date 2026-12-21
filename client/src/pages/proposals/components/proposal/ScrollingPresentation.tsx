import { Presentation, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { CustomerDocument } from '@shared/proposals/document';
import { ProposalDocument } from './ProposalDocument';

/** Staff-only reading view. Keep editor controls and signing out of the meeting. */
export function ScrollingPresentation({ doc, onSlides, onExit }: {
  doc: CustomerDocument;
  onSlides: () => void;
  onExit: () => void;
}) {
  const reader = useRef<HTMLElement>(null);
  useEffect(() => {
    reader.current?.focus({ preventScroll: true });
  }, []);
  return (
    <main className="scrolling-presentation" aria-label="Scrolling proposal" tabIndex={-1} ref={reader}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.currentTarget.querySelector('dialog[open]')) onExit();
      }}>
      <ProposalDocument document={doc} toolbar={
        <div className="proposal-toolbar">
          <button type="button" aria-label="Exit presentation" onClick={onExit}><X size={17} /> Exit</button>
          <button type="button" aria-label="Switch to animated slides" onClick={onSlides}><Presentation size={17} /> Slides</button>
        </div>
      } />
    </main>
  );
}

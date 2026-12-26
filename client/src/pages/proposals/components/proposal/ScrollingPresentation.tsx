import { Button } from '@/components/ui/button';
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
        if (event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node) && !event.currentTarget.querySelector('dialog[open]')) onExit();
      }}>
      <ProposalDocument document={doc} toolbar={
        <div className="proposal-toolbar">
          <Button surface="media-command" data-tap="inline" type="button" aria-label="Exit presentation" onClick={onExit}><X /> Exit</Button>
          <Button surface="media-command" data-tap="inline" type="button" aria-label="Switch to animated slides" onClick={onSlides}><Presentation /> Slides</Button>
        </div>
      } />
    </main>
  );
}

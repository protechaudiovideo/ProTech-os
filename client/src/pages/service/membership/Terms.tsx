import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LayoutRow } from '@/components/ui/layout-stack';
// Reflowed text of the attached PDF, keeping the original page boundaries for cross-reference.
import pages from './terms-v4.json';

const heading =
  /^(ProTech Installers LLC Terms of Service|Priority Membership|Signature Membership|Proactive Membership|Essentials \+ Membership|Labor Billing Policies|Service Policies|General Support Terms|Billing Policies|Cancellation\.)/;

function Reader() {
  const [location, jump] = useState<{ page: number; section?: string }>({ page: 1 });
  const { page, section } = location;
  // Section shortcuts start at the selected paragraph. Preserve the PDF page
  // number and offer the complete page without relying on scroll offsets.
  const paragraphs = pages[page - 1];
  const start = section
    ? Math.max(
        0,
        paragraphs.findIndex((line) => line.startsWith(section)),
      )
    : 0;
  const turn = (delta: number) => jump({ page: Math.min(pages.length, Math.max(1, page + delta)) });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Service plan terms</DialogTitle>
        <DialogDescription>ProTech Installers LLC · April 23, 2026 · Version 4.0</DialogDescription>
      </DialogHeader>
      <LayoutRow className="justify-between">
        <LayoutRow wrap={false}>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={page === 1}
            aria-label="Previous page"
            onClick={() => turn(-1)}
          >
            <ChevronLeft />
          </Button>
          <span aria-live="polite" className="text-small tabular-nums">
            {page} of {pages.length}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={page === pages.length}
            aria-label="Next page"
            onClick={() => turn(1)}
          >
            <ChevronRight />
          </Button>
        </LayoutRow>
        <Button asChild variant="secondary" size="sm" inset="compact">
          <a download="ProTech - Service plan terms.pdf" href="/membership/terms-v4.pdf" aria-label="Download full PDF">
            <Download /> PDF
          </a>
        </Button>
      </LayoutRow>
      <div
        className="term-sheet relative min-w-0 overflow-auto overscroll-contain rounded-lg border p-4 text-base leading-relaxed [overflow-wrap:anywhere]"
        tabIndex={0}
        ref={(node) => {
          if (node) node.scrollTop = 0;
        }}
        aria-label="Service plan terms document"
        role="region"
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault();
            turn(event.key === 'ArrowRight' ? 1 : -1);
          }
        }}
      >
        {!section && (
          <p className="border-b pb-3 text-small text-ink-muted">
            Text view · Download the PDF for the original formatting.
          </p>
        )}
        <div className="reflow">
          {paragraphs.slice(start).map((text, index) => (
            <p
              key={index}
              className={
                index === 0 && section
                  ? 'text-pane-title text-brand-ink'
                  : heading.test(text)
                    ? 'mt-4 text-pane-title text-brand-ink'
                    : 'mt-3'
              }
              data-destination={section && text.startsWith(section) ? '' : undefined}
            >
              {text}
            </p>
          ))}
        </div>
        {section && (
          <Button type="button" variant="link" size="inline" tone="brand" onClick={() => jump({ page })}>
            Show all of page {page}
          </Button>
        )}
      </div>
      <DialogFooter layout="compact" className="justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          inset="tight"
          onClick={() => jump({ page: 3, section: 'Priority Membership:' })}
        >
          Priority · p. 3
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          inset="tight"
          onClick={() => jump({ page: 10, section: 'Billing Policies.' })}
        >
          Billing · p. 10
        </Button>
        <DialogClose asChild>
          <Button type="button" size="sm" inset="compact">
            Done
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

export function Terms({ open, onOpenChange }: { open: boolean; onOpenChange: (value: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeFirst
        viewport="preview"
        inset="compact"
        className="max-w-3xl grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-3"
      >
        <Reader />
      </DialogContent>
    </Dialog>
  );
}

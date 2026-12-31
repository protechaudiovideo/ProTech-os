import { useRef } from 'react';
import { Download } from 'lucide-react';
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
import { currentTermsVersion, priorityEditions, type TermsVersion } from '@shared/service-membership';
import { termsFlow } from './terms-flow';
import './terms.css';

export function Terms({ open, onOpenChange, version = currentTermsVersion }: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  version?: TermsVersion;
}) {
  const edition = priorityEditions[version];
  const priority = useRef<HTMLHeadingElement>(null);
  const billing = useRef<HTMLHeadingElement>(null);
  const jump = (heading: HTMLHeadingElement | null) => {
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeFirst
        viewport="preview"
        inset="compact"
        className="max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] gap-3"
      >
        <DialogHeader>
          <DialogTitle>ProTech Audio &amp; Video<span className="sr-only"> service plan terms</span></DialogTitle>
          <DialogDescription>{edition.label}</DialogDescription>
        </DialogHeader>
        <div
          className="term-sheet min-w-0 overflow-auto overscroll-contain border-y [overflow-wrap:anywhere]"
          tabIndex={0}
          aria-label="Service plan terms document"
          role="region"
        >
          <article className="reflow mx-auto max-w-prose py-4">
            {termsFlow[version].map(({ type, text, lead }, i) => {
              if (type === 'title') {
                const suffix = 'Terms of Service';
                return (
                  <h2 key={i}>
                    <span className="block text-pane-title font-normal text-ink-muted">{text.slice(0, -suffix.length)}</span>
                    {suffix}
                  </h2>
                );
              }
              if (type === 'subhead') return <h4 key={i}>{text}</h4>;
              if (type === 'section') {
                const ref = text === 'Priority Membership:' ? priority : text === 'Billing Policies.' ? billing : undefined;
                return (
                  <h3 key={i} ref={ref} tabIndex={ref ? -1 : undefined}>
                    {text}
                  </h3>
                );
              }
              return (
                <p key={i}>
                  {lead && <strong>{lead}</strong>}
                  {text.slice(lead?.length ?? 0)}
                </p>
              );
            })}
          </article>
        </div>
        <DialogFooter layout="compact" className="justify-between">
          <Button type="button" variant="ghost" size="sm" inset="tight" onClick={() => jump(priority.current)}>
            Priority
          </Button>
          <Button type="button" variant="ghost" size="sm" inset="tight" onClick={() => jump(billing.current)}>
            Billing
          </Button>
          <Button asChild variant="secondary" size="sm" inset="tight">
            <a download="ProTech - Service plan terms.pdf" href={edition.pdf} aria-label="Download full PDF">
              <Download /> PDF
            </a>
          </Button>
          <DialogClose asChild>
            <Button type="button" size="sm" inset="compact">
              Done
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

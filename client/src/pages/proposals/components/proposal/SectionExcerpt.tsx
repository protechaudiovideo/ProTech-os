import { useId, useRef, useState, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/ui/disclosure';

/** A short verbatim opening. Never shorten the actual rich text, contract, or printed copy. */
function opening(text: string) {
  const source = text.trim();
  if (source.length <= 164) return '';
  // Skip a short heading at the start of an imported scope. Its full markup
  // stays in the disclosure and in print.
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const first = lines.find(line => line.length > 40 || /[.!?]$/.test(line)) ?? lines.slice(0, 2).join(' ');
  const sentences = first.match(/.*?(?:[.!?](?=\s+[A-Z0-9])|$)/g)?.map(line => line.trim()).filter(Boolean) ?? [first];
  const pair = sentences.slice(0, 2).join(' ');
  if (pair.length <= 164) return pair;
  if (sentences[0].length <= 164) return sentences[0];
  const words = first.slice(0, 164).replace(/\s+\S*$/, '').trimEnd();
  return words + '…';
}

export function SectionExcerpt({ text, label, children }: { text: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const container = useRef<HTMLDivElement>(null);
  const excerpt = opening(text);
  if (!excerpt) return <>{children}</>;

  function toggle() {
    // A long section can end several screens below its heading. Keep the same
    // heading and toggle in view when the reader folds it back up from there.
    const section = container.current?.closest('section');
    const restore = open && section && section.getBoundingClientRect().top < 0;
    setOpen(value => !value);
    if (restore) requestAnimationFrame(() => section.scrollIntoView({ block: 'start', behavior: 'instant' }));
  }

  return (
    <div ref={container} className="pdoc-excerpt">
      {!open && <p className="pdoc-opening print:hidden">{excerpt}</p>}
      <div id={detailId} className={open ? undefined : 'hidden print:block'}>{children}</div>
      <div className="mt-1 print:hidden">
        <DisclosureButton expanded={open} aria-controls={detailId} onClick={toggle}
          className="text-control text-primary">
          {open ? 'Show less' : 'Read more'}<span className="sr-only"> {label}</span>
        </DisclosureButton>
      </div>
    </div>
  );
}

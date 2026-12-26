import { SearchSurface } from '@/components/ui/design-surface';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppBackButton } from './AppBack';
import './page-tools.css';

export function usePageSlots() {
  const [sections, setSections] = useState<HTMLDivElement | null>(null);
  const [picker, setPicker] = useState<HTMLDivElement | null>(null);
  const [hasTitle, setHasTitle] = useState(false);
  const [title, setTitle] = useState<HTMLHeadingElement | null>(null);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  return useMemo(() => ({ picker, setPicker, hasTitle, setHasTitle, sections, setSections, title, setTitle, tools, setTools }), [sections, title, tools, picker, hasTitle]);
}
export const PageSlots = createContext<ReturnType<typeof usePageSlots> | null>(null);

// Keep each page's router, query client and event handlers in place. The shell
// provides stable DOM targets so resizing never remounts a focused search field.
export function PageRow() {
  const slots = useContext(PageSlots)!;
  return (
    <div className="pilot-slot universal-slot">
      <div className="pilot-row universal-row" data-testid="page-toolbar">
        <AppBackButton />
        <div className="universal-heading">
          <h1 ref={slots.setTitle} />
          <div className="section-host" ref={slots.setPicker} />
        </div>
        <div className="universal-tools" ref={slots.setTools} />
      </div>
    </div>
  );
}

export function PageTools({ search, searchWidth, action, secondaryAction, filters, more }: {
  /** Reserve space for a longer hint or inline filter on tablet and desktop. */
  searchWidth?: 'wide';
  search?: ReactNode; action?: ReactNode; secondaryAction?: ReactNode; filters?: ReactNode; more?: ReactNode;
}) {
  const slots = useContext(PageSlots);
  const content = <>
    {search ? (
      <div className="pilot-dock" data-search-width={searchWidth}>
        <SearchSurface>{search}</SearchSurface>
        {action && <div className="pilot-action">{action}</div>}
      </div>
    ) : action && <div className="page-actions">{action}</div>}
    {/* Keep secondary commands after the primary in DOM and keyboard order,
        even when permission checks resolve after the search bar mounts. */}
    {secondaryAction && <div className="page-actions">{secondaryAction}</div>}
    {filters && <div className="pilot-filter">{filters}</div>}
    {more && <div className="pilot-more">{more}</div>}
  </>;
  return slots ? (slots.tools && createPortal(content, slots.tools)) : content;
}

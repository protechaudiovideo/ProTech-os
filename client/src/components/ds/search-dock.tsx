import { createContext, forwardRef, useContext, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Link } from 'wouter';
import { Button, type ButtonProps } from '@/components/ui/button';
import { SearchSurface } from '@/components/ui/design-surface';

const Standalone = createContext(false);

// A directory can lose search when empty or when drilling into a record.
// Only the action beside a search field should lose its visible label.
export function SearchDock({ search, searchWidth, action }: {
  search?: ReactNode; searchWidth?: 'wide'; action?: ReactNode;
}) {
  if (!search) return action ? (
    <div className="page-actions"><Standalone.Provider value>{action}</Standalone.Provider></div>
  ) : null;
  return (
    <div className="pilot-dock" data-search-width={searchWidth}>
      <SearchSurface>{search}</SearchSurface>
      {action && <div className="pilot-action">{action}</div>}
    </div>
  );
}

type AddProps = Omit<ButtonProps, 'children' | 'size' | 'iconOnly' | 'asChild' | 'surface'> & {
  label: string;
  href?: string;
};

// Preserve a single focusable target for ordinary commands, links and dialog triggers.
export const SearchAddButton = forwardRef<HTMLButtonElement, AddProps>(
  ({ label, href, ...props }, ref) => {
    const standalone = useContext(Standalone);
    const content = <><Plus aria-hidden />{standalone && label}</>;
    return (
      <Button {...props} ref={ref} asChild={!!href} size={standalone ? 'sm' : 'icon'}
        title={label} aria-label={label}>
        {href ? <Link href={href}>{content}</Link> : content}
      </Button>
    );
  },
);
SearchAddButton.displayName = 'SearchAddButton';

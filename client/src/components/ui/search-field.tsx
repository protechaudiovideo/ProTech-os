import { forwardRef, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Input, type InputProps } from './input';
import { SearchSurface } from './design-surface';
import { cn } from '@/lib/utils';

type SearchFieldProps = Omit<InputProps, 'type' | 'variant' | 'leadingIconInset'> & {
  label: string;
  /** PageTools and PilotHeader already provide the search surface. */
  inToolbar?: boolean;
  suffix?: ReactNode;
  variant?: 'default' | 'embedded';
};

/** Keep one input, accessible name and icon inset for both search locations.
 * Width and placement apply to the host, never to the glyph or text inset. */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(
  function SearchField({ label, placeholder = label, inToolbar, className, suffix, variant, ...props }, ref) {
    const host = cn('relative flex min-w-0 items-center', className);
    const field = <>
      <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4" />
      <Input {...props} type="search" ref={ref} aria-label={label} placeholder={placeholder} leadingIconInset
        variant={inToolbar ? variant : 'default'} trailingIconInset={!!suffix || props.trailingIconInset}
        className={cn(variant === 'embedded' && 'flex-1', !!suffix && '[&::-webkit-search-cancel-button]:hidden')} />
      {suffix}
    </>;
    return inToolbar ? <div className={host}>{field}</div>
      : <SearchSurface variant="inline" className={host}>{field}</SearchSurface>;
  },
);

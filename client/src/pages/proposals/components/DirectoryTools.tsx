import { Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageTools } from '@/shell/PageTools';
import { scrollPageTop } from '@/lib/scroll-page';

type SearchProps = {
  label: string;
  value: string;
  setValue: (value: string) => void;
};

/** Collapse long hints in narrow columns. Inline editing keeps its current scroll position. */
export function DirectorySearch({ label, value, setValue, placeholder = label, inline = false }: SearchProps & {
  placeholder?: string;
  inline?: boolean;
}) {
  return (
    <div className="relative flex min-w-0 flex-1 items-center @container">
      <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        leadingIconInset className="peer min-w-0 @max-[224px]:placeholder:opacity-0!"
        onChange={e => { setValue(e.target.value); if (!inline) scrollPageTop(); }}
      />
      <span aria-hidden className="pointer-events-none absolute left-9 hidden text-sm text-ink-muted @max-[224px]:peer-placeholder-shown:block">Search</span>
    </div>
  );
}

export function DirectoryTools({ create, ...search }: SearchProps & {
  create?: { label: string; open: () => void };
}) {
  return (
    <PageTools
      search={<DirectorySearch {...search} />}
      action={create && (
        <Button size="sm" aria-label={create.label} onClick={create.open}>
          <Plus aria-hidden /><span className="md:hidden">New</span><span className="hidden md:inline">{create.label}</span>
        </Button>
      )}
    />
  );
}

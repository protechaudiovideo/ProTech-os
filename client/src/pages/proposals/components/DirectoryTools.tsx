import { Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageTools } from '@/shell/PageTools';
import { scrollPageTop } from '@/lib/scroll-page';

export function DirectoryTools({ label, value, setValue, create }: {
  label: string;
  value: string;
  setValue: (value: string) => void;
  create?: { label: string; open: () => void };
}) {
  return (
    <PageTools
      search={
        <div className="relative flex min-w-0 flex-1 items-center @container">
          <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
          <Input type="search" aria-label={label} placeholder={label} value={value}
            className="peer min-w-0 pl-9 @max-[205px]:placeholder:text-transparent"
            onChange={e => { setValue(e.target.value); scrollPageTop(); }} />
          <span aria-hidden className="pointer-events-none absolute left-9 hidden text-sm text-ink-muted @max-[205px]:peer-placeholder-shown:block">Search</span>
        </div>
      }
      action={create && (
        <Button size="sm" aria-label={create.label} onClick={create.open}>
          <Plus aria-hidden /><span className="md:hidden">New</span><span className="hidden md:inline">{create.label}</span>
        </Button>
      )}
    />
  );
}

import { SearchAddButton } from '@/components/ds/search-dock';
import { SearchField } from '@/components/ui/search-field';
import { PageTools } from '@/shell/PageTools';
import { scrollPageTop } from '@/lib/scroll-page';

type SearchProps = {
  label: string;
  value: string;
  setValue: (value: string) => void;
};

export function DirectorySearch({ label, value, setValue }: SearchProps) {
  return <SearchField inToolbar className="flex-1" label={label} value={value}
    onChange={event => { setValue(event.target.value); scrollPageTop(); }} />;
}

export function DirectoryTools({ create, ...search }: SearchProps & {
  create?: { label: string; open: () => void };
}) {
  return (
    <PageTools
      search={<DirectorySearch {...search} />}
      action={create && (
        <SearchAddButton label={create.label} onClick={create.open} />
      )}
    />
  );
}

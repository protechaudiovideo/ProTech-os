import { useId, useState } from 'react';
import { SearchField } from '@/components/ui/search-field';
import { navigateSuggestions, SuggestionLabel, SuggestionMenu, SuggestionOption } from '@/components/ui/suggestion-menu';

interface Props {
  options: readonly { id: string; label: string; detail?: string }[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}

/** The caller supplies eligible destinations. Typing clears the selection so
 * an unfinished search can never submit the previous destination. */
export function DestinationSearch({ options, value, onChange, disabled,
  label = 'Connect to', placeholder = 'Find a room, device or port' }: Props) {
  const id = useId();
  const listId = id + '-results';
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [index, setIndex] = useState(0);
  const open = expanded && !disabled;
  const selected = options.find(option => option.id === value);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const results = query.trim() ? options.filter(option => {
    const text = [option.label, option.detail].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  }) : options;
  const active = results[index] ? index : 0;
  const activeId = open && results.length ? listId + '-' + active : undefined;
  const show = () => {
    setIndex(Math.max(0, results.findIndex(option => option.id === value)));
    setExpanded(true);
  };
  const choose = (i: number) => {
    setQuery('');
    setExpanded(false);
    onChange(results[i].id);
  };
  const field = <div>
    <label htmlFor={id} className="block text-small">{label}</label>
    <SearchField inToolbar id={id} label={label} placeholder={placeholder} disabled={disabled}
      role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={activeId}
      value={open ? query : selected?.label ?? query}
      onFocus={show} onClick={() => { if (!open) show(); }}
      onChange={e => {
        setQuery(e.target.value);
        setExpanded(true);
        setIndex(0);
        if (value) onChange('');
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Tab' || e.key === 'Escape') {
          setExpanded(false);
        } else if (open) {
          if (e.key === 'Enter') e.preventDefault();
          navigateSuggestions(e, active, results.length, setIndex, choose);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          show();
        }
      }}
    />
    <span role="status" className="sr-only">{open && `${results.length} matching destinations`}</span>
  </div>;
  return <SuggestionMenu anchor={field} open={open} onDismiss={() => setExpanded(false)}
    id={listId} activeId={activeId} label="Matching destinations">
    {!results.length && <SuggestionLabel>No matching destinations</SuggestionLabel>}
    {results.map((option, i) =>
      <SuggestionOption id={listId + '-' + i} key={option.id} active={i === active} detail={option.detail}
        onMouseMove={() => setIndex(i)} onClick={() => choose(i)}>{option.label}</SuggestionOption>)}
  </SuggestionMenu>;
}

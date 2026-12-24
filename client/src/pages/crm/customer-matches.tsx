import { ListGroup } from '@/components/ds/list';

// The querying page decides what details to expose and which clients are eligible.
export function CustomerMatches<T extends { id: string; displayName: string }>({
  items, details, onPick,
}: {
  items: T[];
  details: (item: T) => string | null;
  onPick: (item: T) => void;
}) {
  if (!items.length) return null;
  return (
    <ListGroup className="max-h-56 overflow-y-auto rounded-xl">
      {items.map((item) => {
        const meta = details(item);
        return (
          <li key={item.id}>
            <button type="button" className="block w-full px-3 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-accent focus-visible:bg-accent focus-visible:outline-offset-[-2px]"
              onClick={() => onPick(item)} data-testid={`option-customer-${item.id}`}>
              <span className="font-medium">{item.displayName}</span>
              {meta && <span className="block text-xs text-ink-muted">{meta}</span>}
            </button>
          </li>
        );
      })}
    </ListGroup>
  );
}

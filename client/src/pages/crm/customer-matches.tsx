import { ClientResult } from '@/components/ds/client-result';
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
            <ClientResult displayName={item.displayName} detail={meta}
              onClick={() => onPick(item)} data-testid={`option-customer-${item.id}`} />
          </li>
        );
      })}
    </ListGroup>
  );
}

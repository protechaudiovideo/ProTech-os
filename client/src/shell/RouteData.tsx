import { useIsFetching } from '@tanstack/react-query';

// Place once inside each query provider. Only the initial load of an observed
// query can defer a reveal. Cached data, prefetch and background refreshes
// do not count. This signal never hides content or prevents interaction.
export function RouteData() {
  const pending = useIsFetching({
    type: 'active',
    predicate: query => query.state.status === 'pending',
  });
  return pending ? <span hidden data-route-pending="" /> : null;
}

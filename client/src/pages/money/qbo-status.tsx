import { Chip } from './common';

interface QuickBooksStatusProps {
  qbo: { state: 'needs_keys' | 'not_connected' | 'connected'; label: string };
  testId: string;
}

/** Both dashboards receive a short state followed by an optional setup hint.
 * Keep the server's complete message, but let long setting names wrap as text. */
export function QuickBooksStatus({ qbo, testId }: QuickBooksStatusProps) {
  const [state, ...details] = qbo.label.split(' — ');
  return (
    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]" data-testid={testId}>
      <Chip tone={qbo.state === 'connected' ? 'good' : 'muted'}>{state}</Chip>
      {details.length > 0 && ` — ${details.join(' — ')}`}
    </p>
  );
}

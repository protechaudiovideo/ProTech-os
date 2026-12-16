import { Button } from '@/components/ui/button';

/** Keep failed reads distinct from a successful empty list, including an expired session. */
export function LoadError({ label, retry, error }: { label: string; retry?: () => void; error?: unknown }) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  return (
    <div role="alert" className="my-3 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
      <span className="min-w-0 break-words">
        {status === 401 ? 'Your session has expired. Sign in again to continue.'
          : status === 403 ? 'You don’t have access to ' + label + '.'
          : 'Couldn’t load ' + label + '.'}
      </span>
      {retry && <Button type="button" variant="secondary" className="shrink-0" onClick={() => retry()}>Try again</Button>}
    </div>
  );
}

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { usd } from './common';

const labels = {
  invoice: 'Invoices',
  transaction: 'Transactions',
  deposit: 'Deposits',
  settlement: 'Settlement details',
  call: 'Service calls',
  order: 'Purchase orders',
  account: 'Accounts',
};
type Kind = keyof typeof labels;
interface ArchivePage {
  counts: Partial<Record<Kind, number>>;
  total: number;
  rows: Array<{ key: string; data: Record<string, unknown> }>;
}
function valueOf(key: string, v: unknown): string {
  if (typeof v === 'number' && key.endsWith('Cents')) return usd(v);
  if (Array.isArray(v)) return v.map((i) => valueOf('', i)).join('\n');
  if (typeof v === 'object' && v)
    return Object.entries(v)
      .filter(([, item]) => item != null && item !== '')
      .map(([k, item]) => k + ' · ' + valueOf(k, item))
      .join(', ');
  return String(v ?? '');
}

export function DToolsArchive({ initial }: { initial: 'invoice' | 'transaction' }) {
  const [open, toggle] = useState(false);
  const [kind, select] = useState<Kind>(initial);
  const [search, query] = useState('');
  const [offset, page] = useState(0);
  const { data, error, isFetching, refetch } = useQuery<ArchivePage>({
    queryKey: ['/api/money/dtools-archive?' + new URLSearchParams({ kind, search, offset: String(offset) })],
    enabled: open,
  });
  return (
    <section className="mb-4 rounded-lg border">
      <Button variant="ghost" className="w-full justify-start" aria-expanded={open} onClick={() => toggle(!open)}>
        <Archive />
        D-Tools history<span className="ml-auto text-xs text-muted-foreground">Read only</span>
        <ChevronDown className={open ? 'rotate-180' : ''} />
      </Button>
      {open && (
        <div className="space-y-3 border-t p-3 text-sm">
          <p className="text-muted-foreground">
            Historical records stay separate from current balances. Transactions include refunds, returns and
            unsuccessful attempts.
          </p>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Record type"
              className={nativeSelectClass}
              value={kind}
              onChange={(e) => {
                select(e.target.value as Kind);
                page(0);
                query('');
              }}
            >
              {(Object.keys(labels) as Kind[])
                .filter((k) => k === kind || data?.counts[k] != null)
                .map((k) => (
                  <option key={k} value={k}>
                    {labels[k]} {data?.counts[k] != null ? '(' + data.counts[k] + ')' : ''}
                  </option>
                ))}
            </select>
            <Input
              className="min-w-40 flex-1"
              value={search}
              maxLength={150}
              onChange={(e) => {
                page(0);
                query(e.target.value);
              }}
              placeholder="Find a name or reference"
              aria-label="Search D-Tools history"
            />
          </div>
          {error ? (
            <Button variant="outline" onClick={() => void refetch()}>
              Retry loading history
            </Button>
          ) : !data ? (
            <p>Loading history…</p>
          ) : (
            <>
              <div className="divide-y">
                {data.rows.map(({ key, data: d }) => (
                  <details key={kind + key}>
                    <summary className="cursor-pointer py-2 [overflow-wrap:anywhere]">
                      <span className="inline-flex w-[92%] flex-wrap justify-between gap-x-3 align-top">
                        <span className="min-w-0">
                          <strong>{String(d.accountName || d.supplier || labels[kind])}</strong>
                          <span className="block text-xs text-muted-foreground">
                            {[d.invoiceNumber || key, d.date, d.status].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        {typeof d.amountCents === 'number' && (
                          <strong className="tabular-nums">{usd(d.amountCents)}</strong>
                        )}
                      </span>
                    </summary>
                    <dl className="mb-2 space-y-1 rounded-md bg-muted/40 p-3 text-xs">
                      {Object.entries(d)
                        .filter(([, v]) => v != null && v !== '' && (!Array.isArray(v) || v.length))
                        .map(([name, v]) => (
                          <div className="grid gap-1 sm:grid-cols-[10rem_1fr]" key={name}>
                            <dt className="capitalize text-muted-foreground">
                              {name.replace(/Cents$/, '').replace(/([A-Z])/g, ' $1')}
                            </dt>
                            <dd className="whitespace-pre-line [overflow-wrap:anywhere]">{valueOf(name, v)}</dd>
                          </div>
                        ))}
                    </dl>
                  </details>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-xs" aria-live="polite">
                  {data.total
                    ? offset + 1 + '–' + (offset + data.rows.length) + ' of ' + data.total
                    : 'No records found'}
                </span>
                {!!offset && (
                  <Button size="sm" variant="outline" disabled={isFetching} onClick={() => page(offset - 25)}>
                    Previous
                  </Button>
                )}
                {offset + data.rows.length < data.total && (
                  <Button size="sm" variant="outline" disabled={isFetching} onClick={() => page(offset + 25)}>
                    Next
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

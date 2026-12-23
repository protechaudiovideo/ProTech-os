import { useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fieldClass } from '@/components/ui/kit-styles';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { queryClient as appCache } from '@/lib/queryClient';
import type { WarehouseBoard, WarehouseItem } from '@shared/fulfillment';
import { productAction, type ProductAction, type ProductCheck } from '@shared/product-checks';

type Action = ProductAction['action'];
const title = { flag: 'Flag discrepancy', verify: 'Verify match', dismiss: 'Dismiss error' };
const reference = { flag: 'Reference', verify: 'Verification reference', dismiss: 'Dismissal reason' };
const kinds = { finish: 'Finish', model: 'Model', fit: 'Fit' };
const field = 'grid min-w-0 gap-1.5';
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function hasOpenCheck(item: WarehouseItem) {
  return !!item.productCheck && !item.productCheck.resolution;
}

export function canCheck(action: Action, board: WarehouseBoard, item: WarehouseItem) {
  if (!board.projectId || !item.checkVersion) return false;
  if (action === 'flag') return board.canEdit && !hasOpenCheck(item);
  if (!hasOpenCheck(item)) return false;
  return action === 'dismiss' ? !!board.canDismissCheck : !!board.canVerifyCheck && !item.productCheck?.scopeChanged;
}

function CheckDetails({ check }: { check: ProductCheck }) {
  if (check.scopeChanged) return null;
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      {check.expected && <p><span className="text-muted-foreground">Expected</span> · {check.expected}</p>}
      {check.observed && <p><span className="text-muted-foreground">Observed</span> · {check.observed}</p>}
      {check.proof && <p><span className="text-muted-foreground">Reference</span> · {check.proof}</p>}
      {check.evidence && check.resolution && (
        <p><span className="text-muted-foreground">{reference[check.resolution]}</span> · {check.evidence}</p>
      )}
    </div>
  );
}

export interface CheckEdit {
  item: WarehouseItem;
  action: Action;
}

export function ProductCheckNotice({ item, board, open }: {
  item: WarehouseItem;
  board: WarehouseBoard;
  open: (edit: CheckEdit) => void;
}) {
  const check = item.productCheck;
  if (!check) return null;
  if (check.resolution) {
    if (check.scopeChanged) return null;
    return (
      <details>
        <summary className="cursor-pointer py-2 text-sm font-medium">
          {check.resolution === 'verify' ? 'Match verified' : 'Check dismissed'} · {kinds[check.kind]}
          {check.confirmed && ' · ' + check.confirmed}
        </summary>
        <CheckDetails check={check} />
      </details>
    );
  }
  const due = new Date(check.dueOn + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  const verify = canCheck('verify', board, item);
  const dismiss = canCheck('dismiss', board, item);
  return (
    <section className="space-y-2 rounded-lg bg-surface-sunk p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-semibold">{check.scopeChanged ? 'Equipment changed' : kinds[check.kind] + ' check'}</h3>
        <StatusBadge tone="warn">On hold</StatusBadge>
        <p className="text-[13px] text-muted-foreground sm:ml-auto">
          PM follow-up · <time dateTime={check.dueOn}>{due}</time>
        </p>
      </div>
      {check.scopeChanged ? (
        <p>The earlier details are hidden. Only the owner can dismiss this check if it no longer applies.</p>
      ) : (
        <CheckDetails check={check} />
      )}
      <p>Verify the matching item before buying or packing.</p>
      {(verify || dismiss) && (
        <div className="flex flex-wrap gap-1">
          {verify && <Button variant="outline" size="sm" onClick={() => open({ item, action: 'verify' })}>{title.verify}</Button>}
          {dismiss && <Button variant="ghost" size="sm" onClick={() => open({ item, action: 'dismiss' })}>{title.dismiss}</Button>}
        </div>
      )}
    </section>
  );
}

export function ProductCheckDialog({ edit, board, close, path }: {
  edit: CheckEdit;
  board: WarehouseBoard;
  close: () => void;
  path: string;
}) {
  const { item, action } = edit;
  const attempt = useRef({ eventId: '', payload: '' });
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const { toast } = useToast();
  const cache = useQueryClient();
  const current = board.items.find((row) => row.itemId === item.itemId);
  const check = current?.productCheck;
  // Keep a draft tied to the item and revision that the user actually reviewed.
  const stale = !current || current.checkVersion !== item.checkVersion ||
    check?.id !== item.productCheck?.id || !canCheck(action, board, current);
  const refresh = async () => {
    // Inventory has its own query client. The materials list ID is not the CRM job ID.
    void appCache.invalidateQueries({
      predicate: ({ queryKey }) => {
        const key = String(queryKey[0]);
        return key === '/api/today' || key === '/api/purchasing/to-order' ||
          key.startsWith('/api/lifecycle/my-day') || /^\/api\/lifecycle\/jobs\/[^/]+\/(readiness|visits)$/.test(key);
      },
    });
    await cache.invalidateQueries({ queryKey: [path] });
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending || stale) return;
    const form = new FormData(e.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    const confirmed = text('confirmed');
    if (!text('proof') || (action === 'verify' && !confirmed)) {
      setError(action === 'verify' ? 'Enter the confirmed value and its reference.' : 'Enter a short reference.');
      return;
    }
    if (action === 'verify' && check?.expected && normalize(check.expected) !== normalize(confirmed)) {
      setError('The confirmed value must match the expected value. Keep the check open if the item differs.');
      return;
    }
    const values = {
      action, projectId: board.projectId, itemId: item.itemId, version: item.checkVersion, proof: text('proof'),
      ...(action === 'flag' ? {
        kind: text('kind'), expected: text('expected') || undefined, observed: text('observed') || undefined,
        dueOn: text('dueOn'),
      } : { checkId: check?.id }),
      ...(action === 'verify' && { confirmed }),
    };
    const payload = JSON.stringify(values);
    if (attempt.current.payload !== payload) attempt.current = { payload, eventId: crypto.randomUUID() };
    const parsed = productAction.safeParse({ ...values, eventId: attempt.current.eventId });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the details.');
      return;
    }
    setError('');
    setPending(true);
    try {
      await post(path + '/check', parsed.data);
      await refresh();
      toast({ title: action === 'flag' ? 'Discrepancy flagged' : action === 'verify' ? 'Match verified' : 'Check dismissed' });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the check. Try again.');
      if (err instanceof ApiError && [409, 412].includes(err.status)) await refresh();
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) close(); }}>
      <DialogContent data-glass-off className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title[action]}</DialogTitle>
          <DialogDescription>{current?.item ?? 'Equipment check'}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid min-w-0 gap-2 text-sm">
          {stale && !pending && (
            <p role="alert">The equipment or check changed. Review the latest details before trying again.</p>
          )}
          {current && !(stale && check?.scopeChanged) && (
            <fieldset disabled={pending || stale} className="grid min-w-0 gap-3">
              {action === 'flag' ? (
                <>
                  <div className={field}>
                    <Label htmlFor="check-kind">Check for</Label>
                    <select
                      id="check-kind"
                      required
                      name="kind"
                      defaultValue=""
                      className={fieldClass + ' h-9 min-w-0 px-3'}
                    >
                      <option value="">Choose a detail</option>
                      <option value="model">Model</option>
                      <option value="fit">Fit</option>
                      <option value="finish">Finish</option>
                    </select>
                  </div>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <label className={field}>
                      Expected value (optional)
                      <Input name="expected" maxLength={80} />
                    </label>
                    <label className={field}>
                      Observed value (optional)
                      <Input name="observed" maxLength={80} />
                    </label>
                  </div>
                  <div className="grid min-w-0 gap-1">
                    <label className={field}>
                      Follow-up date
                      <Input name="dueOn" type="date" required className="min-w-0" />
                    </label>
                    <p className="text-[13px] text-muted-foreground">Owner · Project manager (PM)</p>
                  </div>
                </>
              ) : (
                <>
                  {!stale && check && <CheckDetails check={check} />}
                  {action === 'verify' ? (
                    <>
                      <p>Record the exact match only. Substitutions and orders need separate approval. No order will restart.</p>
                      <label className={field}>
                        Confirmed value
                        <Input required autoComplete="off" name="confirmed" maxLength={80} />
                      </label>
                    </>
                  ) : (
                    <p>Dismiss only a check opened in error. Explain why it does not apply to this item.</p>
                  )}
                </>
              )}
              <div className="grid min-w-0 gap-1">
                <label className={field}>
                  {reference[action]}
                  <Input name="proof" required maxLength={180} autoComplete="off" aria-describedby="check-reference-help" />
                </label>
                <p id="check-reference-help" className="text-[13px] text-muted-foreground">
                  Use a short reference the crew can check. Leave out prices, contact details and credentials.
                </p>
              </div>
            </fieldset>
          )}
          {!stale && error && <p role="alert" className="text-destructive">{error}</p>}
          <DialogFooter className="max-sm:[&>button]:min-h-10!">
            <Button type="button" variant="ghost" onClick={close} disabled={pending}>
              {stale ? 'Close and review' : 'Cancel'}
            </Button>
            {!stale && <Button type="submit" disabled={pending}>{pending ? 'Saving…' : title[action]}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

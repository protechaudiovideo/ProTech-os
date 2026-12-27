import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'wouter';
import { Boxes, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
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
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { day, errorText, money, useAct, type Meta, type Order, type Request } from './common';

const path = '/api/purchasing/review';
const dollars = (amount: number | null) => (amount == null ? '' : (amount / 100).toFixed(2));
const cents = (amount: FormDataEntryValue | null) => Math.round(Number(amount) * 100);
const field = 'grid min-w-0 gap-1.5 text-sm';
interface Preview {
  requests: Request[];
  projectId: string | null;
  scope: string | null;
  issues: { requests: string[]; vendors: (string | null)[]; totalCents: number | null }[];
}

function usePreview(requestIds: string[], open: boolean) {
  return useQuery({
    queryKey: [path + '/requests', requestIds],
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => post<Preview>(path + '/requests', { requestIds }),
  });
}

function Issues({ data }: { data: Preview }) {
  return data.issues.map((issue, i) => (
    <div key={i} className="rounded-xl bg-muted px-3 py-2 text-sm">
      <div className="font-medium">
        Related costs · {issue.totalCents === null ? 'Check missing prices' : money(issue.totalCents)}
      </div>
      <p className="text-muted-foreground">
        {issue.requests.length} request{issue.requests.length === 1 ? '' : 's'} ·{' '}
        {issue.vendors.map((v) => v || 'No vendor').join(' + ')}
      </p>
      {(issue.totalCents === null || issue.totalCents > 50000) && <p className="text-warn">Owner review required.</p>}
    </div>
  ));
}

export function CostReview({ request: r }: { request: Request }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const act = useAct();
  const { data, error } = usePreview([r.id], open);
  const quoted = r.source === 'shortage';
  const substitutionLocked = r.purpose === 'substitution' && !data?.scope;
  if (!r.canReviewCosts) return null;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const b = {
      purpose: quoted ? 'standard' : substitutionLocked ? r.purpose : form.get('purpose'),
      issueRef: quoted ? null : String(form.get('issueRef') ?? '').trim() || null,
      ancillaryCents: cents(form.get('tax')),
      ...(!quoted && { unitCostCents: form.get('price') ? cents(form.get('price')) : null }),
    };
    setSaving(true);
    const updated = await act(() => post(path + '/requests/' + r.id, b), 'Expected costs updated');
    setSaving(false);
    if (updated) setOpen(false);
  }
  return (
    <>
      <Button size="sm" variant="outline" aria-label={'Costs for ' + r.itemName} onClick={() => setOpen(true)}>
        Costs
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent viewport="compact">
          <DialogHeader>
            <DialogTitle>Review expected costs</DialogTitle>
            <DialogDescription>
              {r.quantity} × {r.itemName} · {r.vendor || 'Choose a vendor'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="grid min-w-0 gap-4">
            {!quoted && (
              <>
                <label className={field}>
                  Reason
                  <ChoiceField
                    name="purpose"
                    disabled={substitutionLocked}
                    defaultValue={r.purpose === 'standard' ? 'unexpected' : r.purpose}
                  >
                    <option value="unexpected">Unexpected cost</option>
                    <option value="substitution">Proposed substitution</option>
                    <option value="test">Test purchase · use Engineering</option>
                  </ChoiceField>
                  {substitutionLocked && (
                    <span className="text-xs text-muted-foreground">Only the company owner can clear a substitution.</span>
                  )}
                </label>
                <label className={field}>
                  Related issue
                  <Input
                    name="issueRef"
                    minLength={3}
                    maxLength={120}
                    defaultValue={r.issueRef ?? ''}
                    placeholder="Same reference for all related items"
                  />
                  <span className="text-xs text-muted-foreground">
                    Use one reference across vendors. Unassigned job extras count together. The project manager limit is
                    $500 per issue.
                  </span>
                </label>
                <label className={field}>
                  Expected price per unit ($)
                  <Input
                    type="number"
                    inputMode="decimal"
                    name="price"
                    min="0.01"
                    max="1000000"
                    step="0.01"
                    defaultValue={dollars(r.unitCostCents)}
                  />
                </label>
              </>
            )}
            <label className={field}>
              Tax and shipping for this line ($)
              <Input
                type="number"
                inputMode="decimal"
                name="tax"
                min="0"
                max="1000000"
                step="0.01"
                required
                defaultValue={dollars(r.ancillaryCents ?? 0)}
              />
              <span className="text-xs text-muted-foreground">
                Count delivery charges once per order. The card rule uses the whole vendor charge.
              </span>
            </label>
            {error ? (
              <p role="alert">{errorText(error)}</p>
            ) : data && data.issues.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Current amounts before edits</p>
                <Issues data={data} />
              </div>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                Save costs
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function StagingLink({ projectId, itemId }: { projectId: string; itemId?: string }) {
  const { user } = useAuth();
  if (
    !user?.access.inventory ||
    user.access.inventory === 'none' ||
    !user.access.projects ||
    user.access.projects === 'none'
  )
    return null;
  return (
    <Button asChild size="sm" variant="outline">
      <Link href={'/inventory/staging?projectId=' + encodeURIComponent(projectId) + (itemId ? '&itemId=' + encodeURIComponent(itemId) : '')}>
        <Boxes />
        Receiving and staging
      </Link>
    </Button>
  );
}

export function EarlyReview({ requests }: { requests: Request[] }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const act = useAct();
  const [, navigate] = useLocation();
  const requestIds = requests.map((r) => r.id);
  const { data, error, isFetching } = usePreview(requestIds, open);
  const allowed = !!data?.scope && data.requests.every((r) => !!r.unitCostCents && r.vendor && r.purpose !== 'test');
  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data?.projectId || !allowed || isFetching) return;
    const form = new FormData(e.currentTarget);
    const b = {
      projectId: data.projectId,
      requestIds,
      scope: data.scope,
      confirmEarly: form.has('confirmed'),
      evidence: form.get('evidence'),
    };
    setSaving(true);
    const result = (await act(() => post(path + '/early', b), 'Early purchase reviewed')) as
      | { orders: Order[] }
      | undefined;
    setSaving(false);
    if (result) navigate('/purchasing/orders' + (result.orders.length === 1 ? '/' + result.orders[0]!.id : ''));
  }
  return (
    <>
      <Button size="sm" variant="outline" disabled={!requests.length} onClick={() => setOpen(true)}>
        Review early purchase
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent viewport="compact">
          <DialogHeader>
            <DialogTitle>Before the deposit clears</DialogTitle>
            <DialogDescription>
              This owner exception applies only to the selected items. The deposit and work release remain unchanged.
              Other purchase checks still apply.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert">{errorText(error)}</p>
          ) : !data ? (
            <p role="status">Checking the selected items…</p>
          ) : (
            <form key={data.scope} className="grid min-w-0 gap-4 text-sm" onSubmit={confirm}>
              <ul className="divide-y divide-line">
                {data.requests.map((r) => (
                  <li className="py-2 [overflow-wrap:anywhere]" key={r.id}>
                    <div className="font-medium">
                      {r.quantity} × {r.itemName} {r.partNumber}
                    </div>
                    <div className="text-muted-foreground">
                      {r.vendor || 'No vendor'} · {money(r.unitCostCents)} each · {money(r.ancillaryCents)} tax and
                      shipping
                    </div>
                  </li>
                ))}
              </ul>
              <Issues data={data} />
              {!allowed ? (
                <p role="alert">Check prices and vendors. Test purchases require the Engineering approval process.</p>
              ) : (
                <>
                  <label className={field}>
                    Reason and supporting reference
                    <Textarea
                      rows={2}
                      name="evidence"
                      minLength={3}
                      maxLength={500}
                      required
                      placeholder="Keep card details and passwords out."
                    />
                  </label>
                  <label className="flex items-start gap-2">
                    <Checkbox required name="confirmed" className="mt-1" />I authorize these items for this
                    project before the deposit clears.
                  </label>
                </>
              )}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving || isFetching || !allowed}>
                  Authorize and prepare
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface OrderCheck {
  purchaseOwner: Meta['purchaseOwner'];
  holds: string[];
  recheck: boolean;
  earlyApproval: boolean;
  uncertain: boolean;
  orderBy: string | null;
  installDate: string | null;
  returnRisk: boolean;
}
export function useOrderCheck(order?: Order) {
  return useQuery<OrderCheck>({
    queryKey: [path + '/orders/' + order?.id],
    enabled: !!order && ['approved', 'claimed', 'needs_approval'].includes(order.status),
    staleTime: 0,
    gcTime: 0,
  });
}
export function ReviewStatus({ order, check, canEdit }: { order: Order; check: OrderCheck; canEdit: boolean }) {
  const owner = check.purchaseOwner === 'owner';
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const act = useAct();
  const endpoint = path + '/orders/' + order.id;
  const claimed = order.status === 'claimed';
  const { holds, recheck, uncertain, earlyApproval, returnRisk } = check;
  async function absence(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSaving(true);
    const result = await act(
      () =>
        post(endpoint + '/no-purchase', { confirmedNoOrder: form.has('confirmed'), evidence: form.get('evidence') }),
      'No vendor order confirmed',
    );
    setSaving(false);
    if (result) setOpen(false);
  }
  const held = !!(holds.length || uncertain || recheck);
  if (!held && !earlyApproval && !returnRisk && !check.orderBy) return null;
  return (
    <section
      className={'mb-5 space-y-2 rounded-xl px-4 py-3 text-sm ' + (held || returnRisk ? 'bg-warn-soft' : 'bg-card')}
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <ShieldCheck className="size-4 shrink-0" />
        {uncertain ? 'Verify the vendor result' : held ? 'Checkout on hold' : 'Purchase review'}
      </h2>
      {check.orderBy && (
        <p>
          Order by {day(check.orderBy)} · Install {day(check.installDate)}
        </p>
      )}
      {earlyApproval && <p>Owner exception on file for these items only.</p>}
      {returnRisk && <p>Check the return window. It could end before installation.</p>}
      {holds.length > 0 && (
        <ul className="list-disc space-y-1 pl-5">
          {holds.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
      {recheck && !claimed && canEdit && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => act(() => post(endpoint + '/recheck', {}), 'Sent for a fresh approval')}
        >
          Recheck and request approval
        </Button>
      )}
      {uncertain && (
        <>
          <p>
            {owner
              ? 'Do not retry. Check the vendor portal and confirmation. If the order exists, record the original receipt against this order.'
              : 'Do not retry. The company owner must confirm whether the vendor received this order.'}
          </p>
          {owner && (
            <div className="flex flex-wrap gap-2">
              <RecordReceipt order={order} />
              <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
                Confirm no vendor order
              </Button>
            </div>
          )}
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent viewport="compact">
              <DialogHeader>
                <DialogTitle>Release this checkout?</DialogTitle>
                <DialogDescription>
                  Proceed only when the vendor has confirmed no order exists. The next attempt must pass the purchase
                  checks again.
                </DialogDescription>
              </DialogHeader>
              <form className="grid gap-4" onSubmit={absence}>
                <label className={field}>
                  Vendor evidence or reference
                  <Textarea name="evidence" rows={2} required minLength={3} maxLength={500} />
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox className="mt-1" name="confirmed" required />I verified no order was submitted.
                </label>
                <DialogFooter>
                  <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={saving}>
                    Release checkout
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </>
      )}
    </section>
  );
}

function RecordReceipt({ order }: { order: Order }) {
  const act = useAct();
  const qc = useQueryClient();
  const [snapshot, setSnapshot] = useState<Order | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [count, setCount] = useState(0);
  const stale = conflict || (snapshot && (snapshot.id !== order.id || snapshot.updatedAt !== order.updatedAt));

  function start() {
    // Freeze approved references alongside the uncontrolled inputs, even if a refetch reorders the lines.
    setSnapshot(structuredClone(order));
    setCount(order.lines?.length || 1);
    setConflict(false);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!snapshot || stale || saving) return;
    const form = new FormData(e.currentTarget);
    const lines = Array.from({ length: count }, (_, i) => ({
      lineId: snapshot.lines?.[i]?.id,
      name: form.get('name' + i),
      partNumber: form.get('part' + i) || null,
      quantity: Number(form.get('quantity' + i)),
      unitPriceCents: cents(form.get('price' + i)),
    }));
    const receipt = {
      expectedUpdatedAt: snapshot.updatedAt,
      vendorOrderNumber: form.get('number'),
      shipMethod: form.get('method'),
      confirmationText: form.get('confirmation'),
      totalCents: cents(form.get('total')),
      confirmedPurchased: form.has('confirmed'),
      lines,
    };
    setSaving(true);
    const result = await act(
      async () => {
        try {
          return await post(path + '/orders/' + snapshot.id + '/receipt', receipt);
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            setConflict(true);
            await qc.invalidateQueries({ queryKey: ['/api/purchasing/orders/' + snapshot.id] });
          }
          throw err;
        }
      },
      'Existing receipt recorded for review',
    );
    setSaving(false);
    if (result) setSnapshot(null);
  }
  return (
    <>
      <Button size="sm" onClick={start} disabled={saving}>
        Record vendor receipt
      </Button>
      <Dialog open={!!snapshot} onOpenChange={(next) => { if (!next) setSnapshot(null); }}>
        <DialogContent viewport="compact">
          <DialogHeader>
            <DialogTitle>Record an existing purchase</DialogTitle>
            <DialogDescription>
              Copy the {snapshot?.vendor} receipt for local review. Edit the matching line for a substitution.
              Add a new line for each extra item.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="grid gap-3 text-sm">
            <label className={field}>
              Vendor order number
              <Input name="number" minLength={3} maxLength={150} required />
            </label>
            <label className={field}>
              Shipping method
              <Input name="method" minLength={3} maxLength={120} required />
            </label>
            {Array.from({ length: count }, (_, i) => {
              const line = snapshot?.lines?.[i];
              return (
                <fieldset key={line?.id ?? 'extra-' + i} className="grid min-w-0 grid-cols-2 gap-2 rounded-lg border p-3">
                  <legend className="px-1 font-medium">{line ? 'Receipt line' : 'Extra item'} {i + 1}</legend>
                  <label className={field + ' col-span-2'}>
                    Item
                    <Input name={'name' + i} defaultValue={line?.itemName} maxLength={300} required />
                  </label>
                  <label className={field + ' col-span-2'}>
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="shrink-0">Actual model</span>
                      {line && (
                        <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          Approved · {line.partNumber || line.itemName}
                        </span>
                      )}
                    </span>
                    <Input name={'part' + i} defaultValue={line?.partNumber ?? ''} maxLength={180} />
                  </label>
                  <label className={field}>
                    Quantity
                    <Input
                      type="number"
                      min={1}
                      max={10000}
                      name={'quantity' + i}
                      defaultValue={line?.quantity}
                      required
                    />
                  </label>
                  <label className={field}>
                    Unit price ($)
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      max={1000000}
                      name={'price' + i}
                      defaultValue={dollars(line?.unitCostCents ?? null)}
                      required
                    />
                  </label>
                </fieldset>
              );
            })}
            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={count >= 200}
                onClick={() => setCount((n) => n + 1)}
              >
                {count < (snapshot?.lines?.length ?? 0) ? 'Restore line ' + (count + 1) : 'Add line'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={count <= 1}
                onClick={() => setCount((n) => n - 1)}
              >
                Remove last line
              </Button>
            </div>
            <label className={field}>
              Total charged, including tax and shipping ($)
              <Input type="number" name="total" step="0.01" min="0.01" max="1000000" inputMode="decimal" required />
            </label>
            <label className={field}>
              Confirmation or supporting reference
              <Textarea
                name="confirmation"
                rows={2}
                minLength={3}
                maxLength={500}
                placeholder="Omit login and card details."
                required
              />
            </label>
            <label className="flex items-start gap-2">
              <Checkbox className="mt-1" name="confirmed" required />I verified that this order was already
              placed and these are the actual charges.
            </label>
            {stale && <p role="alert">This order changed. Close and reopen the receipt to check the latest lines.</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setSnapshot(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !!stale}>
                Record receipt
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { Cable, FolderOpen, Minus, Plus, Trash2, X } from 'lucide-react';
import { useAppBack } from '@/shell/AppBack';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { calculate, runSchema, type Run } from '@shared/conduit/engine';
import type { ConduitPlan } from '@shared/conduit/plan';
import { cables, conduits } from '@shared/conduit/profiles';
import { CablePicker } from './CablePicker';
import { DevicePicker } from './DevicePicker';
import { FillResult, inches } from './FillResult';
import { MaterialList } from './MaterialList';
import { ProjectPicker, conduitTool } from './ProjectPicker';

function nextName(runs: Run[]) {
  let n = 1;
  while (runs.some(r => r.name === 'Run ' + n)) n++;
  return 'Run ' + n;
}
function blank(runs: Run[] = []): Run {
  return { name: nextName(runs), type: 'emt', size: '1', cables: [], expansion: false, stockFt: 10 };
}
const empty = (r: Run) => !r.cables.length && !r.lengthFt && !r.heightFt;
const describe = (e: unknown) => e instanceof Error ? e.message : 'Unable to load this plan.';
const profiles = new Map(cables.map(c => [c.id, c]));
const reviewStatus = (plan: ConduitPlan) => {
  if (plan.handoffBlockers.length) return 'Review paused. ' + plan.handoffBlockers.join(' ');
  if (plan.wake === 'sent') return 'Review queued. GrokBot notification sent.';
  if (plan.wake) return 'Review queued. Notification unavailable. GrokBot can retrieve the list from Purchasing.';
  return 'Queued for GrokBot review.';
};

export default function ConduitCalculator() {
  const projectId = new URLSearchParams(useSearch()).get('project') || '';
  const [, navigate] = useLocation();
  const back = useAppBack();
  const leaving = useRef(false);
  const [plan, setPlan] = useState<ConduitPlan>();
  const [runs, setRuns] = useState<Run[]>([blank()]);
  const [index, setIndex] = useState(0);
  const [modal, setModal] = useState<'project' | 'device' | 'cable' | 'remove' | 'send' | 'leave' | null>(null);
  const [changing, setChanging] = useState<number>();
  const [loading, setLoading] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [cleared, setCleared] = useState(false);
  const [changed, setChanged] = useState(false);

  function applyPlan(next: ConduitPlan, additions: Run[] = []) {
    const merged = [...next.runs];
    for (const r of additions) {
      merged.push(merged.some(s => s.name === r.name) ? { ...r, name: nextName(merged) } : r);
    }
    setPlan(next);
    setRuns(merged.length ? merged : [blank()]);
    setIndex(additions.length ? next.runs.length : 0);
    setCleared(false);
    setChanged(additions.length > 0);
    setModal(null);
    setError('');
    setMessage('');
  }

  useEffect(() => {
    if (projectId === (plan?.projectId ?? '')) return;
    if (!projectId) {
      setRuns([blank()]); setPlan(undefined); setCleared(false); setIndex(0); setChanged(false); setError(''); setMessage('');
      return;
    }
    let current = true;
    setLoading(projectId);
    conduitTool<ConduitPlan>('get', { projectId }).then(value => {
      if (current) applyPlan(value);
    }).catch(e => { if (current) setError(describe(e)); }).finally(() => { if (current) setLoading(''); });
    return () => { current = false; };
  }, [projectId, plan?.projectId]);

  const run = runs[index];
  const family = conduits.find(c => c.id === run.type);
  const parsing = runSchema.safeParse(run);
  const result = parsing.success && calculate(parsing.data);
  const busy = !!loading || saving;
  const editable = !busy && (!plan || plan.canEdit);
  const draft = runs.length === 1 && empty(run) && !plan?.runs.length && !changed;
  const toSave = cleared ? [] : runs;
  const saveAllowed = toSave.every(r => runSchema.safeParse(r).success && r.cables.length);
  const close = () => setModal(null);
  const dirty = changed && !!plan;

  useEffect(() => {
    if (!dirty) return;
    const confirmLeave = (event: Event) => {
      if (leaving.current) return;
      event.preventDefault();
      if (!busy) setModal('leave');
    };
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', guard);
    window.addEventListener('protech:before-app-back', confirmLeave);
    return () => {
      window.removeEventListener('beforeunload', guard);
      window.removeEventListener('protech:before-app-back', confirmLeave);
    };
  }, [dirty, busy]);

  function replace(next: Run[], selection: number) {
    setRuns(next);
    setIndex(selection);
    setCleared(false);
    setChanged(true);
    setError('');
    setMessage('');
  }
  function edit(patch: Partial<Run>) {
    if (editable) replace(runs.map((r, i) => index === i ? { ...r, ...patch } : r), index);
  }
  function changeType(type: string) {
    const next = conduits.find(c => c.id === type);
    const size = next?.sizes.find(s => s.size === run.size)?.size ?? next?.sizes.find(s => s.size === '1')?.size ?? next?.sizes[0]?.size;
    edit({ type, size: size ?? 'custom', customIdMm: undefined,
      stockFt: !next || next.flexible ? undefined : family && !family.flexible ? run.stockFt : 10 });
  }
  function quantity(line: number, qty: number) {
    edit({ cables: run.cables.map((c, i) => i === line ? { ...c, qty } : c) });
  }
  function pick(i?: number) {
    setChanging(i); setModal('cable');
  }
  function choose(cable: Run['cables'][number]) {
    const lines = [...run.cables];
    const match = changing ?? lines.findIndex(c => !c.deviceId && c.id !== 'custom' && c.id === cable.id && c.qty + cable.qty <= 10000);
    if (match === -1) lines.push(cable);
    else if (changing != null) lines[match] = cable;
    else lines[match] = { ...lines[match], qty: lines[match].qty + cable.qty };
    edit({ cables: lines });
  }
  async function selectProject(id: string) {
    close();
    setLoading(id);
    setError('');
    try {
      const value = await conduitTool<ConduitPlan>('get', { projectId: id });
      const additions = !plan && !draft ? runs : [];
      if (additions.length && (!value.canEdit || value.queued || additions.length + value.runs.length > 50)) {
        setError('This project cannot accept new runs right now. Your quick check is still here.');
        return;
      }
      applyPlan(value, additions);
      navigate('/conduit?project=' + encodeURIComponent(id), { replace: true });
    } catch (e) { setError(describe(e)); } finally { setLoading(''); }
  }
  async function update(action: 'save' | 'queue' | 'cancel') {
    if (!plan || busy) return;
    close(); setSaving(true); setError(''); setMessage('');
    try {
      const next = await conduitTool<ConduitPlan>(action === 'save' ? 'save' : 'handoff', {
        projectId: plan.projectId, version: plan.version, ...(action === 'save' ? { runs: toSave } : { action }),
      });
      applyPlan(next);
      setIndex(Math.min(index, Math.max(0, next.runs.length - 1)));
      if (action !== 'queue') setMessage(action === 'save' ? 'Saved' : 'Review canceled');
    } catch (e) { setError(describe(e)); } finally { setSaving(false); }
  }

  if (projectId && projectId !== plan?.projectId) return <LayoutStack>
    <PageHeader title="Conduit Calculator" />
    {error ? <><p role="alert">{error}</p><LayoutRow><Button variant="outline" onClick={() => navigate('/conduit', { replace: true })}>Quick check</Button></LayoutRow></>
      : <p role="status">Opening project…</p>}
  </LayoutStack>;

  return <LayoutStack space="group" className="mx-auto w-full max-w-5xl" data-testid="conduit-calculator">
    <PageHeader title="Conduit Calculator" />
    <LayoutRow className="justify-between">
      <LayoutStack space="tight" className="flex-1">
        <h2 className="text-heading [overflow-wrap:anywhere]">{plan?.name ?? 'Quick check'}</h2>
        {plan && <p role="status" className="text-small text-ink-muted">
          {dirty ? plan.queued ? 'Saving will withdraw the current review.' : 'Unsaved changes'
            : !plan.canEdit ? 'View only' : message || (plan.runs.length ? 'Saved' : 'No saved runs')}
        </p>}
      </LayoutStack>
      {!plan && <Button variant="outline" disabled={busy} onClick={() => setModal('project')} data-testid="conduit-project"><FolderOpen />Open project</Button>}
      {plan?.canEdit && <Button variant="secondary" data-testid="conduit-save" disabled={busy || (!dirty && !plan.needsReview) || !saveAllowed}
        onClick={() => void update('save')}>{saving ? 'Saving…' : !toSave.length ? 'Save removal' : 'Save runs'}</Button>}
    </LayoutRow>
    {error && <p className="text-danger text-body" role="alert">{error}</p>}
    {plan?.needsReview && !plan.queued && <p className="text-small text-warn">The linked project or dimensions changed. Check your runs and save again.</p>}
    {plan?.queued && <p data-testid="conduit-queued" className="text-body text-brand-ink" role="status">{reviewStatus(plan)}</p>}
    <LayoutRow wrap={false}>
      {runs.length > 1 && <ChoiceField className="flex-1" aria-label="Current run" value={index} onChange={e => setIndex(Number(e.target.value))}>
        {runs.map((r, i) => <option key={i} value={i}>{i + 1} · {r.name || 'Unnamed'}</option>)}
      </ChoiceField>}
      {runs.length === 1 && <Input aria-label="Run name" className="flex-1" maxLength={100} value={run.name} disabled={!editable}
        onChange={e => edit({ name: e.target.value })} onFocus={e => e.target.select()} />}
      {(!plan || plan.canEdit) && <>
        <Button variant="outline" data-testid="conduit-add-run" disabled={!editable || !run.cables.length || !result || runs.length >= 50}
          onClick={() => replace([...runs, blank(runs)], runs.length)}><Plus />Run</Button>
        {!draft && <Button iconOnly="always" variant="ghost" tone="quiet-delete" disabled={!editable} aria-label="Remove run" onClick={() => setModal('remove')}><Trash2 /></Button>}
      </>}
    </LayoutRow>
    {runs.length > 1 && <Input aria-label="Run name" maxLength={100} value={run.name} disabled={!editable}
      onFocus={e => e.target.select()} onChange={e => edit({ name: e.target.value })} />}
    {dirty && !saveAllowed && <p className="text-small text-warn">Each run needs a name, valid dimensions and at least one cable to save.</p>}
    <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
      <Card density="compact">
        <CardHeader>
        <LayoutStack>
          <LayoutRow wrap={false} className="items-end">
            <FieldStack className="flex-1">
              <Label htmlFor="conduit-type">Conduit</Label>
              <ChoiceField id="conduit-type" disabled={!editable} value={run.type} onChange={e => changeType(e.target.value)}>
                {conduits.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                <option value="custom">Custom bore</option>
              </ChoiceField>
            </FieldStack>
            <FieldStack className="w-28">
              {family ? <>
                <Label htmlFor="conduit-size">Trade size</Label>
                <ChoiceField id="conduit-size" disabled={!editable} value={run.size} onChange={e => edit({ size: e.target.value })}>
                  {family.sizes.map(s => <option key={s.size} value={s.size}>{inches(s.size)}</option>)}
                </ChoiceField>
              </> : <>
                <Label htmlFor="conduit-bore">Inside (mm)</Label>
                <Input id="conduit-bore" type="number" inputMode="decimal" disabled={!editable} min="0.01" max="1000" step="any"
                  value={run.customIdMm ?? ''} onChange={e => edit({ customIdMm: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
              </>}
            </FieldStack>
          </LayoutRow>
          {result ? <FillResult run={run} result={result} edit={editable ? edit : undefined} />
            : <p role="alert" className="text-small text-danger">{!run.name.trim() ? 'Name this run.' : !family && !run.customIdMm
              ? 'Enter the measured inside diameter.' : 'Check quantities and dimensions. Use whole cable counts and positive stock lengths.'}</p>}
        </LayoutStack>
        </CardHeader>
      </Card>
      <Card density="compact">
        <CardHeader>
        <LayoutStack space="related">
          <LayoutRow className="justify-between">
            <h2 className="text-heading">Cables</h2>
            {(!plan || plan.canEdit) && <Button data-testid="conduit-add" disabled={!editable || run.cables.length >= 200} onClick={() => pick()}><Plus />Add cable</Button>}
          </LayoutRow>
          {plan?.canEdit && <Button variant="secondary" disabled={!editable || run.cables.length >= 200} data-testid="conduit-add-devices" onClick={() => setModal('device')}>
            <Cable />Add project devices
          </Button>}
          {!run.cables.length && <p className="text-small text-ink-muted">Choose cable types and quantities for this path.</p>}
          {!run.cables.length && editable && <LayoutRow>
            {cables.slice(0, 5).map(c => <Button key={c.id} variant="outline" size="sm" onClick={() => choose({ id: c.id, qty: 1 })}>{c.name}</Button>)}
          </LayoutRow>}
          {!!run.cables.length && <div className="divide-y divide-line">
            {run.cables.map((c, i) => {
              const profile = profiles.get(c.id);
              const label = profile?.name ?? c.label ?? 'Custom cable';
              return <LayoutRow key={i} className="justify-between py-2" data-testid="conduit-cable-row">
                <div className="min-w-0 flex-1 basis-24 text-small text-ink-muted [overflow-wrap:anywhere]">
                  {editable ? <Button variant="link" size="inline" className="text-left" onClick={() => pick(i)}>{label}</Button> : <strong>{label}</strong>}
                  <p>{profile?.odMm ?? c.customOdMm} mm{profile?.estimated && ' · Est.'}{c.deviceName && ' · ' + c.deviceName}</p>
                </div>
                <LayoutRow wrap={false} space="tight">
                  {(!plan || plan.canEdit) && <Button variant="outline" size="sm" iconOnly="always" disabled={!editable || c.qty <= 1}
                    aria-label={'Decrease ' + label} onClick={() => quantity(i, c.qty - 1)}><Minus /></Button>}
                  <Input className={`text-center tabular-nums ${c.qty >= 1000 ? 'w-24' : c.qty >= 100 ? 'w-20' : 'w-16'}`}
                    density="compact" type="number" inputMode="numeric" min={1} max={10000}
                    aria-label={label + ' quantity'} disabled={!editable} onFocus={e => e.target.select()} value={c.qty || ''}
                    onChange={e => quantity(i, Number(e.target.value))} />
                  {(!plan || plan.canEdit) && <>
                    <Button variant="outline" size="sm" iconOnly="always" disabled={!editable || c.qty >= 10000} aria-label={'Increase ' + label}
                      onClick={() => quantity(i, c.qty + 1)}><Plus /></Button>
                    <Button variant="ghost" size="sm" tone="quiet-delete" iconOnly="always" disabled={!editable} aria-label={'Remove ' + label}
                      onClick={() => edit({ cables: run.cables.filter((_, j) => i !== j) })}><X /></Button>
                  </>}
                </LayoutRow>
              </LayoutRow>;
            })}
          </div>}
        </LayoutStack>
        </CardHeader>
      </Card>
    </div>
    <Card density="compact">
      <CardHeader>
      <MaterialList run={run} runs={runs} plan={plan} edit={editable ? edit : undefined} busy={busy} dirty={dirty}
        handoff={action => action === 'queue' ? setModal('send') : void update('cancel')} />
      </CardHeader>
    </Card>
    {modal === 'project' && <ProjectPicker attach={!draft} onClose={close} onSelect={id => void selectProject(id)} />}
    {modal === 'cable' && <CablePicker onClose={close} onPick={choose} current={changing === undefined ? undefined : run.cables[changing]} />}
    {modal === 'device' && plan && <DevicePicker devices={plan.devices} lines={run.cables}
      onAdd={lines => edit({ cables: [...run.cables, ...lines] })} onClose={close} />}
    {modal === 'leave' && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent inset="compact">
        <DialogHeader>
          <DialogTitle>Discard unsaved changes?</DialogTitle>
          <DialogDescription>Leaving now keeps the last saved version.</DialogDescription>
        </DialogHeader>
        <DialogFooter layout="compact">
          <Button variant="outline" onClick={close}>Keep editing</Button>
          <Button variant="destructive" onClick={() => { leaving.current = true; close(); back?.(); }}>Discard</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {(modal === 'remove' || modal === 'send') && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent inset="compact">
        <DialogHeader>
          <DialogTitle>{modal === 'remove' ? 'Remove this run?' : 'Send for purchasing review?'}</DialogTitle>
          <DialogDescription>{modal === 'remove' ? 'Remove ' + (run.name || 'this run') + ' and its cables from this list.'
            : 'Share the saved conduit list for ' + plan?.name + ' with GrokBot. This requests a stock and purchasing review only. No order will be placed.'}</DialogDescription>
        </DialogHeader>
        <DialogFooter layout="compact">
          <Button variant="outline" onClick={close}>Cancel</Button>
          {modal === 'send' ? <Button onClick={() => void update('queue')}>Send for review</Button>
            : <Button variant="destructive" onClick={() => {
              const next = runs.filter((_, i) => i !== index);
              replace(next.length ? next : [blank()], Math.max(0, index - 1));
              setCleared(!next.length && !!plan?.runs.length);
              close();
            }}>Remove</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </LayoutStack>;
}

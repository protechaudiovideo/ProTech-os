import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldStack } from '@/components/ui/field-stack';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/components/page-chrome';
// Intake module, staff side: every intake is on the server (D-04), shared by the team.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { IntakeSite } from '@shared/intake/site';
import { IntakeSitePanel } from './IntakeSitePanel';
import { LoadError } from '@/components/load-error';
import { useAuth } from '@/hooks/use-auth';
import { del, get, patch, post } from '@/lib/api';
import { intakeAsText } from '@shared/intake/logic';
import { atLeast, type AccessLevel } from '@shared/modules';
import { SECTIONS, SectionsView, Sidebar, StatusTags, sendJson, useAutosave, useSection, type Answer, type Answers } from './Questionnaire';

interface ListEntry { id: string; name: string; customerId: string | null; customerName: string | null; pct: number }
interface Intake { site?: IntakeSite; id: string; name: string; customerId: string | null; customerName: string | null; version: number; answers: Answers; secretsHidden: boolean; secretsEnabled: boolean; clientUpdatedAt: string | null }
type ModalState = { kind: 'new' } | { kind: 'rename' } | { kind: 'delete' } | { kind: 'customer' } | { kind: 'link' } | null;

const CURRENT_KEY = 'intake:current';
const remembered = () => { try { return localStorage.getItem(CURRENT_KEY); } catch { return null; } };
const remember = (id: string | null) => { try { if (id) localStorage.setItem(CURRENT_KEY, id); else localStorage.removeItem(CURRENT_KEY); } catch { /* per-device convenience only */ } };

export function IntakePage() {
  const { user } = useAuth();
  const level = (user?.access.intake ?? 'none') as AccessLevel;
  const canEdit = atLeast(level, 'edit');
  const qc = useQueryClient();
  const { data: list, error, refetch, isFetching } = useQuery<ListEntry[]>({ queryKey: ['/api/intake/intakes'], refetchOnMount: 'always' });
  const linkedId = new URLSearchParams(window.location.search).get('id');
  const [selected, setCurrentId] = useState<string | null>(() => linkedId ?? remembered());
  const section = useSection();
  // Pin the fallback selection too. A background refresh can reorder the list.
  const found = list?.find(row => row.id === selected);
  // A just-created job intake can be missing from the cached list. A deep link
  // must never open an unrelated person's first form during that refresh.
  const missingLink = !!linkedId && linkedId === selected && !found;
  const currentId = found?.id ?? list?.[0]?.id ?? null;
  useEffect(() => {
    if (list && !missingLink && currentId !== selected) setCurrentId(currentId);
  }, [list, currentId, selected, missingLink]);
  if (list && missingLink && !isFetching) return <LoadError label="the linked intake" error={error} retry={() => void refetch()} />;
  if (!list || missingLink) return error
    ? <LoadError label="intakes" error={error} retry={() => void refetch()} />
    : <p role="status">Loading intakes…</p>;

  return (
    <>
      {error && <LoadError label="the intake list" error={error} retry={() => void refetch()} />}
      <IntakeForm key={currentId} currentId={currentId} list={list} setCurrentId={setCurrentId}
        canEdit={canEdit} section={section} refreshList={() => qc.invalidateQueries({ queryKey: ['/api/intake/intakes'] })} />
    </>
  );
}

// Keep answers, dialogs, autosave queues and retries scoped to exactly one intake.
function IntakeForm({ currentId, list, setCurrentId, canEdit, section, refreshList }: {
  currentId: string | null; list: ListEntry[]; setCurrentId: (id: string | null) => void;
  canEdit: boolean; section: ReturnType<typeof useSection>; refreshList: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [intake, setIntake] = useState<Intake | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const { sectionIndex, setSectionIndex, sidebarOpen, setSidebarOpen, goto, sectionsButton, compact, closeSections } = section;
  const [modal, setModal] = useState<ModalState>(null);
  const modalTrigger = useRef<HTMLElement | null>(null);
  const [modalInput, setModalInput] = useState('');
  const [copyMsg, setCopyMsg] = useState<string | undefined>();

  const save = useCallback(async (p: Record<string, Answer | null>, opts?: { keepalive?: boolean }) => {
    if (!currentId) throw new Error('No intake selected');
    const saved = await sendJson('PATCH', `/api/intake/intakes/${currentId}`, { answers: p }, opts?.keepalive);
    if (saved?.version) setIntake(prev => prev && prev.id === currentId ? { ...prev, site: saved.site, version: saved.version } : prev);
  }, [currentId]);
  const autosave = useAutosave(save);

  useEffect(() => {
    remember(currentId);
    const url = new URL(window.location.href);
    if (currentId && url.searchParams.has('id') && url.searchParams.get('id') !== currentId) {
      url.searchParams.set('id', currentId);
      window.history.replaceState(window.history.state, '', url);
    }
    setSectionIndex(0);
    if (!currentId) return;
    let live = true;
    get<Intake>(`/api/intake/intakes/${currentId}`).then((i) => {
      if (!live) return;
      if (i.id !== currentId) {
        setLoadError(new Error('The requested intake did not match.'));
        return;
      }
      setIntake(i);
      setAnswers(i.answers);
    }, (error) => { if (live) setLoadError(error); });
    return () => { live = false; };
  }, [currentId, setSectionIndex, attempt]);

  const switchTo = async (id: string | null) => {
    if (busy || currentId === id) return;
    setBusy(true);
    if (await autosave.flush()) setCurrentId(id);
    setBusy(false);
  };
  const onAnswer = (qid: string, a: Answer) => {
    setAnswers((prev) => ({ ...prev, [qid]: a }));
    // The client's own note is theirs to change; staff saves leave it alone.
    const { clientNotes: _client, ...staff } = a;
    autosave.queue(qid, staff);
  };

  function open(kind: NonNullable<ModalState>['kind'], trigger: HTMLElement) {
    modalTrigger.current = trigger;
    setModal({ kind } as ModalState);
    setModalInput(kind === 'rename' ? intake?.name ?? '' : '');
  }
  async function confirm() {
    if (!modal || busy) return;
    setBusy(true);
    try {
      if (!(await autosave.flush())) return;
      await applyModal(modal);
      setModal(null);
    } finally {
      setBusy(false);
    }
  }
  async function applyModal(modal: NonNullable<ModalState>) {
    if (modal.kind === 'new') {
      const row = await post<{ id: string }>('/api/intake/intakes', { name: modalInput.trim() });
      await refreshList();
      setCurrentId(row.id);
    } else if (modal.kind === 'rename' && intake && modalInput.trim()) {
      const saved = await patch<Pick<Intake, 'name' | 'site' | 'version'>>(`/api/intake/intakes/${intake.id}`, { name: modalInput.trim() });
      setIntake({ ...intake, ...saved });
      await refreshList();
    } else if (modal.kind === 'delete' && intake) {
      await del(`/api/intake/intakes/${intake.id}`);
      const next = list.filter((i) => i.id !== intake.id);
      await refreshList();
      setCurrentId(next[0]?.id ?? null);
    }
  }

  async function reviewSite(action: 'confirm' | 'start' | 'refresh', propertyId?: string) {
    if (!intake?.site || busy) return;
    setBusy(true);
    try {
      if (!(await autosave.flush())) throw new Error('Save the latest changes first.');
      const jobId = intake.site.jobId;
      if (action === 'confirm') {
        await post(`/api/intake/intakes/${intake.id}/site`, {
          confirmed: true, propertyId, expectedVersion: intake.version, expectedSiteVersion: intake.site.version,
        });
      }
      if (action === 'start') {
        const created = await post<{ id: string }>(`/api/lifecycle/jobs/${jobId}/intake`);
        await refreshList();
        setCurrentId(created.id);
      } else {
        const updated = await get<Intake>(`/api/intake/intakes/${intake.id}`);
        setIntake(updated);
        setAnswers(updated.answers);
      }
      for (const path of ['/api/today', `/api/lifecycle/jobs/${jobId}`, `/api/jobs/${jobId}/summary`, `/api/jobs/${jobId}/documents`]) {
        void qc.invalidateQueries({ queryKey: [path] });
      }
    } finally {
      setBusy(false);
    }
  }

  /** INT-022, with "copied" / failure shown (audit A-INT-08). */
  function copyAsText() {
    if (!intake) return;
    navigator.clipboard.writeText(intakeAsText(intake.name, answers)).then(
      () => { setCopyMsg('Copied'); autosave.flash('saved'); window.setTimeout(() => setCopyMsg(undefined), 1300); },
      () => { setCopyMsg('Copy failed: your browser blocked the clipboard'); autosave.flash('saved'); window.setTimeout(() => setCopyMsg(undefined), 3000); },
    );
  }

  return (
    <div className="intake intake-staff" data-testid="page-intake">
      <div className="app" inert={busy}>
        <Sidebar
          open={sidebarOpen} sections={SECTIONS} answers={answers} sectionIndex={sectionIndex}
          onClose={compact ? closeSections : undefined}
          onSection={(i) => { goto(i); if (sidebarOpen) closeSections(); }}
          footer={
            <>
              <Button variant="outline" size="sm" disabled={!intake} onClick={() => window.print()} data-testid="button-intake-print">Print or save as PDF</Button>
              <Button size="sm" variant="outline" onClick={copyAsText} disabled={!intake} data-testid="button-intake-copy">Copy as text</Button>
              {canEdit && (!intake?.site || intake.site.state === 'current') && <Button size="sm" variant="outline" onClick={(e) => open('link', e.currentTarget)} disabled={!intake} data-testid="button-intake-client-link">Client link</Button>}
            </>
          }
        >
          <div className="project-switcher">
            <label htmlFor="intake-picker">Intake</label>
            <div className="project-row">
              <select id="intake-picker" className={cn(nativeSelectClass, 'h-8 flex-1')} disabled={busy} value={currentId ?? ''} onChange={(e) => void switchTo(e.target.value || null)} data-testid="select-intake">
                {list.length === 0 ? <option value="">No intakes yet</option> : list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            {canEdit && (
              <div className="project-row">
                <Button variant="outline" size="sm" onClick={(e) => open('new', e.currentTarget)} data-testid="button-intake-new">New</Button>
                <Button variant="outline" size="sm" disabled={!intake || intake.site?.readOnly} onClick={(e) => open('rename', e.currentTarget)} data-testid="button-intake-rename">Rename</Button>
                <Button variant="outline" size="sm" disabled={!intake || (!!intake.site && intake.site.state !== 'current')} onClick={(e) => open('delete', e.currentTarget)} data-testid="button-intake-delete">Delete</Button>
              </div>
            )}
            {intake && (
              <div className="customer-link" data-testid="text-intake-customer">
                {intake.customerId ? <>Customer: <Link href={`/customers/${intake.customerId}`}>{intake.customerName}</Link></> : 'No customer linked'}
                {canEdit && !intake.site && <> · <a href="#" className="touch:inline-flex touch:items-center" onClick={(e) => { e.preventDefault(); open('customer', e.currentTarget); }} data-testid="link-intake-customer">{intake.customerId ? 'Change' : 'Link one'}</a></>}
              </div>
            )}
          </div>
        </Sidebar>

        <main className="main" inert={sidebarOpen}>
          <PageHeader title={intake?.name ?? 'Intake'} testId="text-intake-name"
            actions={compact && (
              <Button type="button" variant="secondary" size="sm" ref={sectionsButton}
                disabled={busy} className={sidebarOpen ? 'invisible' : undefined}
                aria-controls="intake-sections" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(true)}>
                Sections
              </Button>
            )}
          />
          <div className="header hidden print:block"><h1>{intake?.name ?? 'Intake'}</h1></div>
          {intake?.site && <IntakeSitePanel key={intake.version} site={intake.site} customerId={intake.customerId} canEdit={canEdit}
            formAddress={answers.site_address?.value} confirm={id => reviewSite('confirm', id)}
            start={() => reviewSite('start')} refresh={() => reviewSite('refresh')} />}
          {!currentId ? (
            <div className="empty-state">
              <h2>Start an intake</h2>
              <p>Create your first intake. Name it after the client or the address.</p>
              {canEdit && compact && <Button size="sm" onClick={(e) => open('new', e.currentTarget)} data-testid="button-intake-first">New intake</Button>}
            </div>
          ) : intake ? (
            <SectionsView
              sections={SECTIONS} sectionIndex={sectionIndex} answers={answers} onAnswer={onAnswer} onSection={goto}
              readOnly={!canEdit || intake.site?.readOnly} secretsHidden={intake.secretsHidden} secretsDisabled={!intake.secretsEnabled} notesField="notes" showClientNotes
            />
          ) : loadError ? (
            <LoadError label="this intake" error={loadError} retry={() => { setLoadError(null); setAttempt((n) => n + 1); }} />
          ) : <p role="status">Loading intake…</p>}
        </main>
      </div>

      <StatusTags status={autosave.status} message={copyMsg} />

      {modal && (
        <Dialog open onOpenChange={next => { if (!next && !busy) setModal(null); }}>
          <DialogContent overlayClassName="modal-backdrop" className="max-w-[460px]"
            onCloseAutoFocus={e => {
              if (modalTrigger.current?.isConnected) {
                e.preventDefault();
                modalTrigger.current.focus({ preventScroll: true });
              }
            }}>
            {(modal.kind === 'new' || modal.kind === 'rename' || modal.kind === 'delete') && (
              <>
                <DialogHeader>
                  <DialogTitle>{modal.kind === 'delete' ? 'Delete intake' : modal.kind === 'new' ? 'New intake' : 'Rename intake'}</DialogTitle>
                  <DialogDescription>
                    {modal.kind === 'new' ? "Give this site a name you'll recognize later, usually the client's last name or the property address."
                      : modal.kind === 'rename' ? 'Update the name for this site.'
                      : `Permanently remove "${intake?.name}"? This cannot be undone.`}
                  </DialogDescription>
                </DialogHeader>
                {modal.kind !== 'delete' && (
                  <FieldStack>
                    <Label htmlFor="intake-site-name">Site name</Label>
                    <Input id="intake-site-name" autoFocus type="text" placeholder={modal.kind === 'new' ? 'e.g. Dhruv residence, Wynnewood' : undefined}
                      value={modalInput} onChange={(e) => setModalInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void confirm()} data-testid="input-intake-name" />
                  </FieldStack>
                )}
                <DialogFooter>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setModal(null)}>Cancel</Button>
                  <Button size="sm" variant={modal.kind === 'delete' ? 'destructive' : 'default'} disabled={busy} onClick={() => void confirm()} data-testid="button-intake-confirm">
                    {modal.kind === 'delete' ? 'Delete' : modal.kind === 'new' ? 'Create' : 'Save'}
                  </Button>
                </DialogFooter>
              </>
            )}
            {modal.kind === 'customer' && intake && (
              <CustomerPicker
                linked={!!intake.customerId}
                onPick={async (c) => {
                  await patch(`/api/intake/intakes/${intake.id}`, { customerId: c?.id ?? null });
                  setIntake({ ...intake, customerId: c?.id ?? null, customerName: c?.name ?? null });
                  await refreshList();
                  setModal(null);
                }}
                onCancel={() => setModal(null)}
              />
            )}
            {modal.kind === 'link' && intake && <ClientLink intakeId={intake.id} clientUpdatedAt={intake.clientUpdatedAt} />}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function CustomerPicker({ linked, onPick, onCancel }: { linked: boolean; onPick: (c: { id: string; name: string } | null) => void; onCancel: () => void }) {
  const [q, setQ] = useState('');
  const { data } = useQuery<{ items: Array<{ id: string; displayName: string; city: string | null }> }>({ queryKey: [`/api/crm/customers?active=all&q=${encodeURIComponent(q.trim())}`], enabled: q.trim().length >= 2 });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Link a customer</DialogTitle>
        <DialogDescription>The intake shows on that customer's timeline.</DialogDescription>
      </DialogHeader>
      <Input autoFocus type="text" aria-label="Search customers" placeholder="Search customers" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-intake-customer-search" />
      <div className="max-h-56 overflow-y-auto empty:hidden">
        {(data?.items ?? []).map((c) => (
          <button key={c.id} className="flex w-full items-center justify-between gap-2 border-b border-line p-2 text-left text-sm hover:bg-muted" onClick={() => onPick({ id: c.id, name: c.displayName })}>
            <span>{c.displayName}</span>
            <span className="text-xs text-muted-foreground">{c.city ?? ''}</span>
          </button>
        ))}
      </div>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onCancel}>Cancel</Button>
        {linked && <Button variant="destructive" size="sm" onClick={() => onPick(null)}>Unlink</Button>}
      </DialogFooter>
    </>
  );
}

/** D-15: a private link the client fills in. Shown once; nothing is sent to the client automatically. */
function ClientLink({ intakeId, clientUpdatedAt }: { intakeId: string; clientUpdatedAt: string | null }) {
  const key = `/api/intake/intakes/${intakeId}/link`;
  const { data, refetch } = useQuery<{ active: boolean; createdAt: string | null; lastUsedAt: string | null }>({ queryKey: [key] });
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const make = () => post<{ url: string }>(key).then((r) => { setUrl(r.url); void refetch(); }, (e: Error) => setError(e.message));
  const off = () => del(key).then(() => { setUrl(null); void refetch(); }, (e: Error) => setError(e.message));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Client link</DialogTitle>
        <DialogDescription>A private link where the client fills in this intake themselves. They see every section except PM recon, and never see your notes. Nothing is sent to them: copy the link and send it yourself.</DialogDescription>
      </DialogHeader>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <p className="text-sm text-muted-foreground" data-testid="text-intake-link-status">
        {data?.active ? `Active since ${new Date(data.createdAt!).toLocaleDateString()}${data.lastUsedAt ? ` · client last saved ${new Date(data.lastUsedAt).toLocaleString()}` : ''}` : 'No active link.'}
        {!data?.active && clientUpdatedAt ? ` Client last saved ${new Date(clientUpdatedAt).toLocaleString()}.` : ''}
      </p>
      {url && <Input readOnly aria-label="Client link" value={url} onFocus={(e) => e.target.select()} data-testid="input-intake-link" />}
      <DialogFooter>
        {data?.active && <Button size="sm" variant="outline" onClick={() => void off()} data-testid="button-intake-link-off">Turn off</Button>}
        {url && <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(url)}>Copy</Button>}
        <Button size="sm" onClick={() => void make()} data-testid="button-intake-link-create">{data?.active ? 'Replace link' : 'Create link'}</Button>
      </DialogFooter>
    </>
  );
}

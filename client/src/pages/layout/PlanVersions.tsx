import { useId, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderInput, LockKeyhole, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutStack } from '@/components/ui/layout-stack';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get, post } from '@/lib/api';
import { API, plural, shortDate, type PlanSummary, type PlanView } from './api';
import { ed, getState, useEditor } from './editor/store';
import type { useAutosave } from './editor/autosave';

export const planStatus = { current: 'Current', draft: 'Draft', previous: 'Previous' };
export const planFolders = (plans: PlanSummary[]) => [...new Set(plans.map(p => p.folder || '').filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

type Command = 'copy' | 'folder' | 'issue';
type Plan = PlanSummary | PlanView;
type Preview = { current: PlanSummary | null; target: PlanSummary; token: string };
type Recovery = { items: Pick<PlanSummary, 'updatedAt' | 'updatedByName' | 'version'>[] };
type EditorActions = ReturnType<typeof useAutosave> & { moved: (folder: string) => void; issued: (target: PlanSummary) => void };
export type EditorRevision = { plan: PlanView; autosave: EditorActions };

function FolderField({ folders, value, change }: { folders: string[]; value: string; change: (value: string) => void }) {
  const id = useId();
  const [newFolder, setNewFolder] = useState(false);
  return (
    <FieldStack>
      <Label htmlFor={id}>Project folder</Label>
      <ChoiceField id={id} data-testid="version-folder" value={newFolder ? 'new' : value ? 'folder-' + value : ''}
        onChange={e => {
          setNewFolder(e.target.value === 'new');
          change(e.target.value.slice('folder-'.length));
        }}>
        <option value="">No folder</option>
        {folders.map(name => <option key={name} value={'folder-' + name}>{name}</option>)}
        <option value="new">New folder…</option>
      </ChoiceField>
      {newFolder && (
        <FieldStack>
          <Label htmlFor={id + '-new'}>Folder name</Label>
          <Input id={id + '-new'} value={value} maxLength={80} required pattern=".*\S.*"
            onChange={e => change(e.target.value)} data-testid="version-folder-new" />
        </FieldStack>
      )}
    </FieldStack>
  );
}

function IssuePreview({ preview }: { preview: Preview }) {
  const { target, current } = preview;
  return (
    <LayoutStack className="text-control wrap-anywhere" space="related">
      <div>
        <p className="font-semibold">{target.name}</p>
        <p className="text-small text-ink-muted">{plural(target.floors, 'floor')} · {plural(target.devices, 'device')}</p>
      </div>
      {current && current.id !== target.id && (
        <p>“{current.name}” will move to Previous. The crew can still open it.</p>
      )}
      <p>Project counts and wiring will use this plan. Check equipment assignments and wire labels before continuing.</p>
      <p>The issued plan and its photo markup will be locked. Make further changes in a draft.</p>
    </LayoutStack>
  );
}

/** Shared with the project list. Only the editor can carry local edits into a copy. */
export function usePlanVersions(plan: Plan, editor?: EditorRevision['autosave']) {
  const [command, setCommand] = useState<Command | null>(null);
  const saveState = useEditor(s => editor ? s.saveState : 'saved');
  const opening = useRef(false);
  const start = (action: Command) => {
    opening.current = true;
    if (action === 'copy') editor?.pause();
    else editor?.resume();
    setCommand(action);
  };
  const close = () => {
    opening.current = false;
    editor?.resume();
    setCommand(null);
  };
  const onMenuChange = (open: boolean) => {
    if (!editor) return;
    if (open) editor.pause();
    else if (!opening.current) editor.resume();
  };
  const items = (
    <>
      <DropdownMenuItem onSelect={() => start('copy')} data-testid="button-plan-save-as">
        <Save /> {plan.issued ? 'Edit a copy' : 'Save as…'}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => start('folder')} data-testid="button-plan-move-folder"><FolderInput /> Move to folder</DropdownMenuItem>
      {(!plan.issued || plan.status === 'previous') && (
        <DropdownMenuItem disabled={saveState !== 'saved'} onSelect={() => start('issue')} data-testid="button-plan-issue">
          <LockKeyhole /> {plan.status === 'current' ? 'Issue plan' : 'Make current'}
        </DropdownMenuItem>
      )}
    </>
  );
  return { items, onMenuChange, copy: () => start('copy'), dialog: command && (
    <RevisionDialog command={command} plan={plan} editor={editor} close={close} />
  ) };
}

function RevisionDialog({ command, plan, editor, close }: {
  command: Command; plan: Plan; editor?: EditorRevision['autosave']; close: () => void;
}) {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const expectedVersion = useEditor(s => editor ? s.baseVersion : plan.version);
  const state = useEditor(s => editor ? s.saveState : 'saved');
  const planName = useEditor(s => editor ? s.planName : plan.name);
  const [name, setName] = useState(() => planName.slice(0, 112).trimEnd() + ' (Copy)');
  const [folder, setFolder] = useState(plan.folder || '');
  const [recover, setRecover] = useState('');
  const [retryVersion, setRetryVersion] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const url = API + '/plans/' + plan.id;
  const jobId = 'job' in plan ? plan.job?.id : plan.coreProjectId;
  const copy = command === 'copy';
  const moving = command === 'folder';
  const issue = command === 'issue';
  const folders = useQuery<{ plans: PlanSummary[] }>({
    queryKey: ['layout-job', jobId], queryFn: () => get(API + '/jobs/' + jobId), enabled: !!jobId && !issue,
  });
  const history = useQuery<Recovery>({
    queryKey: ['layout-recovery', plan.id, expectedVersion], queryFn: () => get(url + '/revisions'), enabled: copy && state === 'saved',
  });
  const preview = useQuery<Preview>({
    queryKey: ['layout-preview', plan.id, expectedVersion],
    queryFn: () => post(url + '/make-current', { expectedVersion, preview: true }),
    enabled: issue, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const choices = planFolders(folders.data?.plans ?? []);
  if (plan.folder && !choices.includes(plan.folder)) choices.push(plan.folder);
  const nameTaken = copy && folders.data?.plans?.some(other =>
    other.name.toLowerCase() === name.trim().toLowerCase() && (other.folder || '') === folder.trim());
  const title = copy ? plan.issued ? 'Edit a copy' : 'Save as' : moving ? 'Move to folder' : plan.status === 'current' ? 'Issue plan' : 'Make current';
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['layout-home'] });
    void qc.invalidateQueries({ queryKey: ['layout-job'] });
  };
  const disabled = busy || (copy && (!name.trim() || state === 'saving' || (!!recover && state !== 'saved')))
    || (issue && (!preview.data || preview.isFetching || preview.isError || state !== 'saved'));
  async function submit() {
    if (disabled) return;
    setBusy(true);
    setError('');
    try {
      if (copy) {
        if (editor) await editor.waitForSave();
        const s = getState();
        if (editor && (s.planId !== plan.id || !s.doc)) return;
        const source = editor ? retryVersion ?? s.conflict?.version ?? s.baseVersion : plan.version;
        const key = JSON.stringify([name.trim(), folder.trim(), recover, source, editor && s.rev]);
        if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
        const draft = await post<PlanView>(url + '/save-as', {
          expectedVersion: source, name: name.trim(), folder: folder.trim(), requestId: attempt.current.id,
          ...(recover ? { recoverVersion: Number(recover) } : editor && (!s.readOnly || s.conflict) ? { doc: s.doc } : {}),
        });
        invalidate();
        const check = await get<PlanView>(API + '/plans/' + draft.id);
        if (draft.id === plan.id || check.id !== draft.id || check.version !== draft.version || check.status !== 'draft'
          || check.name !== name.trim() || (check.folder || '') !== folder.trim() || (jobId && check.job?.id !== jobId))
          throw new Error('The saved copy changed. Check the job’s plans before editing.');
        if (editor && s.session !== getState().session) return;
        if (editor && s.rev !== getState().rev) throw new Error('The plan changed while saving the draft. The copy is in the project. Review the latest changes before leaving.');
        toast({ title: 'Draft saved', description: check.name });
        // Do not resume autosave on the source when leaving with a verified copy.
        editor?.copied();
        navigate('/plans/' + check.id);
        return;
      }
      if (moving) {
        const updated = await post<PlanSummary>(url + '/folder', { expectedVersion, folder: folder.trim(), expectedFolder: plan.folder || '' });
        editor?.moved(updated.folder || '');
        toast({ title: updated.folder ? 'Moved to ' + updated.folder : 'Removed from folder', description: planName });
      } else {
        const result = await post<Preview>(url + '/make-current', { expectedVersion, preview: false, token: preview.data!.token });
        if (!result.target.issued || result.target.status !== 'current') throw new Error('Could not verify the issued version. Refresh the plan to check.');
        toast({ title: 'Current plan issued', description: result.target.name });
        editor?.issued(result.target);
      }
      invalidate();
      close();
    } catch (e) {
      if (copy && editor && e instanceof ApiError && e.status === 409 && e.code === 'stale') {
        // Carry the local drawing through a concurrent edit or issue. A second
        // confirmation creates an independent copy and never rebases the source.
        const session = getState().session;
        const latest = await get<PlanView>(url).catch(() => null);
        const s = getState();
        if (latest?.id === plan.id && latest.job?.id === jobId && s.planId === plan.id && s.session === session && !s.readOnly) {
          setRetryVersion(latest.version);
          if (s.saveState !== 'saved') ed.setSave('conflict', {
            version: latest.version, updatedByName: latest.updatedByName, issued: latest.issued, message: e.message,
          });
          setError('The source plan changed. Save again to keep your version in a separate draft.');
          return;
        }
      }
      setError((e as Error).message);
      if (issue) void preview.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent className="max-w-md" data-testid="dialog-plan-revision">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {copy ? 'Create a separate draft of every floor. The crew can see it, but project counts stay with the current plan.'
              : moving ? 'Choose a folder for “' + planName + '” in this project.' : 'Review what the installation crew will use.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          <LayoutStack>
            {copy && <FieldStack>
              <Label htmlFor="version-name">Draft name</Label>
              <Input id="version-name" value={name} maxLength={120} required onFocus={e => e.currentTarget.select()}
                onChange={e => setName(e.target.value)} data-testid="version-name" />
            </FieldStack>}
            {nameTaken && <p role="status" className="text-small text-warn">A plan with this name already exists here. A different name will make the draft easier to find.</p>}
            {!issue && <FolderField folders={choices} value={folder} change={setFolder} />}
            {copy && !!history.data?.items?.length && state === 'saved' && (
              <FieldStack>
                <Label htmlFor="version-source">Copy from</Label>
                <ChoiceField id="version-source" value={recover} onChange={e => setRecover(e.target.value)}>
                  <option value="">Latest saved plan</option>
                  {history.data.items.map(r => <option key={r.version} value={r.version}>
                    {r.version === plan.version ? 'As opened' : 'Earlier save'} · {shortDate(r.updatedAt)} · {r.updatedByName || 'Team'} · v{r.version}
                  </option>)}
                </ChoiceField>
                {editor && plan.version !== expectedVersion && history.data.items.some(item => item.version === plan.version) && (
                  <p className="text-small text-ink-muted">Earlier changes have autosaved on the source plan. Choose “As opened” to recover the original as a draft.</p>
                )}
              </FieldStack>
            )}
            {copy && state !== 'saved' && <p className="text-small text-ink-muted" role="status">
              {state === 'saving' ? 'Finishing the previous save…' : 'Your unsaved changes will go into the draft. Cancel to return to the source plan.'}
            </p>}
            {issue && (preview.isError ? <p role="alert" className="text-small text-danger">{preview.error.message}</p>
              : preview.data ? <IssuePreview preview={preview.data} /> : <p role="status">Checking current plan…</p>)}
            {error && <p role="alert" className="text-small text-danger">{error}</p>}
            <DialogFooter layout="compact">
              <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button type="submit" disabled={disabled} data-testid="confirm-plan-revision">
                {busy ? 'Saving…' : copy ? 'Save draft' : moving ? 'Move' : title}
              </Button>
            </DialogFooter>
          </LayoutStack>
        </form>
      </DialogContent>
    </Dialog>
  );
}

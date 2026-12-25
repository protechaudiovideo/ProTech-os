import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { isManualDraft, unsafeJobMessage, type JobDraft } from '@shared/job-messages';
import { FieldStack } from '@/components/ui/field-stack';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from './light-card';

interface Comm {
  id:string; kind:string; label:string; channel:string; dueAt:string; status:string; recipient:string | null; subject:string | null;
  body:string; detail:string | null; kindOn:boolean; stale:boolean; reviewed:boolean; reviewedAt:string | null;
  repeat?: { id:string; status:string; at:string };
  deliveredAt:string | null; audience:string; version:string; reason:string | null;
}
type Audience = { id:string | null; name:string; email:string; audience:string };
type Template = Pick<JobDraft,'kind'|'contextVersion'|'contactId'|'subject'|'body'> & { label:string };
type Messages = { comms:Comm[]; canReview:boolean; audiences:Audience[]; templates:Template[];
  installStart:string | null; materialCount:number; fromEmail:string };
const statuses: Record<string,string> = { prepared:'Needs review', queued:'In Auto SMS', held:'Held', sent:'Submitted',
  delivered:'Delivered', sending:'Submitting', unknown:'Check delivery', failed:'Failed', skipped:'Skipped', superseded:'Outdated' };
const when = (iso:string) => new Date(iso).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const open = (row:Comm) => ['prepared','held','queued'].includes(row.status);
const label = (row:Comm) => row.stale ? 'Outdated' : row.status === 'prepared' && row.reviewed ? 'Reviewed' : statuses[row.status] ?? row.status;
const errorText = (err:unknown) => err instanceof ApiError ? err.message : 'Check the current status before trying again.';
function defaultDate() {
  const date = new Date(Date.now()+60*60_000);
  return new Date(date.getTime() - date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}

function DraftDialog({ data, path, close, saved }: { data:Messages; path:string; close:()=>void; saved:()=>void }) {
  const [draft,setDraft] = useState(data.templates[0]!);
  const [whenDue,setWhenDue] = useState(defaultDate);
  const [id] = useState(() => crypto.randomUUID());
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const recipient = data.audiences.find(person => person.id === draft.contactId);
  const unsafe = unsafeJobMessage(draft.subject + ' ' + draft.body);
  function choose(contactId:string | null, kind:string) {
    const selected = data.templates.find(t => t.kind === kind && t.contactId === contactId);
    if (!selected) return;
    if ((draft.body !== data.templates.find(t => t.contextVersion === draft.contextVersion)?.body ||
      draft.subject !== data.templates.find(t => t.contextVersion === draft.contextVersion)?.subject) &&
      !window.confirm('Replace this text with the new template?')) return;
    setDraft(selected);
    setError('');
  }
  async function save() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await post(path + '/draft', { requestId:id, kind:draft.kind, contextVersion:draft.contextVersion, contactId:draft.contactId,
        subject:draft.subject,body:draft.body,dueAt:new Date(whenDue).toISOString() });
      saved();
    } catch(err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={v => !v && !busy && close()}>
    <DialogContent className="max-h-[90svh] overflow-y-auto" onInteractOutside={e=>e.preventDefault()}>
      <DialogHeader>
        <DialogTitle>Draft a project email</DialogTitle>
        <DialogDescription>Check the contact, scope and next step. An administrator reviews delivery separately.</DialogDescription>
      </DialogHeader>
      <FieldStack>
        <Label htmlFor="comm-recipient">Recipient</Label>
        <select id="comm-recipient" className={nativeSelectClass + ' w-full'} value={draft.contactId ?? 'client'} onChange={e=>choose(e.target.value === 'client' ? null : e.target.value,draft.kind)}>
          {data.audiences.map(person=><option key={person.id ?? 'client'} value={person.id ?? 'client'}>
            {person.audience === 'client' ? 'Client' : 'Builder'} · {person.name}
          </option>)}
        </select>
        <p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{recipient?.email}</p>
      </FieldStack>
      <FieldStack>
        <Label htmlFor="comm-template">Purpose</Label>
        <select id="comm-template" className={nativeSelectClass + ' w-full'} value={draft.kind} onChange={e=>choose(draft.contactId,e.target.value)}>
          {data.templates.filter(t=>t.contactId===draft.contactId).map(t=><option key={t.kind} value={t.kind}>{t.label}</option>)}
        </select>
      </FieldStack>
      <FieldStack><Label htmlFor="comm-subject">Subject</Label>
        <Input id="comm-subject" maxLength={200} value={draft.subject} onChange={e=>setDraft({...draft,subject:e.target.value})}/>
      </FieldStack>
      <FieldStack><Label htmlFor="comm-content">Message</Label>
        <Textarea id="comm-content" rows={7} maxLength={3000} value={draft.body} onChange={e=>setDraft({...draft,body:e.target.value})}/>
        <p className="text-[13px] text-muted-foreground">Use the private form under Logins for temporary access.</p>
      </FieldStack>
      <FieldStack><Label htmlFor="comm-due">Requested delivery time</Label>
        <Input id="comm-due" className="w-full min-w-0" type="datetime-local" value={whenDue} onChange={e=>setWhenDue(e.target.value)}/>
      </FieldStack>
      {(error || unsafe) && <p role="alert" className="text-sm text-destructive">{unsafe ? 'Remove credentials or private links from this email.' : error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button disabled={busy || !recipient || unsafe || !whenDue || !draft.body.trim() || !draft.subject.trim()} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save for review'}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function CommsCard({jobId}:{jobId:string}) {
  const path = '/api/lifecycle/jobs/'+jobId+'/comms';
  const {data,error,refetch} = useQuery<Messages>({queryKey:[path]});
  const [inspecting,setInspecting] = useState<Comm | null>(null);
  const [writing,setWriting] = useState(false);
  const [problem,setProblem] = useState('');
  const [busy,setBusy] = useState(false);
  const [history,setHistory] = useState(false);
  const rows = data?.comms ?? [];
  const prior = rows.filter(c=>['skipped','superseded','delivered'].includes(c.status));
  const updated = () => {setWriting(false);setInspecting(null);setProblem('');void refetch();};
  async function action(endpoint:string, body?:object) {
    setBusy(true); setProblem('');
    try { await post(path+'/'+endpoint,body); updated(); }
    catch(err) {setProblem(errorText(err));void refetch();} finally {setBusy(false);}
  }
  const row = inspecting;
  return <Card data-testid="card-comms">
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2">
      <CardTitle>Project messages</CardTitle>
      <Link href="/job-settings" className="inline-flex min-h-11 items-center text-[13px] text-primary hover:underline">Settings</Link>
    </CardHeader>
    <CardContent className="space-y-3 text-sm">
      {!data && !error && <p>Checking messages…</p>}
      {error && <p role="alert">Could not load messages. <Button type="button" variant="link" size="inline" className="underline" onClick={()=>void refetch()}>Try again</Button></p>}
      {data && <>
        <p className="text-[13px] text-muted-foreground">Every message needs a recipient check and an administrator’s review.</p>
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" variant="outline" disabled={!data.templates.length || busy} onClick={()=>setWriting(true)}>Draft email</Button>
          <Button className="min-h-11" variant="ghost" disabled={busy} onClick={()=>void action('prepare')}>Refresh drafts</Button>
        </div>
        {!data.templates.length && <p className="text-[13px] text-muted-foreground">Add a current client or builder email to the customer record.</p>}
        {!rows.length && <p className="text-[13px] text-muted-foreground">Schedule a visit to prepare reminders or write an update now.</p>}
        {rows.filter(c=>history || !prior.includes(c)).map(c=><div key={c.id} className="border-t pt-3 [overflow-wrap:anywhere]" data-testid={'comm-'+c.kind}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{c.label}</p><Badge variant="secondary">{label(c)}</Badge>
          </div>
          <p className="mt-1 text-[13px] text-muted-foreground">{when(c.dueAt)} · {c.audience === 'builder' ? 'Builder' : 'Client'}</p>
          <p className="text-[13px] text-muted-foreground">{c.recipient ?? 'Check recipient'}{open(c) && !c.kindOn && ' · Off in settings'}</p>
          {(c.reason || c.detail) && <p className="mt-1 text-[13px] text-muted-foreground">{c.reason || c.detail}</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11 px-0" variant="ghost" disabled={busy} onClick={()=>{setInspecting(c);setProblem('');}}>
              {open(c) ? 'Review message' : 'View message'}
            </Button>
            {open(c) && <Button className="min-h-11" variant="ghost" disabled={busy} onClick={()=>void action(c.id+'/skip')} data-testid={'button-skip-comm-'+c.kind}>Skip</Button>}
          </div>
        </div>)}
        {!!prior.length && <Button className="min-h-11" variant="ghost" onClick={()=>setHistory(!history)}>{history ? 'Hide history' : 'Show history ('+prior.length+')'}</Button>}
        {problem && !row && <p role="alert" className="text-destructive">{problem}</p>}
        {writing && <DraftDialog data={data} path={path} close={()=>setWriting(false)} saved={updated}/>}
        {row && <Dialog open onOpenChange={v=>{if (!v && !busy) {setInspecting(null);setProblem('');}}}>
          <DialogContent className="max-h-[90svh] overflow-y-auto [overflow-wrap:anywhere]">
            <DialogHeader><DialogTitle>{row.label}</DialogTitle>
              <DialogDescription>{label(row)} · {when(row.dueAt)}</DialogDescription></DialogHeader>
            <div className="space-y-1 text-sm">
              <p>{row.audience === 'builder' ? 'Builder' : 'Client'} · {row.recipient ?? 'Check recipient'}</p>
              {row.channel === 'email' && open(row) && <p>From {data.fromEmail}</p>}
              <p className="text-[13px] text-muted-foreground">{data.installStart ? 'Install '+data.installStart : 'No installation date'} · {data.materialCount} material lines</p>
            </div>
            <div className="space-y-2 rounded-md bg-surface-sunk p-3 text-sm">
              {row.subject && <h3 className="font-semibold">{row.subject}</h3>}
              <p className="whitespace-pre-wrap">{row.body}</p>
            </div>
            {row.repeat && <p className="text-sm">
              A matching email was {row.repeat.status === 'delivered' ? 'delivered' : row.repeat.status === 'failed' ? 'unsuccessful' : 'submitted'} on {when(row.repeat.at)}.
              {!row.reviewed && ' Check that another copy is needed.'}
            </p>}
            {row.reviewedAt && <p className="text-[13px] text-muted-foreground">Reviewed {when(row.reviewedAt)}</p>}
            {row.deliveredAt && <p className="text-[13px] text-muted-foreground">Delivery confirmed {when(row.deliveredAt)}</p>}
            {(row.reason || problem) && <p role="alert" className="text-sm text-destructive">{problem || row.reason}</p>}
            {row.stale && isManualDraft(row.kind) && <p className="text-sm">Write a new email using the current details.</p>}
            {open(row) && !row.kindOn && <p className="text-sm">Delivery for this message type is off.</p>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={()=>{setInspecting(null);setProblem('');}}>Close</Button>
              {data.canReview && row.status==='prepared' && !row.reviewed && !row.reason && row.kindOn &&
                <Button disabled={busy || !!problem} onClick={()=>void action(row.id+'/review',{version:row.version,resendOf:row.repeat?.id})}>
                  {row.repeat ? 'Approve another copy' : 'Approve for delivery'}
                </Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>}
      </>}
    </CardContent>
  </Card>;
}

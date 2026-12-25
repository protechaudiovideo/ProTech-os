import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ShieldCheck } from 'lucide-react';
import { FieldStack } from '@/components/ui/field-stack';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, del, post } from '@/lib/api';

const kinds = { wifi: 'Wi-Fi', app: 'App account', device: 'Device' };
type Kind = keyof typeof kinds;
type Form = { id: string; kind: Kind; status: string; expiresAt: string };
const when = (date: string) => new Date(date).toLocaleString('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit',timeZoneName:'short' });
const problem = (err:unknown) => err instanceof ApiError ? err.message : 'Unable to confirm this action. Check the form status.';

export function TemporaryAccess({ jobId }: { jobId:string }) {
  const base = '/api/lifecycle/jobs/' + jobId;
  const path = base + '/access-requests';
  const qc = useQueryClient();
  const query = useQuery<{ forms: Form[] }>({ queryKey:[path], refetchOnWindowFocus:true });
  const [kind,setKind] = useState<Kind>('wifi');
  const [hours,setHours] = useState(24);
  const [open,setOpen] = useState(false);
  const [link,setLink] = useState<{path:string; expiresAt:string} | null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [copied,setCopied] = useState(false);
  const [revoking,setRevoking] = useState<Form | null>(null);
  async function change() {
    setBusy(true); setError('');
    try {
      if (revoking) {
        await del(path + '/' + revoking.id);
        setRevoking(null);
      } else {
        const response = await post<{ path:string; expiresAt:string }>(path,{kind,hours});
        setLink(response);
      }
      await qc.invalidateQueries({queryKey:[base+'/logins']});
    } catch(err) { setError(problem(err)); }
    finally { await query.refetch(); setBusy(false); }
  }
  function close() {
    if (busy) return;
    setLink(null); setError(''); setCopied(false); setOpen(false); setRevoking(null);
  }
  const url = link ? location.origin+link.path : '';
  return <section className="space-y-2 border-t border-line pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-4" /> Temporary access</h3>
      <Button variant="outline" className="min-h-11" onClick={() => setOpen(true)}>Create private form</Button>
    </div>
    <p className="text-[13px] text-muted-foreground">The client can enter temporary access once. Confirm the recipient and share the link privately.</p>
    {query.error && <p role="alert" className="text-sm text-destructive">Could not check existing forms. <Button type="button" variant="link" size="inline" className="underline" onClick={() => void query.refetch()}>Try again</Button></p>}
    {query.data?.forms.map(form => <div className="flex flex-wrap items-center justify-between gap-2 border-t py-1 text-sm" key={form.id}>
      <div><p>{kinds[form.kind]} · {form.status}</p><p className="text-[13px] text-muted-foreground">Expires {when(form.expiresAt)}</p></div>
      {['waiting','received','invalid'].includes(form.status) && <Button variant="ghost" className="min-h-11" onClick={() => setRevoking(form)}>Revoke</Button>}
    </div>)}
    {(open || revoking) && <Dialog open onOpenChange={v => !v && close()}>
      <DialogContent onInteractOutside={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{revoking ? 'Revoke this form?' : link ? 'Private form ready' : 'Request temporary access'}</DialogTitle>
          <DialogDescription>{revoking ? 'The link will stop working and any temporary details will be removed from the job.' :
            link ? 'Copy the link now. It will only be shown once. Nothing was sent.' :
              'Only job managers and assigned technicians can reveal temporary details. The form and access expire together.'}</DialogDescription>
        </DialogHeader>
        {revoking ? <p>{kinds[revoking.kind]} · {revoking.status}</p> : link ? <>
          <Label htmlFor="private-form">One-time link</Label>
          <Input id="private-form" value={url} readOnly onFocus={e=>e.target.select()} />
          <p className="text-sm">Expires {when(link.expiresAt)}</p>
        </> : <>
          <Label htmlFor="temporary-kind">Access needed</Label>
          <select className={nativeSelectClass + ' w-full'} id="temporary-kind" value={kind} onChange={e=>setKind(e.target.value as Kind)}>
            {Object.entries(kinds).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select>
          <Label htmlFor="temporary-expiry">Expire after</Label>
          <select className={nativeSelectClass + ' w-full'} id="temporary-expiry" value={hours} onChange={e=>setHours(Number(e.target.value))}>
            {[4,24,72].map(n => <option key={n} value={n}>{n} hours</option>)}
          </select>
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>{link ? 'Done' : 'Cancel'}</Button>
          {link ? <Button onClick={async () => {
            try { await navigator.clipboard.writeText(url); setCopied(true); }
            catch { setError('Select and copy the link above.'); }
          }}><Copy/>{copied ? 'Copied' : 'Copy link'}</Button> :
            <Button variant={revoking ? 'destructive' : 'default'} disabled={busy} onClick={() => void change()}>
              {busy ? 'Saving…' : revoking ? 'Revoke access' : 'Create link'}
            </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </section>;
}

export function PrivateJobAccess() {
  // Fragments are not sent as query parameters or retained in page history.
  const [token] = useState(() => window.location.hash.slice(1));
  const [info,setInfo] = useState<Pick<Form,'kind'|'expiresAt'> | null>(null);
  const [error,setError] = useState('');
  const [done,setDone] = useState(false);
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    history.replaceState(null,'',location.pathname);
    let active = true;
    void post<Pick<Form,'kind'|'expiresAt'>>('/api/public/job-access/check',{token})
      .then(data => { if (active) setInfo(data); })
      .catch(() => { if (active) setError('This form is unavailable. Ask the project manager for a new link.'); });
    return () => { active = false; };
  },[token]);
  return <main className="mx-auto w-full max-w-md space-y-5 px-4 py-10">
    <p className="flex items-center gap-2 text-sm font-medium"><ShieldCheck />ProTech Audio &amp; Video</p>
    <h1 className="text-2xl font-semibold">{done ? 'Temporary access received' : 'Share temporary access'}</h1>
    {done ? <p>You can close this page. Change or remove the temporary access on your device after the visit.</p> :
      info ? <form className="space-y-4" autoComplete="off" onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget;
        const values = new FormData(form);
        setBusy(true); setError('');
        try {
          await post('/api/public/job-access/submit',{token, username:values.get('username'), password:values.get('password')});
          form.reset(); setDone(true);
        } catch(err) { setError(problem(err)); } finally { setBusy(false); }
      }}>
        <p>{kinds[info.kind]} · Team access expires {when(info.expiresAt)}.</p>
        <p className="text-sm text-muted-foreground">Use temporary details for this visit only. You can also sign in yourself when the team arrives.</p>
        <FieldStack><Label htmlFor="temporary-user">{info.kind === 'wifi' ? 'Network name' : 'Username'}</Label>
          <Input id="temporary-user" name="username" maxLength={300} autoComplete="off" required /></FieldStack>
        <FieldStack><Label htmlFor="temporary-secret">Temporary password</Label>
          <Input id="temporary-secret" name="password" type="password" maxLength={500} autoComplete="new-password" required /></FieldStack>
        <Button type="submit" className="min-h-11 w-full" disabled={busy}>{busy ? 'Submitting…' : 'Share with the project team'}</Button>
      </form> : !error && <p>Checking the form…</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </main>;
}

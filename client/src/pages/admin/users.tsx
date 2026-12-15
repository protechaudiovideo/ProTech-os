import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, MoreHorizontal, SlidersHorizontal, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, patch, post, put } from '@/lib/api';
import { ACCESS_LEVELS, MODULES, type AccessLevel } from '@shared/modules';
import { PageHeader } from '../main';
import { AdminNav } from './nav';
import { Tag } from '../clean-kit';

interface AdminUser {
  id: string; name: string; email: string; roleId: string; roleName: string; isActive: boolean; hasPassword: boolean; googleLinked: boolean;
  lastLoginAt: string | null; overrides: Record<string, AccessLevel>;
}
export function RoleSummary({ role }: { role?: AdminRole }) {
  if (!role) return null;
  const levels = Object.values(role.permissions);
  return <p className="mt-1 text-xs text-muted-foreground" role="status">{role.name} · {role.isAdmin ? 'Full administrator access' :
    (['manage', 'edit', 'view'] as const).map(level => levels.filter(v => v === level).length + ' ' + level).join(' · ')}</p>;
}

export interface AdminRole { id: string; key: string; name: string; isAdmin: boolean; isBuiltIn: boolean; userCount: number; permissions: Record<string, AccessLevel> }

const LEVEL_NAMES: Record<AccessLevel, string> = { none: 'No access', view: 'View', edit: 'Edit', manage: 'Manage' };

export function UsersPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user: me } = useAuth();
  const { data: users = [], error, refetch } = useQuery<AdminUser[]>({ queryKey: ['/api/admin/users'] });
  const { data: roles = [], error: rolesError, refetch: retryRoles } = useQuery<AdminRole[]>({ queryKey: ['/api/admin/roles'] });
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<{ name: string; url: string; purpose: string } | null>(null);
  const [overridesFor, setOverridesFor] = useState<AdminUser | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/admin/users'] });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Something went wrong.', variant: 'destructive' });

  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; roleId?: string; isActive?: boolean }) => patch(`/api/admin/users/${id}`, body),
    onSuccess: refresh,
    onError: fail,
  });

  async function issueLink(u: AdminUser) {
    try {
      const res = await post<{ link: string; purpose: string }>(`/api/admin/users/${u.id}/link`);
      setLink({ name: u.name, url: res.link, purpose: res.purpose });
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  if (error && !users.length) return <><AdminNav /><LoadError label="users" error={error} retry={() => void refetch()} /></>;
  if (rolesError && !roles.length) return <><AdminNav /><LoadError label="roles" error={rolesError} retry={() => void retryRoles()} /></>;
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Users"
        description="Invite people, set their role, and fine-tune access per person."
        actions={<Button onClick={() => setInviting(true)} data-testid="button-invite"><UserPlus /> Invite someone</Button>}
      />
      <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div>
          <Table className="max-md:table-fixed max-md:[&_td]:whitespace-normal max-md:[&_td]:px-1.5 max-md:[&_th]:px-1.5">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="max-md:w-[43%]">Role</TableHead>
                <TableHead className="hidden md:table-cell">Status</TableHead>
                <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id} data-testid={`row-user-${u.email}`}>
                  <TableCell>
                    <div className="hidden md:block"><div className="font-medium">{u.name}</div>
                      <div className="text-xs text-muted-foreground">{u.email}</div>
                    </div>
                    <details className="text-sm [overflow-wrap:anywhere] md:hidden">
                      <summary className="cursor-pointer py-2 font-medium">{u.name}</summary>
                      <div className="space-y-1 pb-2 text-xs text-muted-foreground">
                        <p>{u.email}</p>
                        <p>{!u.isActive ? 'Deactivated' : !u.hasPassword && !u.googleLinked ? 'Invited' : 'Active'}{u.googleLinked && ' · Google'}</p>
                        <p>Last sign-in · {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : '—'}</p>
                      </div>
                    </details>
                    {Object.keys(u.overrides).length > 0 && <Tag className="mt-1">{Object.keys(u.overrides).length} custom access</Tag>}
                  </TableCell>
                  <TableCell>
                    <Select value={u.roleId} disabled={u.id === me?.id} onValueChange={(roleId) => update.mutate({ id: u.id, roleId })}>
                      <SelectTrigger aria-label={`Role for ${u.name}`} className="w-full min-w-0 max-md:h-auto max-md:min-h-10 max-md:whitespace-normal max-md:px-2 max-md:[&>span]:line-clamp-none md:w-44" data-testid={`select-role-${u.email}`}><SelectValue /></SelectTrigger>
                      <SelectContent>{roles.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {!u.isActive ? <Tag>Deactivated</Tag> : !u.hasPassword && !u.googleLinked ? <Tag>Invited</Tag> : <Tag>Active</Tag>}
                    {u.googleLinked && <Tag className="ml-1">Google</Tag>}
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : '—'}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More"><MoreHorizontal /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)] [&_[role=menuitem]]:min-h-10">
                        <div className="px-2 py-1 text-xs font-semibold [overflow-wrap:anywhere]">{u.name}</div>
                        <DropdownMenuItem onSelect={() => issueLink(u)}><Link2 /> {u.hasPassword ? 'Password reset link' : 'New invite link'}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setOverridesFor(u)}><SlidersHorizontal /> Custom access</DropdownMenuItem>
                        {(u.googleLinked || u.id !== me?.id) && <div className="my-1 border-t" />}
                        {u.googleLinked && (
                          <DropdownMenuItem onSelect={() => { if (confirm("Unlink Google sign-in for " + u.name + "?")) void post(`/api/admin/users/${u.id}/google-unlink`).then(refresh, fail); }}>Unlink Google account</DropdownMenuItem>
                        )}
                        {u.id !== me?.id && (
                          <DropdownMenuItem className={u.isActive ? "text-destructive" : undefined} onSelect={() => { if (confirm((u.isActive ? "Deactivate " : "Reactivate ") + u.name + "?")) update.mutate({ id: u.id, isActive: !u.isActive }); }}>{u.isActive ? 'Deactivate' : 'Reactivate'}</DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <InviteDialog open={inviting} onOpenChange={setInviting} roles={roles} onInvited={(name, url) => { setLink({ name, url, purpose: 'invite' }); refresh(); }} />
      <LinkDialog link={link} onClose={() => setLink(null)} />
      {overridesFor && <OverridesDialog user={overridesFor} role={roles.find((r) => r.id === overridesFor.roleId)} onClose={() => { setOverridesFor(null); refresh(); }} />}
    </div>
    </>
  );
}

function InviteDialog({ open, onOpenChange, roles, onInvited }: { open: boolean; onOpenChange: (v: boolean) => void; roles: AdminRole[]; onInvited: (name: string, url: string) => void }) {
  const [form, setForm] = useState({ name: '', email: '', roleId: '' });
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await post<{ link: string }>('/api/admin/users', form);
      onOpenChange(false);
      onInvited(form.name, res.link);
      setForm({ name: '', email: '', roleId: '' });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not invite.');
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Invite someone</DialogTitle>
            <DialogDescription>You get a link to send them. Nothing is emailed automatically.</DialogDescription>
          </DialogHeader>
          <div className="my-4 space-y-3">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="space-y-1.5"><Label htmlFor="inv-name">Name</Label><Input id="inv-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="input-invite-name" /></div>
            <div className="space-y-1.5"><Label htmlFor="inv-email">Email</Label><Input id="inv-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="input-invite-email" /></div>
            <div className="space-y-1.5">
              <Label>Role</Label>
              <Select value={form.roleId} onValueChange={(roleId) => setForm({ ...form, roleId })}>
                <SelectTrigger data-testid="select-invite-role"><SelectValue placeholder="Pick a role" /></SelectTrigger>
                <SelectContent>{roles.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
              </Select>
              <RoleSummary role={roles.find(r => r.id === form.roleId)} />
            </div>
          </div>
          <DialogFooter><Button type="submit" disabled={!form.roleId} data-testid="button-send-invite">Create invite link</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({ link, onClose }: { link: { name: string; url: string; purpose: string } | null; onClose: () => void }) {
  const { toast } = useToast();
  return (
    <Dialog open={!!link} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{link?.purpose === 'reset' ? 'Password reset link' : 'Invite link'} for {link?.name}</DialogTitle>
          <DialogDescription>Send this link to them. It works once and expires in {link?.purpose === 'reset' ? '1 day' : '7 days'}.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly value={link?.url ?? ''} onFocus={(e) => e.target.select()} data-testid="input-invite-link" />
          <Button variant="outline" size="icon" aria-label="Copy" onClick={() => link && navigator.clipboard.writeText(link.url).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OverridesDialog({ user, role, onClose }: { user: AdminUser; role?: AdminRole; onClose: () => void }) {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Record<string, AccessLevel | 'role'>>(() =>
    Object.fromEntries(MODULES.map((m) => [m.key, user.overrides[m.key] ?? 'role'])),
  );
  async function save() {
    try {
      await put(`/api/admin/users/${user.id}/overrides`, Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v === 'role' ? null : v])));
      onClose();
    } catch (err) {
      toast({ title: 'Not saved', description: (err as Error).message, variant: 'destructive' });
    }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Custom access for {user.name}</DialogTitle>
          <DialogDescription>“Same as role” follows the {role?.name ?? 'role'} settings. Anything else overrides it for this person only.</DialogDescription>
        </DialogHeader>
        {role?.isAdmin ? (
          <p className="text-sm text-muted-foreground">Admins always have full access.</p>
        ) : (
          <div className="min-h-0 space-y-2">
            <Input type="search" aria-label="Filter apps" placeholder="Find an app" value={search} onChange={e => setSearch(e.target.value)} />
            <p className="text-xs text-muted-foreground">{Object.values(draft).filter(v => v !== 'role').length} individual overrides</p>
            <div className="max-h-[45dvh] space-y-2 overflow-y-auto overscroll-contain px-1 py-1">
            {MODULES.filter(m => m.name.toLowerCase().includes(search.trim().toLowerCase())).map((m) => (
              <div key={m.key} className="flex items-center justify-between gap-3">
                <span className="text-sm">{m.name}</span>
                <Select value={draft[m.key]} onValueChange={(v) => setDraft({ ...draft, [m.key]: v as AccessLevel | 'role' })}>
                  <SelectTrigger aria-label={`${m.name} access`} className="h-auto min-h-10 w-48 max-w-[60%] whitespace-normal [&>span]:line-clamp-none" data-testid={`select-override-${m.key}`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="role">Same as role ({LEVEL_NAMES[role?.permissions[m.key] ?? 'none']})</SelectItem>
                    {ACCESS_LEVELS.map((l) => <SelectItem key={l} value={l}>{LEVEL_NAMES[l]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))}
            </div>
          </div>
        )}
        <DialogFooter><Button onClick={save} disabled={role?.isAdmin} data-testid="button-save-overrides">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

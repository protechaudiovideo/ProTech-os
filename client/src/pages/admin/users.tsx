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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="hidden md:table-cell">Status</TableHead>
                <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id} data-testid={`row-user-${u.email}`}>
                  <TableCell>
                    <div className="font-medium">{u.name}</div>
                    <div className="text-xs text-muted-foreground">{u.email}</div>
                    {Object.keys(u.overrides).length > 0 && <Tag className="mt-1">{Object.keys(u.overrides).length} custom access</Tag>}
                  </TableCell>
                  <TableCell>
                    <Select value={u.roleId} disabled={u.id === me?.id} onValueChange={(roleId) => update.mutate({ id: u.id, roleId })}>
                      <SelectTrigger className="w-44" data-testid={`select-role-${u.email}`}><SelectValue /></SelectTrigger>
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
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => issueLink(u)}><Link2 /> {u.hasPassword ? 'Password reset link' : 'New invite link'}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setOverridesFor(u)}><SlidersHorizontal /> Custom access</DropdownMenuItem>
                        {u.googleLinked && (
                          <DropdownMenuItem onSelect={() => post(`/api/admin/users/${u.id}/google-unlink`).then(refresh, fail)}>Unlink Google account</DropdownMenuItem>
                        )}
                        {u.id !== me?.id && (
                          <DropdownMenuItem onSelect={() => update.mutate({ id: u.id, isActive: !u.isActive })}>{u.isActive ? 'Deactivate' : 'Reactivate'}</DropdownMenuItem>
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
          <div className="space-y-2">
            {MODULES.map((m) => (
              <div key={m.key} className="flex items-center justify-between gap-3">
                <span className="text-sm">{m.name}</span>
                <Select value={draft[m.key]} onValueChange={(v) => setDraft({ ...draft, [m.key]: v as AccessLevel | 'role' })}>
                  <SelectTrigger className="w-48" data-testid={`select-override-${m.key}`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="role">Same as role ({LEVEL_NAMES[role?.permissions[m.key] ?? 'none']})</SelectItem>
                    {ACCESS_LEVELS.map((l) => <SelectItem key={l} value={l}>{LEVEL_NAMES[l]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        )}
        <DialogFooter><Button onClick={save} disabled={role?.isAdmin} data-testid="button-save-overrides">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

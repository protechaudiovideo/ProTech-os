import { SearchField } from '@/components/ui/search-field';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { groupedRows } from '@/components/ui/collection-styles';
import { FieldStack } from '@/components/ui/field-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, Mail, MoreHorizontal, SlidersHorizontal, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, patch, post, put } from '@/lib/api';
import type { AuthMethod } from '@/lib/types';
import { ACCESS_LEVELS, MODULES, type AccessLevel } from '@shared/modules';
import { PageHeader } from '../main';
import { AdminNav } from './nav';
import { Tag } from '../clean-kit';

interface AdminUser {
  id: string; name: string; email: string; roleId: string; roleName: string; isActive: boolean; hasPassword: boolean; googleLinked: boolean;
  lastLoginAt: string | null; overrides: Record<string, AccessLevel>;
  authMethod: AuthMethod | null;
  inviteStatus: 'pending' | 'expired' | 'revoked' | null;
}

interface LinkResult {
  purpose: 'invite' | 'reset';
  link?: string;
  delivery: 'sent' | 'held' | 'manual' | 'failed';
  deliveryMessage?: string;
}

function UserStatus({ user }: { user: AdminUser }) {
  const state = !user.isActive ? 'Deactivated' : user.inviteStatus === 'revoked' ? 'Revoked' :
    user.inviteStatus === 'expired' ? 'Expired' : user.inviteStatus === 'pending' ? 'Pending' :
    !user.authMethod && !user.hasPassword && !user.googleLinked ? 'Invited' : 'Active';
  const method = user.authMethod === 'google' ? 'Google only' : user.authMethod === 'password' ? 'Password only' :
    user.googleLinked ? (user.hasPassword ? 'Google + password' : 'Google') : user.hasPassword ? 'Password' : null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Tag tone={state === 'Active' ? 'good' : state === 'Pending' || state === 'Expired' ? 'warn' : 'muted'}>{state}</Tag>
      {method && <span className="text-xs text-ink-muted">{method}</span>}
    </span>
  );
}
export function RoleSummary({ role }: { role?: AdminRole }) {
  if (!role) return null;
  const levels = Object.values(role.permissions);
  return <p className="mt-1 text-xs text-muted-foreground" role="status">{role.name} · {role.isAdmin ? 'Full administrator access' :
    (['manage', 'edit', 'view'] as const).map(level => levels.filter(v => v === level).length + ' ' + level).join(' · ')}</p>;
}

export interface AdminRole { id: string; key: string; name: string; isAdmin: boolean; isBuiltIn: boolean; userCount: number; permissions: Record<string, AccessLevel> }

const LEVEL_NAMES: Record<AccessLevel, string> = { none: 'No access', view: 'View', edit: 'Edit', manage: 'Manage' };

function InvitePermissions({ role }: { role?: AdminRole }) {
  if (!role) return null;
  if (role.isAdmin) return <p role="status" className="text-sm text-warn">Full access to every app, user and setting.</p>;
  return (
    <details key={role.id} className="rounded-lg bg-surface-sunk px-3 text-xs">
      <DisclosureSummary>Review access by app</DisclosureSummary>
      <dl className="space-y-2 pb-3">
        {(['manage', 'edit', 'view', 'none'] as const).map(level => {
          const names = MODULES.filter(m => (role.permissions[m.key] ?? 'none') === level).map(m => m.name);
          return names.length ? (
            <div key={level}>
              <dt className="font-semibold">{LEVEL_NAMES[level]}</dt>
              <dd className="text-ink-muted">{names.join(', ')}</dd>
            </div>
          ) : null;
        })}
      </dl>
    </details>
  );
}

export function UsersPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user: me, data: auth } = useAuth();
  const { data: users = [], error, refetch } = useQuery<AdminUser[]>({ queryKey: ['/api/admin/users'] });
  const { data: roles = [], error: rolesError, refetch: retryRoles } = useQuery<AdminRole[]>({ queryKey: ['/api/admin/roles'] });
  const [showInactive, setShowInactive] = useState(false);
  const inactiveCount = users.filter(u => !u.isActive).length;
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<(LinkResult & { name: string }) | null>(null);
  const [overridesFor, setOverridesFor] = useState<AdminUser | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/admin/users'] });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Something went wrong.', variant: 'destructive' });

  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; roleId?: string; isActive?: boolean }) => patch(`/api/admin/users/${id}`, body),
    onSuccess: refresh,
    onError: fail,
  });

  function showResult(name: string, result: LinkResult) {
    void refresh();
    if (result.delivery === 'sent') {
      toast({ title: 'Invitation sent', description: `An invitation email was sent to ${name}.` });
    } else {
      setLink({ ...result, name });
    }
  }
  const issueLink = useMutation({
    mutationFn: ({ user, sendEmail }: { user: AdminUser; sendEmail: boolean }) =>
      post<LinkResult>(`/api/admin/users/${user.id}/link`, { sendEmail }),
    onSuccess: (result, { user }) => showResult(user.name, result),
    onError: fail,
  });
  const revoke = useMutation({
    mutationFn: (user: AdminUser) => post(`/api/admin/users/${user.id}/revoke-invite`),
    onSuccess: () => {
      void refresh();
      toast({ title: 'Invitation revoked' });
    },
    onError: fail,
  });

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
                <TableHead className="max-md:w-[46%]">Role</TableHead>
                <TableHead className="hidden md:table-cell">Status</TableHead>
                <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
                <TableHead className="w-12"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.filter(u => u.isActive || showInactive).map((u) => (
                <TableRow key={u.id} data-testid={`row-user-${u.email}`}>
                  <TableCell>
                    <div className="hidden [overflow-wrap:anywhere] md:block"><div className="font-medium">{u.name}</div>
                      <div className="text-xs text-muted-foreground">{u.email}</div>
                    </div>
                    <details className="text-sm [overflow-wrap:anywhere] md:hidden">
                      <DisclosureSummary className="py-0" secondary={<UserStatus user={u} />}>{u.name}</DisclosureSummary>
                      <LayoutStack space="tight" className="mt-1 text-xs text-muted-foreground">
                        <p>{u.email}</p>
                        <p>Last sign-in · {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : '—'}</p>
                      </LayoutStack>
                    </details>
                    {Object.keys(u.overrides).length > 0 && <Tag className="mt-1">{Object.keys(u.overrides).length} custom access</Tag>}
                  </TableCell>
                  <TableCell>
                    <Select value={u.roleId} disabled={!u.isActive || u.id === me?.id} onValueChange={(roleId) => update.mutate({ id: u.id, roleId })}>
                      <SelectTrigger aria-label={`Role for ${u.name}`} className="w-full min-w-0 max-md:h-auto max-md:min-h-9 max-md:px-2! max-md:[&>span]:whitespace-normal max-md:[&>span]:[overflow-wrap:anywhere] md:w-44" data-testid={`select-role-${u.email}`}><SelectValue /></SelectTrigger>
                      <SelectContent>{roles.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <UserStatus user={u} />
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : '—'}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More"><MoreHorizontal /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)] [&_[role=menuitem]]:min-h-10">
                        <div className="px-2 py-1 text-xs font-semibold [overflow-wrap:anywhere]">{u.name}</div>
                        {u.isActive && u.inviteStatus && (
                          <>
                            <DropdownMenuItem disabled={issueLink.isPending || revoke.isPending} onSelect={() => {
                              if (confirm(`Email a new invitation to ${u.email}? Any previous link will stop working.`)) issueLink.mutate({ user: u, sendEmail: true });
                            }}><Mail /> {u.inviteStatus === 'revoked' ? 'Invite again' : 'Resend invitation'}</DropdownMenuItem>
                            <DropdownMenuItem disabled={issueLink.isPending || revoke.isPending} onSelect={() => {
                              if (confirm(`Create a new invitation for ${u.email}? Any previous link will stop working.`)) issueLink.mutate({ user: u, sendEmail: false });
                            }}><Link2 /> New invite link</DropdownMenuItem>
                            {u.inviteStatus === 'pending' && (
                              <DropdownMenuItem disabled={issueLink.isPending || revoke.isPending} tone="destructive" onSelect={() => {
                                if (confirm(`Revoke the invitation for ${u.email}?`)) revoke.mutate(u);
                              }}>Revoke invitation</DropdownMenuItem>
                            )}
                          </>
                        )}
                        {u.isActive && !u.inviteStatus && u.authMethod !== 'google' && (
                          <DropdownMenuItem disabled={issueLink.isPending} onSelect={() => issueLink.mutate({ user: u, sendEmail: false })}>
                            <Link2 /> {u.hasPassword ? 'Password reset link' : 'New invite link'}
                          </DropdownMenuItem>
                        )}
                        {u.isActive && <DropdownMenuItem onSelect={() => setOverridesFor(u)}><SlidersHorizontal /> Custom access</DropdownMenuItem>}
                        {u.isActive && ((u.googleLinked && !u.authMethod) || u.id !== me?.id) && <div className="my-1 border-t" />}
                        {u.isActive && u.googleLinked && !u.authMethod && (
                          <DropdownMenuItem onSelect={() => { if (confirm("Unlink Google sign-in for " + u.name + "?")) void post(`/api/admin/users/${u.id}/google-unlink`).then(refresh, fail); }}>Unlink Google account</DropdownMenuItem>
                        )}
                        {u.id !== me?.id && (
                          <DropdownMenuItem tone={u.isActive ? "destructive" : undefined} onSelect={() => { if (confirm((u.isActive ? "Deactivate " : "Reactivate ") + u.name + "?")) update.mutate({ id: u.id, isActive: !u.isActive }); }}>{u.isActive ? 'Deactivate' : 'Reactivate'}</DropdownMenuItem>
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

      {inactiveCount > 0 && (
        <Button variant="ghost" size="sm" className="mt-2" aria-expanded={showInactive} onClick={() => setShowInactive(!showInactive)}>
          {showInactive ? 'Hide' : 'Show'} {inactiveCount} deactivated
        </Button>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} roles={roles} googleEnabled={!!auth?.googleEnabled} onInvited={showResult} />}
      <LinkDialog link={link} onClose={() => setLink(null)} />
      {overridesFor && <OverridesDialog user={overridesFor} role={roles.find((r) => r.id === overridesFor.roleId)} onClose={() => { setOverridesFor(null); refresh(); }} />}
    </div>
    </>
  );
}

function InviteDialog({ onClose, roles, googleEnabled, onInvited }: {
  onClose: () => void;
  roles: AdminRole[];
  googleEnabled: boolean;
  onInvited: (name: string, result: LinkResult) => void;
}) {
  const [form, setForm] = useState({ name: '', email: '', roleId: '' });
  const [authMethod, setAuthMethod] = useState<AuthMethod>(googleEnabled ? 'google' : 'password');
  const [sendEmail, setSendEmail] = useState(true);
  const role = roles.find(r => r.id === form.roleId);
  const invite = useMutation({
    mutationFn: () => post<LinkResult>('/api/admin/users', { ...form, authMethod, sendEmail }),
    onSuccess: result => {
      onClose();
      onInvited(form.name, result);
    },
  });
  const canInvite = !!role && !invite.isPending && (googleEnabled || authMethod === 'password');
  return (
    <Dialog open onOpenChange={open => { if (!open && !invite.isPending) onClose(); }}>
      <DialogContent>
        <form onSubmit={e => { e.preventDefault(); if (canInvite) invite.mutate(); }}>
          <DialogHeader>
            <DialogTitle>Invite someone</DialogTitle>
            <DialogDescription>Access starts when they accept the invitation. The link expires in 7 days.</DialogDescription>
          </DialogHeader>
          <fieldset disabled={invite.isPending} className="my-4 min-w-0 space-y-3">
            <FieldStack><Label htmlFor="inv-name">Name</Label><Input id="inv-name" required maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} data-testid="input-invite-name" /></FieldStack>
            <FieldStack><Label htmlFor="inv-email">Email</Label><Input id="inv-email" type="email" required maxLength={254} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} data-testid="input-invite-email" /></FieldStack>
            <FieldStack>
              <Label htmlFor="inv-role">Role</Label>
              <Select value={form.roleId} onValueChange={roleId => setForm({ ...form, roleId })}>
                <SelectTrigger id="inv-role" data-testid="select-invite-role"><SelectValue placeholder="Pick a role" /></SelectTrigger>
                <SelectContent>{roles.map(r => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
              </Select>
              <InvitePermissions role={role} />
            </FieldStack>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium">Sign-in method</legend>
              <RadioGroup aria-label="Sign-in method" value={authMethod} onValueChange={value => setAuthMethod(value as AuthMethod)}
                className={groupedRows + " gap-0"}>
                <Label htmlFor="inv-google" className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                  <RadioGroupItem value="google" id="inv-google" data-testid="invite-google" disabled={!googleEnabled} />
                  <span>Google<span className="mt-1 block text-xs font-normal text-ink-muted">{googleEnabled ? 'Use the Google account matching this email.' : 'Google sign-in is unavailable.'}</span></span>
                </Label>
                <Label htmlFor="inv-password" className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                  <RadioGroupItem value="password" id="inv-password" data-testid="invite-password" />
                  <span>Email and password<span className="mt-1 block text-xs font-normal text-ink-muted">They create a password for this email.</span></span>
                </Label>
              </RadioGroup>
            </fieldset>
            <Label htmlFor="inv-send" className="flex min-h-9 cursor-pointer items-center gap-3">
              <Checkbox id="inv-send" data-testid="checkbox-send-invite" checked={sendEmail} onCheckedChange={checked => setSendEmail(checked === true)} />
              Send invitation by email
            </Label>
            {invite.error && <p className="text-sm text-destructive" role="alert">{invite.error instanceof ApiError ? invite.error.message : 'Could not confirm the invitation. Check Users before retrying.'}</p>}
          </fieldset>
          <DialogFooter>
            <Button type="submit" disabled={!canInvite} data-testid="button-send-invite">
              {invite.isPending ? 'Creating invitation…' : sendEmail ? 'Send invitation' : 'Create invite link'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({ link, onClose }: { link: (LinkResult & { name: string }) | null; onClose: () => void }) {
  const { toast } = useToast();
  const reset = link?.purpose === 'reset';
  const notSent = link?.delivery === 'held' || link?.delivery === 'failed';
  async function copy() {
    if (!link?.link) return;
    try {
      await navigator.clipboard.writeText(link.link);
      toast({ title: 'Copied' });
    } catch {
      toast({ title: 'Select the link to copy it manually.', variant: 'destructive' });
    }
  }
  return (
    <Dialog open={!!link} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{reset ? 'Password reset link' : 'Invite link'} for {link?.name}</DialogTitle>
          <DialogDescription>Share this private link only with {link?.name}. It works once and expires in {reset ? '1 day' : '7 days'}.</DialogDescription>
        </DialogHeader>
        {notSent && <p role="alert" className="text-sm text-warn" data-testid="invite-delivery-status">{link?.deliveryMessage || 'Email was not sent. Share the link manually.'}</p>}
        {link?.link && (
          <div className="flex min-w-0 gap-2">
            <Input aria-label={reset ? 'Password reset link' : 'Invite link'} readOnly value={link.link} onFocus={e => e.target.select()} data-testid="input-invite-link" />
            <Button variant="outline" size="icon" className="shrink-0" aria-label="Copy" onClick={copy}><Copy /></Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function OverridesDialog({ user, role, onClose }: { user: AdminUser; role?: AdminRole; onClose: () => void }) {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const matchingApps = MODULES.filter(m => m.name.toLowerCase().includes(search.trim().toLowerCase()));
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
      <DialogContent viewport="small" className="overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Custom access for {user.name}</DialogTitle>
          <DialogDescription>“Same as role” follows the {role?.name ?? 'role'} settings. Anything else overrides it for this person only.</DialogDescription>
        </DialogHeader>
        {role?.isAdmin ? (
          <p className="text-sm text-muted-foreground">Admins always have full access.</p>
        ) : (
          <LayoutStack space="related" className="min-h-0">
            <SearchField label="Filter apps" placeholder="Find an app" value={search} onChange={e => setSearch(e.target.value)} />
            <p className="text-xs text-muted-foreground">{Object.values(draft).filter(v => v !== 'role').length} individual overrides</p>
            <div className="max-h-[45dvh] space-y-1.5 overflow-y-auto overscroll-contain px-1 py-1 sm:space-y-2">
              {!matchingApps.length && <p role="status" className="text-small text-ink-muted">No matching apps.</p>}
              {matchingApps.map((m) => {
                const selected = draft[m.key];
                const inherited = LEVEL_NAMES[role?.permissions[m.key] ?? 'none'];
                const roleOption = `Same as role (${inherited})`;
                return (
                  <LayoutRow key={m.key} wrap={false} className="justify-between">
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{m.name}</span>
                    <Select value={selected} onValueChange={(v) => setDraft({ ...draft, [m.key]: v as AccessLevel | 'role' })}>
                      <SelectTrigger
                        aria-label={`${m.name} access`}
                        aria-description={selected === 'role' ? roleOption : LEVEL_NAMES[selected]}
                        className="w-40 max-w-[65%] shrink-0"
                        data-testid={`select-override-${m.key}`}
                      >
                        <SelectValue>{selected === 'role' ? `Role · ${inherited}` : LEVEL_NAMES[selected]}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="role">{roleOption}</SelectItem>
                        {ACCESS_LEVELS.map((l) => <SelectItem key={l} value={l}>{LEVEL_NAMES[l]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </LayoutRow>
                );
              })}
            </div>
          </LayoutStack>
        )}
        <DialogFooter><Button onClick={save} disabled={role?.isAdmin} data-testid="button-save-overrides">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

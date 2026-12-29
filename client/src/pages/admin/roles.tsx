import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { FieldStack } from '@/components/ui/field-stack';
import { LoadError } from '@/components/load-error';
import { useIsMobile } from '@/hooks/use-mobile';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, post, put } from '@/lib/api';
import { ACCESS_LEVELS, MODULES, type AccessLevel } from '@shared/modules';
import { PageHeader } from '../main';
import { RoleSummary, type AdminRole } from './users';
import { AdminNav } from './nav';

const LEVEL_NAMES: Record<AccessLevel, string> = { none: 'No access', view: 'View', edit: 'Edit', manage: 'Manage' };

export function RolesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: roles = [], error, refetch } = useQuery<AdminRole[]>({ queryKey: ['/api/admin/roles'] });
  const phone = useIsMobile();
  const [selectedId, selectRole] = useState('');
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0];
  const columns = phone && selected ? [selected] : roles;
  const [creating, setCreating] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/admin/roles'] });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Something went wrong.', variant: 'destructive' });

  async function setLevel(role: AdminRole, module: string, level: AccessLevel) {
    try {
      await put(`/api/admin/roles/${role.id}/permissions`, { [module]: level });
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  async function remove(role: AdminRole) {
    if (!confirm(`Delete the ${role.name} role?`)) return;
    try {
      await del(`/api/admin/roles/${role.id}`);
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  if (error && !roles.length) return <><AdminNav /><LoadError label="roles" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Roles"
        description="What each role can open. View = look only, Edit = change records, Manage = module settings. Changes apply right away."
        actions={<Button onClick={() => setCreating(true)} data-testid="button-new-role"><Plus /> New role</Button>}
      />
      {phone && selected && (
        <LayoutRow wrap={false} space="group" className="sticky top-[var(--shell-header-height)] z-10 bg-background py-2">
          <Label htmlFor="role-filter">Role</Label>
          <Select value={selected.id} onValueChange={selectRole}>
            <SelectTrigger id="role-filter" className="min-w-0 flex-1" data-testid="role-filter"><SelectValue /></SelectTrigger>
            <SelectContent>{roles.map((role) => <SelectItem key={role.id} value={role.id}>{role.name}</SelectItem>)}</SelectContent>
          </Select>
        </LayoutRow>
      )}
      <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div className="@container px-2 py-1 md:[&>div]:scroll-ps-40">
          <Table aria-label="App access by role" className="max-md:table-fixed max-md:[&_td]:whitespace-normal max-md:[&_th]:whitespace-normal max-md:[overflow-wrap:anywhere]">
            <TableHeader>
              <TableRow>
                <TableHead className="md:sticky md:start-0 md:z-10 md:min-w-40 md:bg-surface">Module</TableHead>
                {columns.map((r) => (
                  <TableHead key={r.id} className="w-[max(46%,8.75rem)] md:w-auto md:min-w-32 md:@md:@max-xl:min-w-[calc(50cqw-var(--spacing)*20)]">
                    <LayoutRow wrap={false} space="tight" className="justify-between">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">
                        <span className="font-semibold text-ink">{r.name}</span>
                        <span className="font-normal text-ink-muted">{r.userCount} {r.userCount === 1 ? 'person' : 'people'}</span>
                      </div>
                      {!r.isBuiltIn && (
                        <Button variant="ghost" size="sm" iconOnly="always" aria-label={`Delete ${r.name}`} onClick={() => remove(r)}><Trash2 className="size-3.5" /></Button>
                      )}
                    </LayoutRow>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {MODULES.map((m) => (
                <TableRow key={m.key}>
                  <TableCell className="font-medium md:sticky md:start-0 md:z-10 md:bg-surface">{m.name}</TableCell>
                  {columns.map((r) => (
                    <TableCell key={r.id}>
                      {r.isAdmin ? (
                        <span className="text-sm text-muted-foreground">Manage</span>
                      ) : (
                        <Select value={r.permissions[m.key] ?? 'none'} onValueChange={(v) => setLevel(r, m.key, v as AccessLevel)}>
                          <SelectTrigger aria-label={`${r.name}, ${m.name} access`} density="compact" inset="compact" className="w-full min-w-0 md:w-32" data-testid={`select-perm-${r.key}-${m.key}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{ACCESS_LEVELS.map((l) => <SelectItem key={l} value={l}>{LEVEL_NAMES[l]}</SelectItem>)}</SelectContent>
                        </Select>
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <NewRoleDialog open={creating} onOpenChange={setCreating} roles={roles} onCreated={refresh} />
    </div>
    </>
  );
}

function NewRoleDialog({ open, onOpenChange, roles, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; roles: AdminRole[]; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState<string>('none');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await post('/api/admin/roles', { name, copyFromRoleId: copyFrom === 'none' ? undefined : copyFrom });
      setName('');
      onOpenChange(false);
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the role.');
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>New role</DialogTitle>
            <DialogDescription>Start with no access or copy the permissions of an existing role.</DialogDescription>
          </DialogHeader>
          <LayoutStack className="my-4">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <FieldStack><Label htmlFor="role-name">Name</Label><Input id="role-name" required value={name} onChange={(e) => setName(e.target.value)} data-testid="input-role-name" /></FieldStack>
            <FieldStack>
              <Label htmlFor="copy-access">Copy access from</Label>
              <Select value={copyFrom} onValueChange={setCopyFrom}>
                <SelectTrigger id="copy-access"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Start with no access</SelectItem>
                  {roles.filter((r) => !r.isAdmin).map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <RoleSummary role={roles.find(r => r.id === copyFrom)} />
              {copyFrom !== 'none' && (
                <p className="text-xs text-muted-foreground">Copies this role’s module permissions. Individual user overrides stay with those users.</p>
              )}
            </FieldStack>
          </LayoutStack>
          <DialogFooter><Button type="submit" data-testid="button-create-role">Create role</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

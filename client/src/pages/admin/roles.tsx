import { LoadError } from '@/components/load-error';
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
import type { AdminRole } from './users';
import { AdminNav } from './nav';

const LEVEL_NAMES: Record<AccessLevel, string> = { none: '—', view: 'View', edit: 'Edit', manage: 'Manage' };

export function RolesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: roles = [], error, refetch } = useQuery<AdminRole[]>({ queryKey: ['/api/admin/roles'] });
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
      <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div className="px-4 py-3 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-40">Module</TableHead>
                {roles.map((r) => (
                  <TableHead key={r.id} className="min-w-32">
                    <div className="flex items-center gap-1">
                      <span>{r.name}</span>
                      {!r.isBuiltIn && (
                        <Button variant="ghost" size="icon" className="size-6" aria-label={`Delete ${r.name}`} onClick={() => remove(r)}><Trash2 className="size-3.5" /></Button>
                      )}
                    </div>
                    <div className="text-xs font-normal text-muted-foreground">{r.userCount} {r.userCount === 1 ? 'person' : 'people'}</div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {MODULES.map((m) => (
                <TableRow key={m.key}>
                  <TableCell className="font-medium">{m.name}</TableCell>
                  {roles.map((r) => (
                    <TableCell key={r.id}>
                      {r.isAdmin ? (
                        <span className="text-sm text-muted-foreground">Manage</span>
                      ) : (
                        <Select value={r.permissions[m.key] ?? 'none'} onValueChange={(v) => setLevel(r, m.key, v as AccessLevel)}>
                          <SelectTrigger className="h-8 w-28" data-testid={`select-perm-${r.key}-${m.key}`}><SelectValue /></SelectTrigger>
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
            <DialogDescription>Start empty or copy another role, then adjust the grid.</DialogDescription>
          </DialogHeader>
          <div className="my-4 space-y-3">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="space-y-1.5"><Label htmlFor="role-name">Name</Label><Input id="role-name" required value={name} onChange={(e) => setName(e.target.value)} data-testid="input-role-name" /></div>
            <div className="space-y-1.5">
              <Label>Copy access from</Label>
              <Select value={copyFrom} onValueChange={setCopyFrom}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Start with no access</SelectItem>
                  {roles.filter((r) => !r.isAdmin).map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-create-role">Create role</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

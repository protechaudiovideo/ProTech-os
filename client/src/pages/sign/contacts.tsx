import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListContacts, getListContactsQueryKey, useSaveContact, useDeleteContact, ContactInputRole, type Contact, type ContactInputRole as Role } from "@/pages/sign/lib/api";
import { Loader2, Pencil, Plus, Search, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { EmptyState, ErrorState, PageHeader } from "@/pages/sign/components/states";
import { useToast } from "@/hooks/use-toast";
import { errorMessage } from "@/pages/sign/lib/helpers";

type Form = { id?: string; name: string; email: string; role: Role; company: string };
const blank: Form = { name: "", email: "", role: "Client", company: "" };

export default function Contacts() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useListContacts({ query: { queryKey: getListContactsQueryKey() } });
  const save = useSaveContact();
  const del = useDeleteContact();
  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Contact | null>(null);
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const s = search.toLowerCase().trim();
    return (q.data ?? []).filter((c) => !s || [c.name, c.email, c.company ?? "", c.role].some((v) => v.toLowerCase().includes(s))).sort((a, b) => a.name.localeCompare(b.name));
  }, [q.data, search]);

  const emailOk = form ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) : false;
  const submit = () => {
    if (!form) return;
    setErr(null);
    save.mutate({ data: { ...(form.id ? { id: form.id } : {}), name: form.name.trim(), email: form.email.trim(), role: form.role, company: form.company.trim() || undefined } }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getListContactsQueryKey() }); toast({ title: form.id ? "Contact updated" : "Contact added" }); setForm(null); },
      onError: (e) => setErr(errorMessage(e)),
    });
  };
  const onDelete = () => {
    if (!toDelete) return;
    del.mutate({ id: toDelete.id }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getListContactsQueryKey() }); toast({ title: "Contact removed" }); setToDelete(null); },
      onError: (e) => toast({ title: "Couldn't remove contact", description: errorMessage(e), variant: "destructive" }),
    });
  };

  return (
    <div>
      <PageHeader eyebrow="Contacts" title="People you send to" description="Clients, employees and subcontractors — pick them when adding recipients."
        actions={<Button onClick={() => { setErr(null); setForm(blank); }} data-testid="button-add-contact"><Plus className="mr-2 h-4 w-4" />Add contact</Button>} />
      {(q.data?.length ?? 0) > 0 && (
        <div className="relative mb-6 max-w-md">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search contacts" className="h-11 bg-card pl-9" data-testid="input-search-contacts" />
        </div>
      )}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !q.data?.length ? (
        <EmptyState icon={<Users className="h-5 w-5" />} title="No contacts saved" description="Save the people you work with so sending takes seconds."
          action={<Button onClick={() => setForm(blank)}>Add your first contact</Button>} />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {rows.map((c) => (
            <li key={c.id} className="flex items-center gap-4 px-5 py-4" data-testid={`row-contact-${c.id}`}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-sm font-medium text-primary">
                {c.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.name}{c.company && <span className="font-normal text-muted-foreground"> · {c.company}</span>}</div>
                <div className="truncate text-sm text-muted-foreground">{c.email}</div>
              </div>
              <span className="hidden rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground sm:inline">{c.role}</span>
              <Button size="icon" variant="ghost" aria-label="Edit" onClick={() => { setErr(null); setForm({ id: c.id, name: c.name, email: c.email, role: c.role, company: c.company ?? "" }); }} data-testid={`button-edit-contact-${c.id}`}><Pencil className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" aria-label="Delete" onClick={() => setToDelete(c)} data-testid={`button-delete-contact-${c.id}`}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
          {!rows.length && <li className="px-5 py-8 text-center text-sm text-muted-foreground">No contacts match "{search}".</li>}
        </ul>
      )}

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{form?.id ? "Edit contact" : "Add contact"}</DialogTitle><DialogDescription>Used to fill recipient details quickly.</DialogDescription></DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="space-y-2"><Label htmlFor="c-name">Full name</Label><Input id="c-name" value={form.name} maxLength={150} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="input-contact-name" /></div>
              <div className="space-y-2"><Label htmlFor="c-email">Email</Label><Input id="c-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="input-contact-email" /></div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2"><Label>Role</Label>
                  <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as Role })}>
                    <SelectTrigger data-testid="select-contact-role"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.values(ContactInputRole).map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-2"><Label htmlFor="c-co">Company</Label><Input id="c-co" value={form.company} maxLength={150} onChange={(e) => setForm({ ...form, company: e.target.value })} data-testid="input-contact-company" /></div>
              </div>
              {err && <p className="text-sm text-destructive">{err}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button onClick={submit} disabled={!form?.name.trim() || !emailOk || save.isPending} data-testid="button-save-contact">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Remove {toDelete?.name}?</AlertDialogTitle><AlertDialogDescription>Existing documents keep their recipient details.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); onDelete(); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-confirm-delete-contact">Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

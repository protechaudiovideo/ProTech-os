import { groupedRows } from '@/components/ui/collection-styles';
import { PageTools } from '@/shell/PageTools';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListContacts, getListContactsQueryKey, useSaveContact, useDeleteContact, ContactInputRole, type Contact, type ContactInputRole as Role } from "@/pages/sign/lib/api";
import { Loader2, Plus, Search, Trash2, Users } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FieldStack } from "@/components/ui/field-stack";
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
  // Keep the draft intact while Radix plays the exit. Clearing it on the
  // closing tap collapses the dialog and shifts the remaining buttons.
  const [form, setForm] = useState<Form>(blank);
  const [formOpen, setFormOpen] = useState(false);
  const dialogTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Contact | null>(null);
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const s = search.toLowerCase().trim();
    return (q.data ?? []).filter((c) => !s || [c.name, c.email, c.company ?? "", c.role].some((v) => v.toLowerCase().includes(s))).sort((a, b) => compareNames(a.name, b.name));
  }, [q.data, search]);

  const openForm = (button: HTMLButtonElement, draft: Form) => {
    opener.current = button;
    setErr(null);
    setForm(draft);
    setFormOpen(true);
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());
  const submit = () => {
    if (!formOpen) return;
    setErr(null);
    save.mutate({ data: { ...(form.id ? { id: form.id } : {}), name: form.name.trim(), email: form.email.trim(), role: form.role, company: form.company.trim() || undefined } }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getListContactsQueryKey() }); toast({ title: form.id ? "Contact updated" : "Contact added" }); setFormOpen(false); },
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
      <PageHeader title="Contacts" description="Clients, employees and subcontractors — pick them when adding recipients." />
      {(q.data?.length ?? 0) > 0 && (
        <PageTools
          search={
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-3 z-10 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search contacts" placeholder="Search contacts" className="pl-9" data-testid="input-search-contacts" />
            </div>
          }
          action={<Button size="sm" onClick={(e) => openForm(e.currentTarget, blank)} aria-label="Add contact" data-testid="button-add-contact"><Plus /><span>Add<span className="hidden md:inline"> contact</span></span></Button>}
        />
      )}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !q.data?.length ? (
        <EmptyState icon={<Users className="h-5 w-5" />} title="No contacts saved" description="Save the people you work with so sending takes seconds."
          action={<Button onClick={(e) => openForm(e.currentTarget, blank)} data-testid="button-add-contact">Add contact</Button>} />
      ) : (
        <AlphabetIndex names={rows.map(c => c.name)}>
        <ul className={groupedRows}>
          {rows.map((c, i) => (
            <li data-alpha-index={i} key={c.id} className="flex items-center gap-2.5 py-2 pl-3 pr-1.5" data-testid={`row-contact-${c.id}`}>
              <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunk text-xs font-medium text-ink-muted">
                {c.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="break-words text-[14px] font-medium leading-[19px] text-ink">{c.name}{c.company && <span className="font-normal text-ink-muted"> · {c.company}</span>}</div>
                <div className="truncate text-xs text-ink-muted">{c.email}</div>
              </div>
              <Badge variant="secondary" className="hidden sm:inline-flex">{c.role}</Badge>
              <Button size="icon" variant="ghost" className="size-8 text-ink-muted" aria-label="Edit" onClick={(e) => openForm(e.currentTarget, { id: c.id, name: c.name, email: c.email, role: c.role, company: c.company ?? "" })} data-testid={`button-edit-contact-${c.id}`}><EditIcon /></Button>
              <Button size="icon" variant="ghost" className="size-8 text-ink-muted" aria-label="Delete" onClick={() => setToDelete(c)} data-testid={`button-delete-contact-${c.id}`}><Trash2 /></Button>
            </li>
          ))}
          {!rows.length && <li className="px-4 py-6 text-center text-small text-ink-muted">No contacts match "{search}".</li>}
        </ul>
        </AlphabetIndex>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent onOpenAutoFocus={(event) => {
          // Keep the phone keyboard from resizing the viewport during entry.
          if (window.matchMedia("(pointer: coarse)").matches && dialogTitle.current) {
            event.preventDefault();
            dialogTitle.current.focus({ preventScroll: true });
          }
        }} onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus({ preventScroll: true });
        }}>
          <DialogHeader><DialogTitle ref={dialogTitle} tabIndex={-1} className="outline-none">{form.id ? "Edit contact" : "Add contact"}</DialogTitle><DialogDescription>Used to fill recipient details quickly.</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <FieldStack><Label htmlFor="c-name">Full name</Label><Input id="c-name" value={form.name} maxLength={150} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="input-contact-name" /></FieldStack>
            <FieldStack><Label htmlFor="c-email">Email</Label><Input id="c-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="input-contact-email" /></FieldStack>
            <div className="grid sm:grid-cols-2 gap-3">
              <FieldStack><Label htmlFor="c-role">Role</Label>
                <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as Role })}>
                  <SelectTrigger id="c-role" aria-label="Role" data-testid="select-contact-role"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.values(ContactInputRole).map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                </Select>
              </FieldStack>
              <FieldStack><Label htmlFor="c-co">Company</Label><Input id="c-co" value={form.company} maxLength={150} onChange={(e) => setForm({ ...form, company: e.target.value })} data-testid="input-contact-company" /></FieldStack>
            </div>
            {err && <p className="text-sm text-destructive">{err}</p>}
          </div>
          <DialogFooter className="py-2">
            <Button variant="outline" onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button onClick={submit} disabled={!form.name.trim() || !emailOk || save.isPending} data-testid="button-save-contact">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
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

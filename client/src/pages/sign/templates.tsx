import { groupedRows } from '@/components/ui/collection-styles';
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListTemplates, getListTemplatesQueryKey, useListDocuments, getListDocumentsQueryKey,
  useCreateTemplate, useUseTemplate, useDeleteTemplate, getGetDashboardQueryKey,
} from "@/pages/sign/lib/api";
import { LayoutTemplate, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { EmptyState, ErrorState, PageHeader } from "@/pages/sign/components/states";
import { useToast } from "@/hooks/use-toast";
import { errorMessage, fmtDate } from "@/pages/sign/lib/helpers";

export function SaveTemplateDialog({ open, onOpenChange, documentId, defaultName }: { open: boolean; onOpenChange: (o: boolean) => void; documentId?: string; defaultName?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const docs = useListDocuments({ query: { queryKey: getListDocumentsQueryKey(), enabled: open && !documentId } });
  const [docId, setDocId] = useState("");
  const [name, setName] = useState(defaultName ?? "");
  const [category, setCategory] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const create = useCreateTemplate();
  const target = documentId ?? docId;
  const prepared = (docs.data ?? []).filter((d) => !d.portalManaged && d.fields.length > 0);

  const ready = !!documentId || prepared.some(d => d.id === docId);
  const submit = () => {
    setErr(null);
    create.mutate({ data: { documentId: target, name: name.trim(), category: category.trim() } }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: getListTemplatesQueryKey() });
        toast({ title: "Template saved", description: `"${name.trim()}" is ready to reuse.` });
        onOpenChange(false); setName(""); setCategory(""); setDocId("");
      },
      onError: (e) => setErr(errorMessage(e)),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save as template</DialogTitle>
          <DialogDescription>Keeps the file, signer roles and field placement. Names and emails are filled in each time you use it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {!documentId && (docs.error ? <ErrorState error={docs.error} onRetry={() => docs.refetch()} /> :
          docs.isPending ? <p role="status">Checking prepared documents…</p> :
          !prepared.length ? (
            <div className="space-y-3">
              <p>Add at least one field to a document before saving a template.</p>
              <Button asChild><Link href="/sign/documents/new">Prepare a document</Link></Button>
            </div>
          ) : (
            <FieldStack>
              <Label htmlFor="tpl-document">Prepared document</Label>
              <Select value={docId} onValueChange={(v) => { setDocId(v); const d = prepared.find((x) => x.id === v); if (d && !name) setName(d.title); }}>
                <SelectTrigger id="tpl-document" data-testid="select-template-document"><SelectValue placeholder={docs.isLoading ? "Loading…" : prepared.length ? "Choose a document" : "No documents with fields yet"} /></SelectTrigger>
                <SelectContent>{prepared.map((d) => <SelectItem key={d.id} value={d.id}>{d.title}</SelectItem>)}</SelectContent>
              </Select>
            </FieldStack>
          ))}
          {ready && <>
          <FieldStack><Label htmlFor="tpl-name">Template name</Label><Input id="tpl-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="input-template-name" /></FieldStack>
          <FieldStack><Label htmlFor="tpl-cat">Category</Label><Input id="tpl-cat" value={category} maxLength={100} placeholder="e.g. Installs, Crew, Subcontract" onChange={(e) => setCategory(e.target.value)} data-testid="input-template-category" /></FieldStack>
          </>}
          {err && <p className="text-sm text-destructive">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {ready && <Button onClick={submit} disabled={!target || !name.trim() || create.isPending} data-testid="button-save-template">
            {create.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save template
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function Templates() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const q = useListTemplates({ query: { queryKey: getListTemplatesQueryKey() } });
  const use = useUseTemplate();
  const del = useDeleteTemplate();
  const [createOpen, setCreateOpen] = useState(false);
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);

  const onUse = (id: string) => use.mutate({ id }, {
    onSuccess: (doc) => {
      qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
      setLocation(`/sign/documents/${doc.id}`);
    },
    onError: (e) => toast({ title: "Couldn't use template", description: errorMessage(e), variant: "destructive" }),
  });

  const onDelete = () => {
    if (!toDelete) return;
    del.mutate({ id: toDelete.id }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getListTemplatesQueryKey() }); toast({ title: "Template deleted" }); setToDelete(null); },
      onError: (e) => toast({ title: "Couldn't delete", description: errorMessage(e), variant: "destructive" }),
    });
  };

  const groups = (q.data ?? []).reduce<Record<string, typeof q.data>>((acc, t) => {
    const k = t.category || "Uncategorized"; (acc[k] ??= []).push(t); return acc;
  }, {});

  return (
    <div>
      <PageHeader title="Templates" description="Start a new document with fields already in place."
        actions={q.data?.length ? <Button size="sm" onClick={() => setCreateOpen(true)} data-testid="button-new-template" aria-label="Create from document"><Plus /><span>Create<span className="hidden md:inline"> from document</span></span></Button> : null} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : !q.data?.length ? (
        <EmptyState icon={<LayoutTemplate className="h-5 w-5" />} title="No templates yet" description="Prepare a document once — fields, roles and order — then save it here."
          action={<Button data-testid="button-new-template" onClick={() => setCreateOpen(true)}>Create from document</Button>} />
      ) : (
        <div className="space-y-5">
          {Object.entries(groups).map(([cat, list]) => (
            <section key={cat}>
              <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">{cat}</h2>
              <div className={groupedRows}>
                {list!.map((t) => (
                  <div key={t.id} className="flex items-center gap-2 py-2 pl-3.5 pr-1.5" data-testid={`card-template-${t.id}`}>
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-[14px] font-medium leading-[19px] text-ink">{t.name}</div>
                      <div className="mt-0.5 text-xs text-ink-muted">{t.roleCount} {t.roleCount === 1 ? "signer" : "signers"} · {t.fieldCount} fields · {fmtDate(t.createdAt)}</div>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => onUse(t.id)} disabled={use.isPending} data-testid={`button-use-template-${t.id}`}>
                      {use.isPending && use.variables?.id === t.id && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Use
                    </Button>
                    <Button size="icon" variant="ghost" className="size-8 text-ink-muted" onClick={() => setToDelete({ id: t.id, name: t.name })} data-testid={`button-delete-template-${t.id}`} aria-label="Delete template"><Trash2 /></Button>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      <SaveTemplateDialog open={createOpen} onOpenChange={setCreateOpen} />
      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{toDelete?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>Documents already created from it are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); onDelete(); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-confirm-delete-template">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

import { useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetDocument, getGetDocumentQueryKey, useGetDocumentAudit, getGetDocumentAuditQueryKey,
  useDocumentAction, useDeleteDocument, getListDocumentsQueryKey, getGetDashboardQueryKey,
  type DocumentActionInputAction, type Document,
} from "@/pages/sign/lib/api";
import { ArrowLeft, BadgeCheck, Ban, Bell, Copy, Download, FileCheck2, Files, Link2, Loader2, MoreHorizontal, Trash2, LayoutTemplate } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ErrorState } from "@/pages/sign/components/states";
import { StatusBadge } from "@/pages/sign/components/status-badge";
import { PdfPages } from "@/pages/sign/components/pdf-pages";
import { FieldEditor } from "@/pages/sign/components/field-editor";
import { EmailEvents } from "@/pages/sign/components/email-events";
import { SaveTemplateDialog } from "@/pages/sign/templates";
import { useToast } from "@/hooks/use-toast";
import { FIELD_LABELS, colorFor, errorMessage, errorStatus, fmtAgo, fmtDate } from "@/pages/sign/lib/helpers";

const ACTIVE = ["Sent", "Viewed", "Partially Signed"];

export default function DocumentDetail() {
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const q = useGetDocument(id, { query: { queryKey: getGetDocumentQueryKey(id), enabled: !!id, refetchInterval: (query) => (query.state.data && query.state.data.status !== "Draft" ? 15000 : false) } });

  if (q.isLoading) return <div className="space-y-6"><Skeleton className="h-10 w-80" /><Skeleton className="h-24" /><Skeleton className="h-[600px]" /></div>;
  if (q.error || !q.data) {
    return (
      <div>
        <Link href="/sign/documents" className="mb-6 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Documents</Link>
        <ErrorState error={q.error} title={errorStatus(q.error) === 404 ? "This document doesn't exist." : "We couldn't load this document."} onRetry={() => q.refetch()} />
      </div>
    );
  }
  return q.data.status === "Draft" ? <FieldEditor doc={q.data} /> : <DocumentView doc={q.data} />;
}

function DocumentView({ doc }: { doc: Document }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const audit = useGetDocumentAudit(doc.id, { query: { queryKey: getGetDocumentAuditQueryKey(doc.id), refetchInterval: 20000 } });
  const action = useDocumentAction();
  const del = useDeleteDocument();
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [confirm, setConfirm] = useState<null | "void" | "delete">(null);
  const [tplOpen, setTplOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = ACTIVE.includes(doc.status);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: getGetDocumentQueryKey(doc.id) });
    qc.invalidateQueries({ queryKey: getGetDocumentAuditQueryKey(doc.id) });
    qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() });
    qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
  };

  const run = (a: DocumentActionInputAction, recipientId?: string, recipientName?: string) => {
    setError(null);
    action.mutate({ id: doc.id, data: { action: a, recipientId } }, {
      onSuccess: (r) => {
        invalidate();
        if (a === "duplicate" && r.documentId) { toast({ title: "Copy created", description: "Opened as a new draft." }); setLocation(`/sign/documents/${r.documentId}`); return; }
        if (a === "link" && r.url) { setLink({ name: recipientName ?? "recipient", url: r.url }); return; }
        if (a === "verify") { toast({ title: r.completed === false ? "Verification issue" : "Integrity verified", description: r.message, variant: r.completed === false ? "destructive" : "default" }); return; }
        toast({ title: r.message });
        setConfirm(null);
      },
      onError: (e) => { setError(errorMessage(e)); setConfirm(null); },
    });
  };

  const onDelete = () => del.mutate({ id: doc.id }, {
    onSuccess: () => { qc.removeQueries({ queryKey: getGetDocumentQueryKey(doc.id) }); qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() }); qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() }); toast({ title: "Document deleted" }); setLocation("/sign/documents"); },
    onError: (e) => { setError(errorMessage(e)); setConfirm(null); },
  });

  const pending = (a: string, rid?: string) => action.isPending && action.variables?.data.action === a && action.variables?.data.recipientId === rid;
  const sorted = [...doc.recipients].sort((a, b) => a.order - b.order);

  return (
    <div>
      <Link href="/sign/documents" className="mb-3 inline-flex items-center gap-1 text-small font-medium text-brand" data-testid="link-back"><ArrowLeft className="h-4 w-4" />Documents</Link>
      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={doc.status} portalManaged={doc.portalManaged} />{doc.expiresAt && active && <span className="text-xs text-muted-foreground">Expires {fmtDate(doc.expiresAt)}</span>}</div>
          <h1 className="mt-1.5 text-title text-ink [overflow-wrap:anywhere]" data-testid="text-document-title">{doc.title}</h1>
          <p className="mt-1 text-small text-ink-muted">{doc.portalManaged ? "Opened for signing" : "Sent"} {fmtDate(doc.sentAt)} · {doc.pageCount} {doc.pageCount === 1 ? "page" : "pages"}{doc.completedAt && ` · Completed ${fmtDate(doc.completedAt)}`}</p>
          {doc.portalManaged && <p className="mt-2 max-w-prose text-small text-ink-muted">Use the original proposal or change order to share this document. Sign keeps the signature record here.</p>}
        </div>
        {/* Buttons stay on one line: ProTech's title font is wider than Sign's and the title may wrap (side-by-side check). */}
        <div className="flex flex-wrap gap-1.5 md:shrink-0 md:flex-nowrap">
          {active && !doc.portalManaged && <Button variant="outline" size="sm" onClick={() => run("remind")} disabled={action.isPending} data-testid="button-remind">{pending("remind") ? <Loader2 className="animate-spin" /> : <Bell />}{sorted.filter(r => !r.signedAt).length > 1 ? "Remind all" : "Remind"}</Button>}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="sm" data-testid="button-downloads"><Download />Download</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild><a href={doc.pdfUrl} target="_blank" rel="noreferrer" data-testid="link-download-pdf">{doc.status === "Completed" ? "Signed PDF" : "Current PDF · signing incomplete"}</a></DropdownMenuItem>
              <DropdownMenuItem asChild><a href={doc.originalUrl ?? `/api/sign/documents/${doc.id}/pdf?version=original`} target="_blank" rel="noreferrer" data-testid="link-download-original">Original file</a></DropdownMenuItem>
              {doc.certificateUrl && <DropdownMenuItem asChild><a href={doc.certificateUrl} target="_blank" rel="noreferrer" data-testid="link-download-certificate">Completion certificate</a></DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          {(!doc.portalManaged || doc.status === "Completed") && <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="max-sm:min-h-10" aria-label="More actions" data-testid="button-more"><MoreHorizontal /><span className="hidden sm:inline">More</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {!doc.portalManaged && <DropdownMenuItem onClick={() => run("duplicate")} data-testid="menu-duplicate"><Files className="mr-2 h-4 w-4" />Duplicate as draft</DropdownMenuItem>}
              {!doc.portalManaged && <DropdownMenuItem onClick={() => setTplOpen(true)} data-testid="menu-template"><LayoutTemplate className="mr-2 h-4 w-4" />Save as template</DropdownMenuItem>}
              {doc.status === "Completed" && <DropdownMenuItem onClick={() => run("verify")} data-testid="menu-verify"><BadgeCheck className="mr-2 h-4 w-4" />Verify integrity</DropdownMenuItem>}
              {active && <DropdownMenuSeparator />}
              {active && <DropdownMenuItem onClick={() => setConfirm("void")} className="text-destructive" data-testid="menu-void"><Ban className="mr-2 h-4 w-4" />Void document</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </div>

      {error && <p className="mb-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-small text-destructive" data-testid="text-action-error">{error}</p>}

      <section className="mb-6">
        <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Recipients {doc.sequential && <span className="font-normal">· signing in order</span>}</h2>
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          {sorted.map((r) => {
            const idx = doc.recipients.findIndex((x) => x.id === r.id);
            const done = !!r.signedAt;
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 pl-3.5 pr-2" data-testid={`row-recipient-${r.id}`}>
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-xs" style={{ background: colorFor(idx).bg, color: colorFor(idx).text }}>{doc.sequential ? r.order : idx + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="break-words text-[14px] font-medium leading-[19px]">{r.name} <span className="font-normal text-ink-muted">· {r.role}</span></div>
                  <div className="truncate text-xs text-ink-muted">{r.email}{r.requireCode && " · code required"}</div>
                </div>
                <div className="text-right">
                  <StatusBadge status={r.status ?? (done ? "Signed" : "Pending")} />
                  {r.signedAt && <div className="mt-1 font-mono text-[11px] text-muted-foreground">{fmtDate(r.signedAt, "MMM d, h:mm a")}</div>}
                </div>
                {active && !doc.portalManaged && !done && (
                  <div className="flex gap-1 max-sm:w-full max-sm:justify-end">
                    <Button size="sm" variant="ghost" aria-label={"Remind " + r.name} className="px-2 text-brand max-sm:h-11" onClick={() => run("remind", r.id)} disabled={action.isPending} data-testid={`button-remind-${r.id}`}>{pending("remind", r.id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bell className="h-3.5 w-3.5" />}<span className="ml-1.5">Remind</span></Button>
                    <Button size="sm" variant="ghost" aria-label={"New link for " + r.name} className="px-2 text-brand max-sm:h-11" onClick={() => run("link", r.id, r.name)} disabled={action.isPending} data-testid={`button-link-${r.id}`}>{pending("link", r.id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}<span className="ml-1.5">New link</span></Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {doc.finalHash && <p className="mt-3 flex items-center gap-2 break-all font-mono text-[11px] text-muted-foreground"><FileCheck2 className="h-3.5 w-3.5 shrink-0" />SHA-256 {doc.finalHash}</p>}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0">
          <PdfPages url={doc.pdfUrl} overlay={(page) => doc.status === "Completed" ? null : (
            <>
              {doc.fields.filter((f) => f.page === page).map((f) => {
                const c = colorFor(doc.recipients.findIndex((r) => r.id === f.recipientId));
                return (
                  <div key={f.id} className="absolute flex items-center overflow-hidden rounded-[3px] border px-1 text-[10px]" title={FIELD_LABELS[f.type]}
                    style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.width * 100}%`, height: `${f.height * 100}%`, background: c.bg, borderColor: c.border, color: c.text }}>
                    {f.value?.startsWith("data:image") ? <img src={f.value} alt="" className="h-full w-full object-contain" /> : <span className="truncate">{f.value === "true" ? "Checked" : f.value || FIELD_LABELS[f.type]}</span>}
                  </div>
                );
              })}
            </>
          )} />
        </div>
        <aside>
          <h2 className="mb-2 px-1 text-small font-semibold text-ink-muted">Audit history</h2>
          {audit.isLoading ? <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div> : audit.error ? <ErrorState error={audit.error} onRetry={() => audit.refetch()} /> : !audit.data?.length ? <p className="text-sm text-muted-foreground">No events recorded yet.</p> : (
            <ol className="relative ml-1 space-y-3.5 border-l border-line pl-4">
              {audit.data.map((a) => (
                <li key={a.id} className="relative" data-testid={`audit-${a.id}`}>
                  <span className="absolute -left-[20.5px] top-1.5 h-2 w-2 rounded-full bg-primary ring-4 ring-background" />
                  <div className="text-sm"><span className="font-medium">{a.actor}</span> <span className="text-muted-foreground">{a.action}</span></div>
                  {a.detail && <div className="text-xs text-muted-foreground">{a.detail}</div>}
                  <div className="font-mono text-[11px] text-muted-foreground" title={fmtDate(a.createdAt, "PPpp")}>{fmtAgo(a.createdAt)}</div>
                </li>
              ))}
            </ol>
          )}
          <h2 className="mb-1.5 mt-6 px-1 text-small font-semibold text-ink-muted">Email attempts</h2>
          <EmailEvents documentId={doc.id} limit={20} />
        </aside>
      </div>

      <Dialog open={!!link} onOpenChange={(o) => !o && setLink(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New signing link for {link?.name}</DialogTitle>
            <DialogDescription>Any link sent to this person before is now revoked and will no longer open. Share this one privately — anyone with it can sign as them.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2"><Input readOnly value={link?.url ?? ""} className="font-mono text-xs" onFocus={(e) => e.target.select()} data-testid="input-signing-link" />
            <Button onClick={() => { navigator.clipboard.writeText(link?.url ?? "").then(() => toast({ title: "Link copied" }), () => toast({ title: "Copy failed — select and copy manually", variant: "destructive" })); }} data-testid="button-copy-link"><Copy className="mr-2 h-4 w-4" />Copy</Button></div>
          <DialogFooter><Button variant="outline" onClick={() => setLink(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "void" ? "Void this document?" : "Delete this document?"}</AlertDialogTitle>
            <AlertDialogDescription><strong className="block [overflow-wrap:anywhere]">{doc.title}</strong>{confirm === "void" ? "All signing links stop working immediately and signers will be told it was cancelled. This can't be undone." : "The document, its files and its audit history will be permanently removed."}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={(e) => { e.preventDefault(); if (confirm === "void") run("void"); else onDelete(); }} data-testid="button-confirm-destructive">
              {(action.isPending || del.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{confirm === "void" ? "Void document" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SaveTemplateDialog open={tplOpen} onOpenChange={setTplOpen} documentId={doc.id} defaultName={doc.title} />
    </div>
  );
}

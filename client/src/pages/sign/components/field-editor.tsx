import { LayoutRow } from '@/components/ui/layout-stack';
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useDeleteDocument,
  useSaveDocument, useDocumentAction, useListContacts, getListContactsQueryKey,
  getGetDocumentQueryKey, getListDocumentsQueryKey, getGetDashboardQueryKey, getGetDocumentAuditQueryKey,
  RecipientRole, DocumentFieldType,
  type Document, type DraftInput, type DocumentField, type Recipient, type RecipientRole as Role, type DocumentFieldType as FType,
} from "@/pages/sign/lib/api";
import { Calendar, CheckSquare, Loader2, MousePointer2, PenLine, Plus, Send, Signature, Trash2, Type, UserRound, X, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { peerLabel, peerRow } from "@/components/ui/peer-row";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { PdfPages } from "@/pages/sign/components/pdf-pages";
import { useToast } from "@/hooks/use-toast";
import { FIELD_LABELS, FIELD_SIZES, clamp, colorFor, errorMessage, uuid } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";
import { IconButton, Segmented } from "@/components/ds";

const TOOL_ICONS: Record<FType, typeof Signature> = {
  signature: Signature, initials: PenLine, date: Calendar, text: Type, checkbox: CheckSquare, name: UserRound,
};

type Drag = { id: string; mode: "move" | "resize"; px: number; py: number; x: number; y: number; w: number; h: number; rw: number; rh: number };

function toDraft(d: Document): DraftInput {
  return {
    title: d.title,
    recipients: d.recipients.map((r) => ({ id: r.id, name: r.name, email: r.email, role: r.role, order: r.order, requireCode: !!r.requireCode })),
    fields: d.fields.map((f) => ({ ...f })),
    sequential: d.sequential,
    message: d.message ?? "",
    expirationDays: d.expirationDays,
  };
}

export function FieldEditor({ doc }: { doc: Document }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const contacts = useListContacts({ query: { queryKey: getListContactsQueryKey() } });
  const saveM = useSaveDocument();
  const actionM = useDocumentAction();

  const [draft, setDraft] = useState<DraftInput>(() => toDraft(doc));
  const [dirty, setDirty] = useState(false);
  const [activeRid, setActiveRid] = useState<string | null>(doc.recipients[0]?.id ?? null);
  const [tool, setTool] = useState<FType | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<"recipients" | "fields" | "message">(doc.recipients.length ? "fields" : "recipients");
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirmSend, setConfirmSend] = useState(false);
  const dragRef = useRef<Drag | null>(null);
  const initFor = useRef<string | null>(null);

  useEffect(() => {
    if (initFor.current !== doc.id) { initFor.current = doc.id; setDraft(toDraft(doc)); setDirty(false); }
  }, [doc]);

  const update = useCallback((fn: (d: DraftInput) => DraftInput) => { setDraft(fn); setDirty(true); }, []);
  const rIndex = (rid: string) => draft.recipients.findIndex((r) => r.id === rid);

  // recipients
  const addRecipient = (seed?: Partial<Recipient>) => {
    const id = uuid();
    update((d) => ({ ...d, recipients: [...d.recipients, { id, name: seed?.name ?? "", email: seed?.email ?? "", role: (seed?.role as Role) ?? "Client", order: d.recipients.length + 1, requireCode: false }] }));
    setActiveRid(id);
  };
  const patchRecipient = (id: string, p: Partial<Recipient>) => update((d) => ({ ...d, recipients: d.recipients.map((r) => r.id === id ? { ...r, ...p } : r) }));
  const removeRecipient = (id: string) => {
    update((d) => ({ ...d, recipients: d.recipients.filter((r) => r.id !== id), fields: d.fields.filter((f) => f.recipientId !== id) }));
    if (activeRid === id) setActiveRid(draft.recipients.find((r) => r.id !== id)?.id ?? null);
  };

  // fields
  const patchField = (id: string, p: Partial<DocumentField>) => update((d) => ({ ...d, fields: d.fields.map((f) => f.id === id ? { ...f, ...p } : f) }));
  const removeField = (id: string) => { update((d) => ({ ...d, fields: d.fields.filter((f) => f.id !== id) })); setSelected(null); };

  const placeField = (page: number, e: React.MouseEvent<HTMLDivElement>) => {
    if (!tool) { setSelected(null); return; }
    if (!activeRid) { toast({ title: "Add a recipient first", description: "Each field belongs to a signer." }); setPanel("recipients"); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const size = FIELD_SIZES[tool];
    const x = clamp((e.clientX - rect.left) / rect.width - size.w / 2, 0, 1 - size.w);
    const y = clamp((e.clientY - rect.top) / rect.height - size.h / 2, 0, 1 - size.h);
    const id = uuid();
    update((d) => ({ ...d, fields: [...d.fields, { id, recipientId: activeRid, type: tool, page, x, y, width: size.w, height: size.h, required: tool !== "checkbox", label: "" }] }));
    setSelected(id);
    setTool(null);
  };

  const onPointerDown = (e: React.PointerEvent, f: DocumentField, mode: Drag["mode"]) => {
    e.stopPropagation();
    const parent = (e.currentTarget as HTMLElement).closest("[data-overlay]") as HTMLElement;
    const rect = parent.getBoundingClientRect();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { id: f.id, mode, px: e.clientX, py: e.clientY, x: f.x, y: f.y, w: f.width, h: f.height, rw: rect.width, rh: rect.height };
    setSelected(f.id);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = (e.clientX - d.px) / d.rw, dy = (e.clientY - d.py) / d.rh;
    if (d.mode === "move") patchField(d.id, { x: clamp(d.x + dx, 0, 1 - d.w), y: clamp(d.y + dy, 0, 1 - d.h) });
    else patchField(d.id, { width: clamp(d.w + dx, 0.02, 1 - d.x), height: clamp(d.h + dy, 0.015, 1 - d.y) });
  };
  const onPointerUp = () => { dragRef.current = null; };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
      if ((e.key === "Delete" || e.key === "Backspace") && selected) removeField(selected);
      if (e.key === "Escape") { setTool(null); setSelected(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: getGetDocumentQueryKey(doc.id) });
    qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() });
    qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
    qc.invalidateQueries({ queryKey: getGetDocumentAuditQueryKey(doc.id) });
  };

  const payload = (): DraftInput => ({
    ...draft,
    title: draft.title.trim(),
    recipients: draft.recipients.map((r, i) => ({ ...r, name: r.name.trim(), email: r.email.trim(), order: draft.sequential ? clamp(Number(r.order) || i + 1, 1, 20) : 1 })),
    expirationDays: draft.expirationDays ? Number(draft.expirationDays) : undefined,
  });

  const save = async (quiet = false) => {
    setServerError(null);
    try {
      const saved = await saveM.mutateAsync({ id: doc.id, data: payload() });
      qc.setQueryData(getGetDocumentQueryKey(doc.id), saved);
      qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() });
      setDirty(false);
      if (!quiet) toast({ title: "Draft saved" });
      return true;
    } catch (e) { setServerError(errorMessage(e)); return false; }
  };

  const problems: string[] = [];
  if (!draft.title.trim()) problems.push("Add a document title.");
  if (!draft.recipients.length) problems.push("Add at least one recipient.");
  draft.recipients.forEach((r, i) => {
    if (!r.name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) problems.push(`Recipient ${i + 1} needs a name and valid email.`);
    if (!draft.fields.some((f) => f.recipientId === r.id)) problems.push(`${r.name || `Recipient ${i + 1}`} has no fields to fill.`);
  });

  const send = async () => {
    setConfirmSend(false);
    if (!(await save(true))) return;
    actionM.mutate({ id: doc.id, data: { action: "send" } }, {
      onSuccess: (r) => { toast({ title: "Sent for signature", description: r.message }); invalidate(); },
      onError: (e) => { setServerError(errorMessage(e)); invalidate(); },
    });
  };

  // A-SGN-07: drafts can be deleted from the editor (sent documents can't be deleted at all).
  const [confirmDelete, setConfirmDelete] = useState(false);
  const delM = useDeleteDocument();
  const onDelete = () => delM.mutate({ id: doc.id }, {
    onSuccess: () => { toast({ title: "Draft deleted" }); invalidate(); setLocation("/sign/documents"); },
    onError: (e) => { setServerError(errorMessage(e)); setConfirmDelete(false); },
  });

  const sel = draft.fields.find((f) => f.id === selected);
  const contactList = contacts.data ?? [];

  return (
    <div>
      <div className="sticky top-[var(--shell-header-height)] z-20 -mx-4 mb-6 border-b bg-background px-4 py-3 sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
            <Input value={draft.title} maxLength={200} onChange={(e) => update((d) => ({ ...d, title: e.target.value }))} className="min-w-0 flex-1" data-testid="input-draft-title" aria-label="Document title" />
            <span className="shrink-0 text-xs text-muted-foreground max-[360px]:max-w-20 max-[360px]:text-right" data-testid="text-save-state">{saveM.isPending ? "Saving…" : dirty ? "Unsaved changes" : "All changes saved"}</span>
          </div>
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(true)} tone="destructive" data-testid="button-delete-draft"><Trash2 className="mr-2 h-4 w-4" />Delete</Button>
            <Button variant="outline" onClick={() => save()} disabled={saveM.isPending || !dirty} data-testid="button-save-draft"><Save className="mr-2 h-4 w-4" />Save</Button>
            <Button onClick={() => setConfirmSend(true)} disabled={problems.length > 0 || actionM.isPending || saveM.isPending} data-testid="button-send">
              {actionM.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Send
            </Button>
          </div>
        </div>
        {serverError && <div className="mt-3 flex items-start justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm text-destructive" data-testid="text-server-error"><span>{serverError}</span><Button type="button" variant="ghost" size="inline" className="shrink-0" onClick={() => setServerError(null)} aria-label="Dismiss"><X className="h-4 w-4" /></Button></div>}
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_340px]">
        <div className="order-2 min-w-0 lg:order-1">
          {tool && <div className="mb-4 rounded-md border border-primary/40 bg-primary/5 px-4 py-2.5 text-sm">Select where to place the <strong>{FIELD_LABELS[tool]}</strong> field for <strong>{draft.recipients.find((r) => r.id === activeRid)?.name || "this recipient"}</strong>. <Button type="button" variant="link" size="inline" className="ml-2" onClick={() => setTool(null)}>Cancel</Button></div>}
          <PdfPages url={doc.pdfUrl} overlay={(page) => (
            <div data-overlay className={cn("absolute inset-0", tool && "cursor-crosshair")} onClick={(e) => placeField(page, e)} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
              {draft.fields.filter((f) => f.page === page).map((f) => {
                const c = colorFor(rIndex(f.recipientId));
                const Icon = TOOL_ICONS[f.type];
                const isSel = selected === f.id;
                return (
                  <div key={f.id} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => onPointerDown(e, f, "move")}
                    className={cn("absolute flex cursor-move touch-none select-none items-center gap-1 overflow-hidden rounded-[3px] border px-1.5 text-[11px] font-medium", isSel && "ring-2 ring-offset-1")}
                    style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.width * 100}%`, height: `${f.height * 100}%`, background: c.bg, borderColor: c.border, color: c.text, ["--tw-ring-color" as string]: c.border }}
                    data-testid={`field-${f.id}`}>
                    <Icon className="h-3 w-3 shrink-0" />
                    {f.type !== "checkbox" && <span className="truncate">{f.label || FIELD_LABELS[f.type]}{f.required ? " *" : ""}</span>}
                    {isSel && <span onPointerDown={(e) => onPointerDown(e, f, "resize")} className="absolute bottom-0 right-0 h-3 w-3 cursor-se-resize" style={{ background: c.border }} data-testid={`resize-${f.id}`} />}
                  </div>
                );
              })}
            </div>
          )} />
        </div>

        <aside className="order-1 lg:order-2">
          <div className="space-y-5 lg:sticky lg:top-28">
            <Segmented
              aria-label="Editor panel" className="flex w-full" value={panel} onChange={setPanel}
              options={[{ value: "recipients", label: "Recipients", testId: "tab-recipients" }, { value: "fields", label: "Fields", testId: "tab-fields" }, { value: "message", label: "Options", testId: "tab-message" }]}
            />

            {panel === "recipients" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-lg border bg-card px-4 py-3">
                  <div><div className="text-sm font-medium">Sign in order</div><div className="text-xs text-muted-foreground">Next signer is emailed after the previous finishes.</div></div>
                  <Switch checked={draft.sequential} onCheckedChange={(v) => update((d) => ({ ...d, sequential: v }))} data-testid="switch-sequential" />
                </div>
                {draft.recipients.map((r, i) => {
                  const c = colorFor(i);
                  return (
                    <div key={r.id} className={cn("space-y-3 rounded-lg border bg-card p-4", activeRid === r.id && "ring-1 ring-primary/30")} onClick={() => setActiveRid(r.id)} data-testid={`card-recipient-${i}`}>
                      <LayoutRow wrap={false}>
                        <span className="h-3 w-3 rounded-full" style={{ background: c.border }} />
                        <span className="text-xs font-medium text-muted-foreground">Recipient {i + 1}</span>
                        <IconButton icon={Trash2} tone="danger" className="ml-auto" onClick={(e) => { e.stopPropagation(); removeRecipient(r.id); }} aria-label="Remove recipient" testId={`button-remove-recipient-${i}`} />
                      </LayoutRow>
                      <Input placeholder="Full name" value={r.name} maxLength={150} onChange={(e) => patchRecipient(r.id, { name: e.target.value })} aria-label={`Recipient ${i + 1} full name`} data-testid={`input-recipient-name-${i}`} />
                      <Input placeholder="Email" type="email" value={r.email} onChange={(e) => patchRecipient(r.id, { email: e.target.value })} aria-label={`Recipient ${i + 1} email`} data-testid={`input-recipient-email-${i}`} />
                      <div className="flex gap-2">
                        <Select value={r.role} onValueChange={(v) => patchRecipient(r.id, { role: v as Role })}>
                          <SelectTrigger className="flex-1" aria-label={`Recipient ${i + 1} role`} data-testid={`select-recipient-role-${i}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{Object.values(RecipientRole).map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
                        </Select>
                        {draft.sequential && <Input type="number" min={1} max={20} value={r.order} onChange={(e) => patchRecipient(r.id, { order: Number(e.target.value) })} className="w-20" aria-label="Signing order" data-testid={`input-recipient-order-${i}`} />}
                      </div>
                      <label className="flex items-center justify-between text-sm">
                        <span>Require email code<span className="block text-xs text-muted-foreground">Signer verifies with a 6-digit code.</span></span>
                        <Switch checked={!!r.requireCode} onCheckedChange={(v) => patchRecipient(r.id, { requireCode: v })} data-testid={`switch-require-code-${i}`} />
                      </label>
                    </div>
                  );
                })}
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1" onClick={() => addRecipient()} disabled={draft.recipients.length >= 20} data-testid="button-add-recipient"><Plus className="mr-2 h-4 w-4" />Add recipient</Button>
                  <Select value="" onValueChange={(id) => { const c = contactList.find((x) => x.id === id); if (c) addRecipient({ name: c.name, email: c.email, role: c.role }); }}>
                    <SelectTrigger className="flex-1" disabled={!contactList.length || draft.recipients.length >= 20} aria-label="Add from contacts" data-testid="select-contact-picker"><SelectValue placeholder={contactList.length ? "From contacts" : "No contacts"} /></SelectTrigger>
                    <SelectContent>{contactList.map((c) => <SelectItem key={c.id} value={c.id}>{c.name} · {c.role}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {panel === "fields" && (
              <div className="space-y-5">
                {!draft.recipients.length ? (
                  <div className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">Add a recipient before placing fields.<Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => setPanel("recipients")}>Add recipient</Button></div>
                ) : (
                  <>
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">Placing fields for</Label>
                      <div className={cn(peerRow("columns"), "auto-rows-auto grid-cols-2 gap-2")}>
                        {draft.recipients.map((r, i) => (
                          <Button key={r.id} type="button" variant={activeRid === r.id ? "secondary" : "outline"} aria-pressed={activeRid === r.id} onClick={() => setActiveRid(r.id)} size="sm" inset="compact" className={cn(peerLabel, "min-w-0 gap-2 text-center")} data-testid={`chip-recipient-${i}`}>
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorFor(i).border }} />{r.name || `Recipient ${i + 1}`}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {Object.values(DocumentFieldType).map((t) => {
                        const Icon = TOOL_ICONS[t];
                        return (
                          <Button key={t} type="button" variant={tool === t ? "secondary" : "outline"} aria-pressed={tool === t} onClick={() => setTool(tool === t ? null : t)} size="lg" inset="standard" className="justify-start gap-2" data-testid={`tool-${t}`}>
                            <Icon className="h-4 w-4" />{FIELD_LABELS[t]}
                          </Button>
                        );
                      })}
                    </div>
                    <p className="flex items-center gap-2 text-xs text-muted-foreground"><MousePointer2 className="h-3.5 w-3.5" />Choose a field, then click the page. Drag to move, corner to resize.</p>
                  </>
                )}
                {sel && (
                  <div className="space-y-3 rounded-lg border bg-card p-4" data-testid="panel-selected-field">
                    <div className="flex items-center justify-between"><span className="text-sm font-medium">{FIELD_LABELS[sel.type]} · page {sel.page}</span>
                      <IconButton icon={Trash2} tone="danger" onClick={() => removeField(sel.id)} aria-label="Delete field" testId="button-delete-field" /></div>
                    <FieldStack><Label htmlFor="field-recipient">Assigned to</Label>
                      <Select value={sel.recipientId} onValueChange={(v) => patchField(sel.id, { recipientId: v })}>
                        <SelectTrigger id="field-recipient" data-testid="select-field-recipient"><SelectValue /></SelectTrigger>
                        <SelectContent>{draft.recipients.map((r, i) => <SelectItem key={r.id} value={r.id}>{r.name || `Recipient ${i + 1}`}</SelectItem>)}</SelectContent>
                      </Select>
                    </FieldStack>
                    <FieldStack><Label htmlFor="field-label">Label (optional)</Label><Input id="field-label" value={sel.label ?? ""} maxLength={120} onChange={(e) => patchField(sel.id, { label: e.target.value })} data-testid="input-field-label" /></FieldStack>
                    <label className="flex items-center justify-between text-sm">Required<Switch checked={sel.required} onCheckedChange={(v) => patchField(sel.id, { required: v })} data-testid="switch-field-required" /></label>
                  </div>
                )}
                <div className="text-xs text-muted-foreground">{draft.fields.length} {draft.fields.length === 1 ? "field" : "fields"} placed</div>
              </div>
            )}

            {panel === "message" && (
              <div className="space-y-4">
                <FieldStack><Label htmlFor="msg">Message to signers</Label><Textarea id="msg" rows={6} maxLength={5000} value={draft.message} placeholder="Hi — here's the agreement for the install at your property. Let me know if anything looks off." onChange={(e) => update((d) => ({ ...d, message: e.target.value }))} data-testid="input-message" /></FieldStack>
                <FieldStack><Label htmlFor="exp">Link expires after (days)</Label><Input id="exp" type="number" min={1} max={365} value={draft.expirationDays ?? ""} placeholder="Use default" onChange={(e) => update((d) => ({ ...d, expirationDays: e.target.value ? Number(e.target.value) : undefined }))} data-testid="input-expiration" /></FieldStack>
              </div>
            )}

            {problems.length > 0 && (
              <div className="rounded-lg border border-dashed px-4 py-3 text-xs text-muted-foreground" data-testid="list-send-problems">
                <div className="mb-1 font-medium text-foreground">Before sending</div>
                <ul className="list-disc space-y-0.5 pl-4">{problems.slice(0, 5).map((p) => <li key={p}>{p}</li>)}</ul>
              </div>
            )}
          </div>
        </aside>
      </div>

      <AlertDialog open={confirmSend} onOpenChange={setConfirmSend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send "{draft.title}"?</AlertDialogTitle>
            <AlertDialogDescription>
              {draft.sequential ? "The first signer in order will be emailed now; others follow as each finishes." : `All ${draft.recipients.length} recipients will be emailed a private signing link now.`} The document can't be edited after sending.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Not yet</AlertDialogCancel><AlertDialogAction onClick={send} data-testid="button-confirm-send">Send now</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
            <AlertDialogDescription>The draft is removed from your documents. Its history stays in the audit log.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={(e) => { e.preventDefault(); onDelete(); }} data-testid="button-confirm-delete-draft">
              {delM.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Delete draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

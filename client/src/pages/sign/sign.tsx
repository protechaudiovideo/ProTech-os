import { LayoutRow } from '@/components/ui/layout-stack';
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "wouter";
import { useGetSigning, getGetSigningQueryKey, useFinishSigning, useDeclineSigning, useRequestSigningCode, type DocumentField, type ActionResult } from "@/pages/sign/lib/api";
import { CheckCircle2, Clock, FileX2, Loader2, PenLine, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DEFAULT_PDF_MAX_WIDTH, PdfPages } from "@/pages/sign/components/pdf-pages";
import { SignatureDialog } from "@/pages/sign/components/signature-dialog";
import { FIELD_LABELS, errorMessage, errorStatus } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";

function Frame({ business, children }: { business?: string; children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="border-b bg-card"><div className="top-row mx-auto flex max-w-5xl gap-3 px-5"><img src="/favicon.png" alt="" className="h-7 w-7 rounded" /><span className="text-sm font-medium">{business || "ProTech Audio & Video"}</span><span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5" />Private signing link</span></div></header>
      {children}
    </div>
  );
}

function Notice({ icon, title, body, business }: { icon: React.ReactNode; title: string; body: string; business?: string }) {
  return (
    <Frame business={business}>
      <div className="mx-auto max-w-lg px-6 py-24 text-center" data-testid="signing-notice">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-secondary">{icon}</div>
        <h1 className="mt-6 font-heading text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-3 text-muted-foreground">{body}</p>
      </div>
    </Frame>
  );
}

export default function SignPage() {
  const { token = "" } = useParams<{ token: string }>();
  const q = useGetSigning(token, { query: { queryKey: getGetSigningQueryKey(token), enabled: !!token, retry: false } });
  const finish = useFinishSigning();
  const decline = useDeclineSigning();
  const codeReq = useRequestSigningCode();
  const [values, setValues] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState(false);
  const methods = useRef<Record<string, "drawn" | "typed">>({});
  const [code, setCode] = useState("");
  const [zoom, setZoom] = useState(100);
  const [sigField, setSigField] = useState<DocumentField | null>(null);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const [done, setDone] = useState<ActionResult | null>(null);
  const [declined, setDeclined] = useState(false);
  const inited = useRef(false);
  const actionBar = useRef<HTMLDivElement>(null);
  const s = q.data;

  useEffect(() => {
    if (!s || inited.current) return;
    inited.current = true;
    const v: Record<string, string> = {};
    for (const f of s.fields) {
      if (f.type === "name") v[f.id] = s.recipient.name;
      if (f.type === "date") v[f.id] = new Date().toISOString().slice(0,10);
      if (f.type === "checkbox") v[f.id] = "false";
    }
    setValues(v);
  }, [s]);

  const required = useMemo(() => (s?.fields ?? []).filter((f) => f.required), [s]);
  const missing = required.filter((f) => f.type === "checkbox" ? values[f.id] !== "true" : !values[f.id]?.trim());
  const set = (id: string, v: string) => setValues((p) => ({ ...p, [id]: v }));

  const jumpToNext = () => {
    const f = missing[0];
    if (!f) return;
    const target = document.querySelector<HTMLElement>('[data-sign-field="' + CSS.escape(f.id) + '"]');
    if (!target) return;
    // Center in the visible part of the PDF, even when the code or consent row wraps.
    target.style.scrollMarginBottom = `${actionBar.current?.offsetHeight ?? 0}px`;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? "instant" : "smooth", block: "center", inline: "center" });
  };

  const submit = () => {
    if (!s) return;
    setError(null);
    finish.mutate({ token, data: { consent, values, methods: methods.current, ...(s.requiresCode ? { code: code.trim() } : {}) } as never }, {
      onSuccess: (r) => setDone(r),
      onError: (e) => setError(errorMessage(e)),
    });
  };

  if (q.isLoading) return <Frame><div className="mx-auto max-w-4xl space-y-6 px-5 py-10"><Skeleton className="h-10 w-2/3" /><Skeleton className="aspect-[1/1.29] w-full" /></div></Frame>;
  if (q.error || !s) {
    const st = errorStatus(q.error);
    return <Notice icon={<FileX2 className="h-6 w-6 text-muted-foreground" />} title={st === 404 || st === 410 ? "This link is no longer active." : "We couldn't open this document."}
      body={st === 404 || st === 410 ? "It may have been replaced by a newer link, voided, or expired. Check your email for the latest link, or contact the sender." : errorMessage(q.error)} />;
  }
  if (done) {
    return <Notice business={s.businessName} icon={<CheckCircle2 className="h-6 w-6 text-[hsl(160_40%_36%)]" />} title="Signed. Thank you."
      body={done.completed ? "Everyone has signed. A completed copy with its certificate will be emailed to you." : `Your signature is recorded. We're waiting on the remaining signers — you'll get the completed copy by email once everyone has signed.${done.message ? ` ${done.message}` : ""}`} />;
  }
  if (declined) return <Notice business={s.businessName} icon={<FileX2 className="h-6 w-6 text-destructive" />} title="You declined to sign." body={`${s.businessName} has been notified. Nothing was signed.`} />;

  const rs = s.recipient.status ?? "";
  if (rs === "Signed" || s.recipient.signedAt) return <Notice business={s.businessName} icon={<CheckCircle2 className="h-6 w-6 text-[hsl(160_40%_36%)]" />} title="You've already signed this." body={s.status === "Completed" ? "All parties have signed. The completed copy was sent by email." : "Your signature is recorded. We're waiting on the other signers."} />;
  if (["Voided", "Expired", "Declined", "Completed"].includes(s.status) || rs === "Declined") {
    const map: Record<string, string> = { Voided: "The sender cancelled this document.", Expired: "This signing request has expired. Contact the sender for a new one.", Declined: "This document was declined and can no longer be signed.", Completed: "This document is already complete." };
    return <Notice business={s.businessName} icon={<Clock className="h-6 w-6 text-muted-foreground" />} title="Signing is closed." body={map[s.status] ?? map.Declined} />;
  }

  return (
    <Frame business={s.businessName}>
      <div className="mx-auto max-w-5xl px-5 pb-[max(22rem,52dvh)] pt-8 [@media(max-height:40rem)]:pt-3">
        <div className="mb-8 [@media(max-height:40rem)]:mb-2">
          <div className="text-sm font-medium text-primary">For {s.recipient.name}</div>
          <h1 className="mt-1 font-heading text-2xl font-semibold tracking-tight md:text-3xl" data-testid="text-signing-title">{s.title}</h1>
          {s.message && <p className="mt-4 max-w-2xl whitespace-pre-line rounded-lg border-l-2 border-primary bg-card px-4 py-3 text-[15px] text-muted-foreground">{s.message}</p>}
          <p className="mt-4 text-sm text-muted-foreground">Review the document and complete the highlighted fields. Nothing is submitted until you choose <strong className="text-foreground">Finish Signing</strong>.</p>
        </div>
        <div className="mb-2 flex items-center justify-end gap-2" role="group" aria-label="Document zoom">
          <Button size="row" variant="outline" iconOnly="always" aria-label="Zoom out" disabled={zoom <= 100} onClick={() => setZoom(zoom - 50)}>−</Button>
          <Button type="button" variant="ghost" inset="flush" className="w-16 tabular-nums" aria-label="Fit to width" onClick={() => setZoom(100)}>{zoom}%</Button>
          <Button size="row" variant="outline" iconOnly="always" aria-label="Zoom in" disabled={zoom >= 250} onClick={() => setZoom(zoom + 50)}>+</Button>
        </div>
        <div className="overflow-x-auto">
          <div style={{width: zoom + '%'}}>
        <PdfPages url={s.pdfUrl} maxWidth={DEFAULT_PDF_MAX_WIDTH * zoom / 100} overlay={(page) => s.fields.filter((f) => f.page === page).map((f) => {
          const v = values[f.id] ?? "";
          const filled = f.type === "checkbox" ? v === "true" : !!v;
          const box = cn("light absolute rounded-[3px] border text-[clamp(9px,1.4vw,13px)]", filled ? "border-primary/30 bg-primary/[0.04]" : "border-primary bg-primary/10");
          const style = { left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.width * 100}%`, height: `${f.height * 100}%` };
          if (f.type === "signature" || f.type === "initials") return (
            <button key={f.id} type="button" data-sign-field={f.id} className={cn(box, "flex items-center justify-center")} style={style} onClick={() => setSigField(f)} data-testid={`sign-field-${f.id}`}>
              {v ? <img src={v} alt={FIELD_LABELS[f.type]} className="h-full w-full object-contain" /> : <span className="flex items-center gap-1 font-medium text-brand-ink"><PenLine className="h-3 w-3" />{f.label || (f.type === "signature" ? "Sign" : "Initial")}{f.required && " *"}</span>}
            </button>
          );
          if (f.type === "checkbox") return (
            <button key={f.id} type="button" data-sign-field={f.id} className={cn(box, "flex items-center justify-center font-bold text-brand-ink")} style={style} onClick={() => set(f.id, v === "true" ? "false" : "true")} aria-pressed={v === "true"} aria-label={f.label || "Checkbox"} data-testid={`sign-field-${f.id}`}>{v === "true" ? "X" : ""}</button>
          );
          // Text is positioned on the PDF at its original scale.
          return <input key={f.id} data-native-editor="pdf-text" data-sign-field={f.id} aria-label={f.label || FIELD_LABELS[f.type]} aria-required={f.required} className={cn(box, "px-1 text-brand-ink outline-none focus:ring-2 focus:ring-primary")} style={style} value={v} readOnly={f.type==="date"||f.type==="name"} placeholder={(f.label || FIELD_LABELS[f.type]) + (f.required ? " *" : "")} onChange={(e) => set(f.id, e.target.value)} data-testid={`sign-field-${f.id}`} />;
        })} />
          </div>
        </div>
      </div>

      <div ref={actionBar} className="fixed inset-x-0 bottom-0 z-30 max-h-[55dvh] overflow-y-auto border-t bg-card pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto max-w-5xl space-y-3 px-5 py-4 [@media(max-height:40rem)]:space-y-2 [@media(max-height:40rem)]:py-2">
          <LayoutRow className="@container text-sm">
            <span className="font-medium" aria-live="polite" data-testid="text-progress">{required.length - missing.length} of {required.length} required fields<span className="@max-xs:sr-only"> complete</span></span>
            {missing.length > 0 && <Button type="button" variant="link" size="row" inset="flush" onClick={jumpToNext} data-testid="button-next-field">Go to next field</Button>}
          </LayoutRow>
          {missing[0] && (missing[0].type === "signature" || missing[0].type === "initials") && (
            <Button size="row" className="w-full" variant="outline" onClick={() => setSigField(missing[0]!)}>
              <PenLine /> Add {missing[0].type} · Page {missing[0].page}
            </Button>
          )}
          {s.requiresCode && (
            <LayoutRow>
              <Input aria-label="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="6-digit code" variant="code" className="min-w-28 max-w-36 flex-1" data-testid="input-code" />
              <Button variant="outline" size="sm" disabled={codeReq.isPending} onClick={() => { setCodeMsg(null); codeReq.mutate({ token }, { onSuccess: (r) => setCodeMsg(r?.message || "Code sent to your email."), onError: (e) => setCodeMsg(errorMessage(e)) }); }} data-testid="button-request-code">
                {codeReq.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Email me a code
              </Button>
              {codeMsg && <span className="text-xs text-muted-foreground" data-testid="text-code-message">{codeMsg}</span>}
            </LayoutRow>
          )}
          <label className="flex items-start gap-3 text-sm">
            <Checkbox checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-0.5" data-testid="checkbox-consent" />
            {/* The same sentence the server records in the audit trail (A-SGN-01). */}
            <span>{(s as { consentText?: string }).consentText ?? "I agree to sign this document electronically, and I understand my electronic signature is legally binding, the same as a handwritten one."}</span>
          </label>
          {error && <p className="text-sm text-destructive" data-testid="text-sign-error">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={submit} disabled={!consent || missing.length > 0 || finish.isPending || (s.requiresCode && code.length !== 6)} className="flex-1 sm:flex-none" data-testid="button-finish-signing">
              {finish.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Finish Signing
            </Button>
            <Button size="lg" variant="ghost" onClick={() => setDeclineOpen(true)} data-testid="button-decline">Decline</Button>
          </div>
        </div>
      </div>

      <SignatureDialog open={!!sigField} onOpenChange={(o) => !o && setSigField(null)} kind={sigField?.type === "initials" ? "initials" : "signature"} defaultName={s.recipient.name} onApply={(url, method) => { if (sigField) { set(sigField.id, url); methods.current[sigField.id] = method; } }} />

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Decline to sign?</DialogTitle><DialogDescription>{s.businessName} will be notified and this document will be closed for everyone.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="reason">Reason (optional)</Label><Textarea id="reason" rows={4} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="input-decline-reason" /></div>
          {decline.error && <p className="text-sm text-destructive">{errorMessage(decline.error)}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclineOpen(false)}>Go back</Button>
            <Button variant="destructive" disabled={decline.isPending} onClick={() => decline.mutate({ token, data: { reason: reason.trim() || undefined } }, { onSuccess: () => { setDeclineOpen(false); setDeclined(true); } })} data-testid="button-confirm-decline">
              {decline.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Decline
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Frame>
  );
}

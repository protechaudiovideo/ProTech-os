import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetSettings, getGetSettingsQueryKey, useSaveSettings, useHealthCheck, getHealthCheckQueryKey, type SettingsInput } from "@/pages/sign/lib/api";
import { CheckCircle2, CircleAlert, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState, PageHeader } from "@/pages/sign/components/states";
import { useToast } from "@/hooks/use-toast";
import { errorMessage } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { EmailEvents } from "@/pages/sign/components/email-events";

function Ready({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <div className="flex gap-2.5 py-2.5" data-testid={`ready-${label}`}>
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[hsl(160_40%_36%)]" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-primary" />}
      <div><div className="text-sm font-medium">{label} <span className={cn("ml-1 font-normal", ok ? "text-muted-foreground" : "text-primary")}>{ok ? "Ready" : "Needs attention"}</span></div><div className="text-xs text-ink-muted">{hint}</div></div>
    </div>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  const canEdit = ["edit", "manage"].includes(user?.access.sign ?? "none");
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useGetSettings({ query: { queryKey: getGetSettingsQueryKey() } });
  const health = useHealthCheck({ query: { queryKey: getHealthCheckQueryKey() } });
  const save = useSaveSettings();
  const [f, setF] = useState<SettingsInput | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const inited = useRef(false);

  useEffect(() => {
    if (q.data && !inited.current) {
      inited.current = true;
      const { businessName, senderName, senderEmail, reminderDays, expirationDays, logoUrl, brandColor } = q.data;
      setF({ businessName, senderName, senderEmail, reminderDays, expirationDays, logoUrl: logoUrl ?? "", brandColor: brandColor ?? "" });
    }
  }, [q.data]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!f) return;
    setErr(null);
    save.mutate({ data: { ...f, reminderDays: Number(f.reminderDays), expirationDays: Number(f.expirationDays), logoUrl: f.logoUrl?.trim() ?? "", brandColor: f.brandColor?.trim() ?? "" } }, {
      onSuccess: (s) => { qc.setQueryData(getGetSettingsQueryKey(), s); toast({ title: "Settings saved" }); },
      onError: (e2) => setErr(errorMessage(e2)),
    });
  };

  const field = (k: keyof SettingsInput, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <FieldStack>
      <Label htmlFor={k}>{label}</Label>
      <Input id={k} value={(f?.[k] as string | number | undefined) ?? ""} onChange={(e) => setF((p) => p && { ...p, [k]: e.target.value })} aria-describedby={hint ? k + "-hint" : undefined} data-testid={`input-${k}`} {...props} />
      {hint && <p id={k + "-hint"} className="text-xs text-muted-foreground">{hint}</p>}
    </FieldStack>
  );

  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" description="How documents go out: sender, reminders, expiry and branding." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading || !f ? <div className="space-y-4"><Skeleton className="h-32" /><Skeleton className="h-72" /></div> : (
        <div className="space-y-6">
          <section>
            <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Readiness</h2>
            <div className="divide-y divide-line rounded-xl border border-line bg-surface px-3.5 shadow-card">
              <Ready ok={q.data!.emailReady} label="Sender address" hint={q.data!.emailReady ? "Sender saved. It must also be verified with Resend." : "Enter a verified sender email below."} />
              {!q.data!.emailReady && canEdit && (
                <Button type="button" variant="link" size="inline" className="min-h-8" onClick={() => document.getElementById("senderEmail")?.focus()}>
                  Set sender email
                </Button>
              )}
              <p className="py-2 text-xs font-medium text-ink-muted">System checks · contact your administrator for setup</p>
              <Ready ok={q.data!.emailReady && q.data!.emailSwitchedOn} label="Email delivery" hint={!q.data!.emailSwitchedOn ? "Sending is disabled on the server. Invitations and reminders cannot go out." : q.data!.emailReady ? "Sending is enabled for invitations and reminders." : "Sending is enabled but a sender address is required."} />
              <Ready ok={q.data!.storageReady} label="File storage" hint={q.data!.storageReady ? "Uploads and signed copies are stored privately." : "Storage isn't available, so uploads will fail."} />
              <Ready ok={health.data?.ok === true} label="API" hint={health.isLoading ? "Checking…" : health.error ? errorMessage(health.error) : `Status: ${health.data?.ok ? "ok" : "unknown"}`} />
            </div>
          </section>

          <form onSubmit={submit} className="space-y-6">
            {!canEdit && <p className="text-sm text-ink-muted">You have read-only access to Sign settings.</p>}
            <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
            <section>
              <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Business &amp; sender</h2>
              <div className="space-y-3.5 rounded-xl border border-line bg-surface p-3.5 shadow-card">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                {field("businessName", "Business name", { maxLength: 150, required: true })}
                {field("senderName", "Sender name", { maxLength: 150, required: true })}
              </div>
              {field("senderEmail", "Sender email", { type: "email", required: true, placeholder: "contracts@yourdomain.com" }, "Must be an address on a domain verified in your Resend account. Sending is blocked until this is set.")}
              {!f.senderEmail && <p className="rounded-lg bg-brand-soft px-3 py-2.5 text-small text-ink" data-testid="text-sender-guidance">No sender email yet. Verify your domain in Resend (Domains, add DNS records), then enter an address on that domain here. Documents can't be sent until this is saved.</p>}
              <FieldStack>
                <Label htmlFor="adminEmail">Notification email</Label>
                <Input id="adminEmail" value={q.data!.adminEmail} readOnly disabled aria-describedby="admin-email-hint" data-testid="text-admin-email" />
                <p id="admin-email-hint" className="text-xs text-muted-foreground">Set on the server. Receives copies of document status updates. Any verified @protechaudiovideo.com account can sign in.</p>
              </FieldStack>
              </div>
            </section>
            <section>
              <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Defaults</h2>
              <div className="grid grid-cols-1 gap-3.5 rounded-xl border border-line bg-surface p-3.5 shadow-card sm:grid-cols-2">
                {field("reminderDays", "Reminder every (days)", { type: "number", min: 0, max: 30 }, "0 turns automatic reminders off.")}
                {field("expirationDays", "Links expire after (days)", { type: "number", min: 1, max: 365 })}
              </div>
            </section>
            <section>
              <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Branding on signing pages</h2>
              <div className="grid grid-cols-1 gap-3.5 rounded-xl border border-line bg-surface p-3.5 shadow-card sm:grid-cols-[1fr_200px]">
                {field("logoUrl", "Logo URL", { type: "url", placeholder: "https://" })}
                <FieldStack>
                  <Label htmlFor="brandColor">Brand color</Label>
                  <div className="flex gap-2">
                    <input type="color" aria-label="Pick color" value={/^#[0-9a-f]{6}$/i.test(f.brandColor ?? "") ? f.brandColor : "#1d2840"} onChange={(e) => setF({ ...f, brandColor: e.target.value })} className="h-9 w-10 cursor-pointer rounded-lg border bg-surface p-1" data-testid="input-brand-color-picker" />
                    <Input id="brandColor" value={f.brandColor ?? ""} placeholder="#1d2840" onChange={(e) => setF({ ...f, brandColor: e.target.value })} className="flex-1" data-testid="input-brandColor" />
                  </div>
                </FieldStack>
              </div>
            </section>
            </fieldset>
            {err && <p className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive" data-testid="text-settings-error">{err}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {canEdit && <Button type="submit" disabled={save.isPending} data-testid="button-save-settings">{save.isPending && <Loader2 className="animate-spin" />}Save settings</Button>}
              <Button type="button" variant="outline" asChild><a href="/api/sign/export" download data-testid="link-export-settings"><Download />Download records backup</a></Button>
            </div>
          </form>
          <section className="space-y-2">
            <div className="px-1"><h2 className="text-small font-semibold text-ink-muted">Email delivery log</h2><p className="text-xs text-ink-muted">Actual send attempts reported by the email provider.</p></div>
            <EmailEvents />
          </section>
        </div>
      )}
    </div>
  );
}

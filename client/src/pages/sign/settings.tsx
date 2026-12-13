import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetSettings, getGetSettingsQueryKey, useSaveSettings, useHealthCheck, getHealthCheckQueryKey, type SettingsInput } from "@/pages/sign/lib/api";
import { CheckCircle2, CircleAlert, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState, PageHeader } from "@/pages/sign/components/states";
import { useToast } from "@/hooks/use-toast";
import { errorMessage } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";
import { EmailEvents } from "@/pages/sign/components/email-events";

function Ready({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <div className="flex gap-3 py-4" data-testid={`ready-${label}`}>
      {ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[hsl(160_40%_36%)]" /> : <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-primary" />}
      <div><div className="text-sm font-medium">{label} <span className={cn("ml-1 font-normal", ok ? "text-muted-foreground" : "text-primary")}>{ok ? "Ready" : "Needs attention"}</span></div><div className="text-sm text-muted-foreground">{hint}</div></div>
    </div>
  );
}

export default function SettingsPage() {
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
    <div className="space-y-2">
      <Label htmlFor={k}>{label}</Label>
      <Input id={k} value={(f?.[k] as string | number | undefined) ?? ""} onChange={(e) => setF((p) => p && { ...p, [k]: e.target.value })} className="h-11 bg-card" data-testid={`input-${k}`} {...props} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );

  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" description="How documents go out: sender, reminders, expiry and branding." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading || !f ? <div className="space-y-4"><Skeleton className="h-32" /><Skeleton className="h-72" /></div> : (
        <div className="space-y-12">
          <section className="rounded-xl border bg-card px-6">
            <div className="border-b py-4 text-sm font-semibold">Readiness</div>
            <div className="divide-y">
              <Ready ok={q.data!.emailReady} label="Email delivery" hint={q.data!.emailReady ? "Signing invitations and reminders can be sent." : "Email isn't configured yet. Sender email must be an address verified with Resend."} />
              <Ready ok={q.data!.storageReady} label="File storage" hint={q.data!.storageReady ? "Uploads and signed copies are stored privately." : "Storage isn't available, so uploads will fail."} />
              <Ready ok={health.data?.ok === true} label="API" hint={health.isLoading ? "Checking…" : health.error ? errorMessage(health.error) : `Status: ${health.data?.ok ? "ok" : "unknown"}`} />
            </div>
          </section>

          <form onSubmit={submit} className="space-y-10">
            <section className="space-y-5">
              <h2 className="text-sm font-semibold">Business &amp; sender</h2>
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                {field("businessName", "Business name", { maxLength: 150, required: true })}
                {field("senderName", "Sender name", { maxLength: 150, required: true })}
              </div>
              {field("senderEmail", "Sender email", { type: "email", required: true, placeholder: "contracts@yourdomain.com" }, "Must be an address on a domain verified in your Resend account. Sending is blocked until this is set.")}
              {!f.senderEmail && <p className="rounded-md border border-primary/40 bg-primary/5 px-4 py-3 text-sm" data-testid="text-sender-guidance">No sender email yet. Verify your domain in Resend (Domains, add DNS records), then enter an address on that domain here. Documents can't be sent until this is saved.</p>}
              <div className="space-y-2">
                <Label htmlFor="adminEmail">Notification email</Label>
                <Input id="adminEmail" value={q.data!.adminEmail} readOnly disabled className="h-11 font-mono text-sm" data-testid="text-admin-email" />
                <p className="text-xs text-muted-foreground">Set on the server. Receives copies of document status updates. Any verified @protechaudiovideo.com account can sign in.</p>
              </div>
            </section>
            <section className="space-y-5">
              <h2 className="text-sm font-semibold">Defaults</h2>
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                {field("reminderDays", "Reminder every (days)", { type: "number", min: 0, max: 30 }, "0 turns automatic reminders off.")}
                {field("expirationDays", "Links expire after (days)", { type: "number", min: 1, max: 365 })}
              </div>
            </section>
            <section className="space-y-5">
              <h2 className="text-sm font-semibold">Branding on signing pages</h2>
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-[1fr_200px]">
                {field("logoUrl", "Logo URL", { type: "url", placeholder: "https://" })}
                <div className="space-y-2">
                  <Label htmlFor="brandColor">Brand color</Label>
                  <div className="flex gap-2">
                    <input type="color" aria-label="Pick color" value={/^#[0-9a-f]{6}$/i.test(f.brandColor ?? "") ? f.brandColor : "#1d2840"} onChange={(e) => setF({ ...f, brandColor: e.target.value })} className="h-11 w-12 cursor-pointer rounded-md border bg-card p-1" data-testid="input-brand-color-picker" />
                    <Input id="brandColor" value={f.brandColor ?? ""} placeholder="#1d2840" onChange={(e) => setF({ ...f, brandColor: e.target.value })} className="h-11 bg-card font-mono" data-testid="input-brandColor" />
                  </div>
                </div>
              </div>
            </section>
            {err && <p className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive" data-testid="text-settings-error">{err}</p>}
            <div className="flex flex-wrap items-center gap-3 border-t pt-6">
              <Button type="submit" size="lg" disabled={save.isPending} data-testid="button-save-settings">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save settings</Button>
              <Button type="button" variant="outline" size="lg" asChild><a href="/api/sign/export" download data-testid="link-export-settings"><Download className="mr-2 h-4 w-4" />Download records backup</a></Button>
            </div>
          </form>
          <section className="space-y-4">
            <div><h2 className="text-sm font-semibold">Email delivery log</h2><p className="text-sm text-muted-foreground">Actual send attempts reported by the email provider.</p></div>
            <EmailEvents />
          </section>
        </div>
      )}
    </div>
  );
}

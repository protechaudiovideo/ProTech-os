import { EditIcon } from "@/components/ds/edit-icon";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Copy, Eye, EyeOff, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { shouldShowNewNetwork, WIFI_TEXT_MAX } from "@shared/projects/project-wifi";
import type { ProjectWithStats } from "@shared/schema/projects";

type TextKey = "wifiCurrentName" | "wifiCurrentPassword" | "wifiNewName" | "wifiNewPassword";
type WifiDraft = Record<TextKey, string> & { wifiChangeRequested: boolean };
type WifiUpdates = Partial<Record<TextKey, string | null>> & { wifiChangeRequested?: boolean };

const networks = [
  { title: "Current network", prefix: "current", nameKey: "wifiCurrentName", passwordKey: "wifiCurrentPassword" },
  { title: "New network", prefix: "new", nameKey: "wifiNewName", passwordKey: "wifiNewPassword" },
] as const;

function wifiDraft(project: ProjectWithStats): WifiDraft {
  return {
    wifiCurrentName: project.wifiCurrentName ?? "",
    wifiCurrentPassword: project.wifiCurrentPassword ?? "",
    wifiChangeRequested: project.wifiChangeRequested === true,
    wifiNewName: project.wifiNewName ?? "",
    wifiNewPassword: project.wifiNewPassword ?? "",
  };
}

function PasswordValue({ value, testId }: { value: string | null | undefined; testId: string }) {
  const { toast } = useToast();
  const [shown, setShown] = useState(false);
  if (!value) return <span className="text-muted-foreground" data-testid={`text-${testId}`}>Not provided</span>;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: "Password copied" });
    } catch {
      setShown(true);
      toast({ title: "Could not copy", description: "The password is shown so you can copy it by hand." });
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
      <span className="break-all font-mono text-sm" data-testid={`text-${testId}`} data-masked={shown ? "false" : "true"}>
        {shown ? value : "••••••••"}
      </span>
      <Button type="button" variant="ghost" size="sm" inset="compact" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide password" : "Show password"} data-testid={`button-toggle-${testId}`}>
        {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        <span className="ml-1 text-xs">{shown ? "Hide" : "Show"}</span>
      </Button>
      <Button type="button" variant="ghost" size="sm" inset="compact" onClick={copy} aria-label="Copy password" data-testid={`button-copy-${testId}`}>
        <Copy className="h-3.5 w-3.5" />
        <span className="ml-1 text-xs">Copy</span>
      </Button>
    </div>
  );
}

function PasswordInput({ id, value, disabled, onChange, testId }: {
  id: string; value: string; disabled: boolean; onChange: (value: string) => void; testId: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex gap-1">
      <Input
        id={id}
        type={shown ? "text" : "password"}
        autoComplete="new-password"
        maxLength={WIFI_TEXT_MAX}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        data-testid={`input-${testId}`}
      />
      <Button type="button" variant="outline" size="icon" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide password" : "Show password"} data-testid={`button-toggle-input-${testId}`}>
        {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </Button>
    </div>
  );
}

export function ProjectWifiDetails({ project, compact }: { project: ProjectWithStats; compact: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const open = !compact || expanded;
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => wifiDraft(project));
  const [baseline, setBaseline] = useState(draft);

  const saveWifi = useMutation({
    mutationFn: async (updates: WifiUpdates) => {
      const response = await apiRequest("PATCH", `/api/projects/${project.id}`, updates);
      return (await response.json()) as Partial<ProjectWithStats>;
    },
    onSuccess: (saved, updates) => {
      // The detail cache gets the saved values. The dashboard list cache only
      // ever receives the change flag, never WiFi names or passwords.
      queryClient.setQueryData<ProjectWithStats>(["/api/projects", project.id], (current) => {
        if (!current) return current;
        const next = { ...current };
        for (const key of Object.keys(updates) as Array<keyof WifiUpdates>) {
          (next as any)[key] = (saved as any)?.[key] ?? (updates as any)[key];
        }
        return next;
      });
      if (updates.wifiChangeRequested !== undefined) {
        queryClient.setQueryData<ProjectWithStats[]>(["/api/projects"], (current) =>
          current?.map((item) => item.id === project.id ? { ...item, wifiChangeRequested: updates.wifiChangeRequested! } : item),
        );
      }
      setEditing(false);
      toast({ title: "WiFi details saved" });
    },
    onError: () => {
      toast({ title: "Could not save WiFi details", description: "Try again.", variant: "destructive" });
    },
  });

  const beginEditing = () => {
    const initial = wifiDraft(project);
    setDraft(initial);
    setBaseline(initial);
    saveWifi.reset();
    setEditing(true);
  };

  const showNew = shouldShowNewNetwork(editing ? draft : project);

  return (
    // D-51: a block in the job's grouped summary (no card of its own).
    <div data-testid="project-wifi-details">
      <div className="flex min-h-10 items-center justify-between pr-3 md:min-h-11 md:gap-2 md:py-1 md:pl-4 md:pr-2">
        {compact ? (
          <Button surface="detail-row"
            type="button"
            className="flex-1"
            aria-expanded={open}
            onClick={() => setExpanded(!expanded)}
            data-testid="button-toggle-wifi-details"
          >
            <Wifi className="size-4 shrink-0 text-muted-foreground" />
            <span className="text-small font-medium">WiFi Details</span>
            {!open && project.wifiChangeRequested && <span className="ml-auto text-xs text-brand-ink">Change requested</span>}
            {open ? <ChevronDown className="size-4 text-muted-foreground" /> : <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" />}
          </Button>
        ) : (
          <h3 className="flex items-center gap-3 text-[15px] font-medium leading-[22px]">
            <Wifi className="h-4 w-4 text-muted-foreground" />
            <span className="text-small font-medium">WiFi Details</span>
          </h3>
        )}
        {open && !editing && (
          <Button type="button" variant="ghost" size="sm" inset="compact" tone="brand" onClick={beginEditing} data-testid="button-edit-wifi-details">
            <EditIcon />
            Edit
          </Button>
        )}
      </div>
      {open && <div className="space-y-2 px-4 pb-3">
        <div className="flex min-h-9 items-center justify-between gap-3">
          <Label htmlFor={`wifi-change-${project.id}`} className="text-sm font-normal">Client wants network change{!editing && <span className="mt-0.5 block text-xs text-muted-foreground">Saves immediately</span>}</Label>
          <Switch
            id={`wifi-change-${project.id}`}
            checked={editing ? draft.wifiChangeRequested : project.wifiChangeRequested === true}
            disabled={saveWifi.isPending}
            onCheckedChange={(checked) => {
              if (editing) setDraft((current) => ({ ...current, wifiChangeRequested: checked }));
              else saveWifi.mutate({ wifiChangeRequested: checked });
            }}
            data-testid="switch-wifi-change-requested"
          />
        </div>

        {editing ? (
          <form
            className="space-y-4"
            aria-busy={saveWifi.isPending}
            onSubmit={(event) => {
              event.preventDefault();
              if (saveWifi.isPending) return;
              const updates: WifiUpdates = {};
              for (const key of ["wifiCurrentName", "wifiCurrentPassword", "wifiNewName", "wifiNewPassword"] as const) {
                if (draft[key] !== baseline[key]) updates[key] = draft[key].trim() ? draft[key].trim() : null;
              }
              if (draft.wifiChangeRequested !== baseline.wifiChangeRequested) updates.wifiChangeRequested = draft.wifiChangeRequested;
              if (Object.keys(updates).length === 0) {
                setEditing(false);
                return;
              }
              saveWifi.mutate(updates);
            }}
          >
            {networks.filter((n) => n.prefix === "current" || showNew).map((network) => (
              <fieldset key={network.prefix} className="space-y-3" data-testid={`wifi-section-${network.prefix}`}>
                <legend className="text-xs font-semibold text-muted-foreground">{network.title}</legend>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`wifi-${project.id}-${network.nameKey}`}>Name</Label>
                    <Input
                      id={`wifi-${project.id}-${network.nameKey}`}
                      autoComplete="off"
                      maxLength={WIFI_TEXT_MAX}
                      value={draft[network.nameKey]}
                      disabled={saveWifi.isPending}
                      onChange={(event) => setDraft((current) => ({ ...current, [network.nameKey]: event.target.value }))}
                      data-testid={`input-wifi-${network.prefix}-name`}
                    />
                  </div>
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`wifi-${project.id}-${network.passwordKey}`}>Password</Label>
                    <PasswordInput
                      id={`wifi-${project.id}-${network.passwordKey}`}
                      value={draft[network.passwordKey]}
                      disabled={saveWifi.isPending}
                      onChange={(value) => setDraft((current) => ({ ...current, [network.passwordKey]: value }))}
                      testId={`wifi-${network.prefix}-password`}
                    />
                  </div>
                </div>
              </fieldset>
            ))}
            <p className="text-xs text-muted-foreground">Leave a field blank to clear it.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" disabled={saveWifi.isPending} data-testid="button-save-wifi-details">
                {saveWifi.isPending ? "Saving…" : "Save WiFi details"}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={saveWifi.isPending} onClick={() => setEditing(false)} data-testid="button-cancel-wifi-details">
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {networks.filter((n) => n.prefix === "current" || showNew).map((network) => (
              <div key={network.prefix} className="min-w-0 space-y-0.5" data-testid={`wifi-section-${network.prefix}`}>
                <h4 className="text-xs font-semibold text-muted-foreground">{network.title}</h4>
                <dl className="divide-y divide-border/60 text-sm">
                  <div className="flex min-h-9 min-w-0 items-center justify-between gap-3">
                    <dt className="shrink-0 text-muted-foreground">Name</dt>
                    <dd className="min-w-0 break-words text-right" data-testid={`text-wifi-${network.prefix}-name`}>
                      {project[network.nameKey] || <span className="text-muted-foreground">Not provided</span>}
                    </dd>
                  </div>
                  <div className="flex min-h-9 min-w-0 items-center justify-between gap-3">
                    <dt className="shrink-0 text-muted-foreground">Password</dt>
                    <dd className="min-w-0"><PasswordValue value={project[network.passwordKey]} testId={`wifi-${network.prefix}-password`} /></dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>}
    </div>
  );
}

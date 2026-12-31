import { useEffect, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Plus } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FieldStack } from "@/components/ui/field-stack";
import { Label } from "@/components/ui/label";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, projectsFetch } from "../lib/queryClient";
import type { ProjectAccount } from "@shared/projects/project-accounts";

type AccountList = { enabled: boolean; accounts: ProjectAccount[] };
const icon = { type: "button", size: "sm", variant: "ghost", iconOnly: "always" } as const;

function AccountEditor({ url, account, close }: {
  url: string; account?: ProjectAccount; close: (saved?: boolean) => void;
}) {
  const [service, setService] = useState(account?.service ?? "");
  const [username, setUsername] = useState(account?.username ?? "");
  const [password, setPassword] = useState("");
  const [signInNote, setNote] = useState(account?.signInNote ?? "");
  const [show, setShow] = useState(false);
  const [remove, setRemove] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const body = { service, username, signInNote, ...(password || !account ? { password } : {}) };
      if (account) {
        await apiRequest(remove ? "DELETE" : "PATCH", url + "/" + account.id,
          remove ? { version: account.version } : { ...body, version: account.version });
      } else {
        await apiRequest("POST", url, body);
      }
      close(true);
    } catch (err) {
      setSaving(false);
      setError((err as { status?: number }).status === 409
        ? "This account already exists or has changed. Reopen Passwords to check the latest version."
        : "Could not save this change. Check the details and try again.");
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      <DialogContent viewport="dynamic" className="min-w-0 print:hidden">
        <DialogHeader>
          <DialogTitle>{remove ? "Remove account?" : account ? "Edit account" : "Add account"}</DialogTitle>
          <DialogDescription className="break-words">
            {remove ? "Remove the saved login for " + account?.service + " from this project? This cannot be undone."
              : "Only ProTech OS admins can access these details."}
          </DialogDescription>
        </DialogHeader>
        <form autoComplete="off" onSubmit={e => { e.preventDefault(); void save(); }}>
          <LayoutStack>
            {!remove && <>
              <FieldStack>
                <Label htmlFor="account-service">App or service</Label>
                <Input id="account-service" required maxLength={120} value={service} disabled={saving}
                  placeholder="e.g. Sonos" onChange={e => setService(e.target.value)} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="account-username">Username or email</Label>
                <Input id="account-username" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  maxLength={320} value={username} disabled={saving} onChange={e => setUsername(e.target.value)} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="account-password">{account?.hasPassword ? "New password" : "Password"}</Label>
                <LayoutRow wrap={false}>
                  <Input id="account-password" className="min-w-0 flex-1" autoComplete="new-password" autoCapitalize="none"
                    spellCheck={false} autoCorrect="off" type={show ? "text" : "password"} maxLength={1024}
                    placeholder={account?.hasPassword ? "Leave blank to keep current" : "Optional"}
                    value={password} disabled={saving} onChange={e => setPassword(e.target.value)} />
                  <Button type="button" size="icon" variant="outline" aria-label={show ? "Hide password" : "Show password"}
                    onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</Button>
                </LayoutRow>
              </FieldStack>
              <FieldStack>
                <Label htmlFor="account-note">Sign-in note</Label>
                <Input id="account-note" maxLength={500} value={signInNote} disabled={saving} placeholder="e.g. Sign in with Google"
                  onChange={e => setNote(e.target.value)} />
              </FieldStack>
            </>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter layout="compact">
              {account && !remove && <Button type="button" size="sm" variant="ghost" tone="destructive" className="mr-auto"
                disabled={saving} onClick={() => { setError(""); setRemove(true); }}>Remove</Button>}
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => close()}>Cancel</Button>
              <Button key={remove ? "remove" : "save"} type="submit" size="sm" variant={remove ? "destructive" : "default"}
                disabled={saving || (!remove && (!service.trim() || !(username.trim() || signInNote.trim() || password || account?.hasPassword)))}>
                {saving ? "Saving…" : remove ? "Remove account" : "Save account"}
              </Button>
            </DialogFooter>
          </LayoutStack>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Keep credentials out of query and mutation caches. Fetch only while the panel is open.
export function ProjectAccounts({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const url = "/api/projects/" + projectId + "/accounts";
  const { toast } = useToast();
  const [list, setList] = useState<AccountList | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const [editing, setEditing] = useState<ProjectAccount | "new" | null>(null);
  const [shown, setShown] = useState<{ id: string; password: string } | null>(null);
  const sequence = useRef(0);
  function hide() { sequence.current++; setShown(null); }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    setList(null);
    void projectsFetch(url, { signal, cache: "no-store" }).then(async res => {
      if (!res.ok) throw new Error();
      const data: AccountList = await res.json();
      if (!signal.aborted) setList(data);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => { controller.abort(); sequence.current++; };
  }, [url, revision]);
  useEffect(() => {
    document.addEventListener("visibilitychange", hide);
    const timeout = shown ? window.setTimeout(hide, 30000) : undefined;
    return () => { window.clearTimeout(timeout); document.removeEventListener("visibilitychange", hide); };
  }, [shown]);

  async function read(row: ProjectAccount) {
    const ticket = ++sequence.current;
    const res = await projectsFetch(url + "/" + row.id + "/reveal", { cache: "no-store" });
    if (!res.ok) throw new Error();
    const result = await res.json();
    if (ticket !== sequence.current || result.version !== row.version || !result.password) throw new Error();
    return result.password as string;
  }
  async function reveal(row: ProjectAccount) {
    const visible = row.id === shown?.id;
    hide();
    if (visible) return;
    try { setShown({ id: row.id, password: await read(row) }); }
    catch { toast({ title: "Could not show password", description: "Reopen Passwords and try again." }); }
  }
  async function copy(row: ProjectAccount, field: "username" | "password") {
    try {
      if (field === "username") await navigator.clipboard.writeText(row.username);
      else if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        // WebKit needs the write to begin within the original tap.
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": read(row).then(value => new Blob([value], { type: "text/plain" })),
        })]);
      } else await navigator.clipboard.writeText(await read(row));
      toast({ title: field === "username" ? "Username copied" : "Password copied" });
    } catch { toast({ title: "Could not copy", description: "Select the text and copy it by hand." }); }
  }
  return (
    <LayoutStack space="tight" className="border-t pt-2" data-testid="project-accounts">
      <LayoutRow className="justify-between">
        <h3 className="text-sm font-semibold">Accounts</h3>
        {canEdit && list?.enabled && <Button type="button" variant="ghost" tone="brand" size="sm" inset="compact"
          onClick={() => { hide(); setEditing("new"); }}><Plus />Add account</Button>}
      </LayoutRow>
      {failed ? <LayoutRow><span role="alert" className="text-sm">Could not load accounts.</span>
        <Button variant="link" size="inline" onClick={() => refresh(r => r + 1)}>Retry</Button></LayoutRow>
      : !list ? <p role="status" className="text-sm text-muted-foreground">Loading accounts…</p>
      : !list.enabled ? <p role="status" className="text-sm text-muted-foreground">Account encryption is unavailable.</p>
      : !list.accounts.length ? <p className="text-sm text-muted-foreground">No accounts saved for this project.</p>
      : <ul className="min-w-0 divide-y">
        {list.accounts.map(row => (
          <li key={row.id} className="min-w-0 py-2" data-testid="project-account">
            <LayoutRow wrap={false} space="tight">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <h4 className="text-sm font-medium">{row.service}</h4>
                {row.username && <p className="text-small text-muted-foreground">{row.username}</p>}
                {row.signInNote && <p className="text-small text-muted-foreground">{row.signInNote}</p>}
              </div>
              <LayoutRow wrap={false} space="tight" className="shrink-0">
                {row.hasPassword && (
                  <Button {...icon} title={shown?.id === row.id ? "Hide password" : "Show password"}
                    aria-label={(shown?.id === row.id ? "Hide" : "Show") + " password for " + row.service}
                    onClick={() => void reveal(row)}>{shown?.id === row.id ? <EyeOff /> : <Eye />}</Button>
                )}
                {(row.username || row.hasPassword) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button {...icon} title="Copy" aria-label={"Copy login for " + row.service}><Copy /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {row.username && <DropdownMenuItem onSelect={() => void copy(row, "username")}>Copy username</DropdownMenuItem>}
                      {row.hasPassword && <DropdownMenuItem onSelect={() => void copy(row, "password")}>Copy password</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {canEdit && <Button {...icon} title="Edit account" aria-label={"Edit " + row.service}
                  onClick={() => { hide(); setEditing(row); }}><EditIcon /></Button>}
              </LayoutRow>
            </LayoutRow>
            {shown?.id === row.id && <p className="mt-1 whitespace-pre-wrap break-all font-mono text-sm">{shown.password}</p>}
          </li>
        ))}
      </ul>}
      {editing && <AccountEditor url={url} account={editing === "new" ? undefined : editing}
        close={saved => { setEditing(null); if (saved) refresh(r => r + 1); }} />}
    </LayoutStack>
  );
}

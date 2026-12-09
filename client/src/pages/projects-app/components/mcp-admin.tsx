import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/projects-app/components/ui/card";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Label } from "@/pages/projects-app/components/ui/label";
import { useToast } from "@/pages/projects-app/hooks/use-toast";

type Credential = { id: string; name: string; prefix: string; scopes: string[]; expires_at: string | null; revoked_at: string | null };
type Audit = { id: string; credential_id: string | null; event: string; tool: string | null; outcome: string; created_at: string };
const key = "/api/admin/mcp/credentials";
export function McpAdmin() {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["read"]);
  const [expires, setExpires] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const credentials = useQuery<Credential[]>({ queryKey: [key] });
  const audit = useQuery<Audit[]>({
    queryKey: ["/api/admin/mcp/audit", offset],
    queryFn: async () => (await apiRequest("GET", `/api/admin/mcp/audit?limit=50&offset=${offset}`)).json(),
  });
  function error(e: Error) { toast({ title: "MCP administration failed", description: e.message, variant: "destructive" }); }
  function refresh() {
    void queryClient.invalidateQueries({ queryKey: [key] });
    void queryClient.invalidateQueries({ queryKey: ["/api/admin/mcp/audit"] });
  }
  // The mutation returns no credential secret: it is never put in the React
  // Query mutation cache, localStorage, URLs or persistent client storage.
  const create = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", key, { name, scopes, ...(expires ? { expiresAt: new Date(expires).toISOString() } : {}) });
      const data = await response.json();
      setToken(data.token);
    },
    onSuccess: () => { setName(""); refresh(); },
    onError: error,
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => { await apiRequest("POST", `${key}/${id}/revoke`, {}); },
    onSuccess: refresh, onError: error,
  });
  return <div className="space-y-6">
    <Card>
      <CardHeader><CardTitle>MCP assistant access</CardTitle><CardDescription>
        Streamable HTTP endpoint: <code>{window.location.origin}/mcp</code>. Connect with an Authorization: Bearer header.
        Credentials are independent of browser sessions and stop working if their issuing administrator is disabled or demoted.
      </CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">Grant only the permissions needed. Write can change operational data, upload files, import spreadsheets and invoke integrations; settings controls configuration and user roles/status. Delete additionally requires write (or settings for users and dropdown options). Destructive tools require target-specific confirmation. Files are limited to 5 MiB. Password flows and credential management remain in the app.</p>
        {token ? <div className="rounded-md border border-amber-500 p-4 space-y-3" role="status">
          <h3 className="font-semibold">Copy this credential now — it will never be shown again</h3>
          <p className="text-sm">Store it in your assistant's secret manager. Do not put it in URLs, chat messages or source code.</p>
          <Input aria-label="One-time MCP token" value={token} readOnly autoComplete="off" spellCheck={false} data-testid="mcp-one-time-token" />
          <Button onClick={() => setToken(null)} data-testid="mcp-dismiss-token">I saved it — hide token</Button>
        </div> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
          <div><Label htmlFor="mcp-name">Credential name</Label><Input id="mcp-name" value={name} maxLength={100} required onChange={e => setName(e.target.value)} placeholder="External assistant" /></div>
          <fieldset><legend className="text-sm font-medium mb-2">Scopes</legend><div className="flex gap-5 flex-wrap">
            {["read", "write", "settings", "delete"].map(scope => <label key={scope} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={scopes.includes(scope)} onChange={e => setScopes(e.target.checked ? [...scopes, scope] : scopes.filter(s => s !== scope))} />{scope}
            </label>)}
          </div></fieldset>
          <div><Label htmlFor="mcp-expiry">Expiration (optional, local time)</Label><Input id="mcp-expiry" type="datetime-local" value={expires} onChange={e => setExpires(e.target.value)} /></div>
          <Button type="submit" disabled={create.isPending || !scopes.length || !name.trim()} data-testid="mcp-create">{create.isPending ? "Creating…" : "Create credential"}</Button>
        </form>}
      </CardContent>
    </Card>
    <Card><CardHeader><CardTitle>Credentials</CardTitle><CardDescription>Only prefixes and permissions are retained for display. Revocation is immediate for subsequent requests and tool calls.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {credentials.isLoading && <p>Loading credentials…</p>}
        {credentials.isError && <p role="alert">Unable to load credentials.</p>}
        {credentials.data?.length === 0 && <p className="text-muted-foreground">No MCP credentials created.</p>}
        {credentials.data?.map(c => <div key={c.id} className="flex flex-wrap gap-3 items-center justify-between border rounded-md p-3">
          <div><p className="font-medium">{c.name} <code className="text-sm text-muted-foreground">{c.prefix}…</code></p>
            <p className="text-sm text-muted-foreground">{c.scopes.join(", ")} · {c.revoked_at ? "Revoked" : c.expires_at && new Date(c.expires_at) <= new Date() ? "Expired" : "Active"}{c.expires_at ? ` · Expires ${new Date(c.expires_at).toLocaleString()}` : " · No expiration"}</p></div>
          {!c.revoked_at && <Button variant="destructive" disabled={revoke.isPending} onClick={() => {
            if (window.confirm(`Revoke "${c.name}"? The assistant will immediately lose access.`)) revoke.mutate(c.id);
          }}>Revoke</Button>}
        </div>)}
      </CardContent>
    </Card>
    <Card><CardHeader><CardTitle>MCP activity</CardTitle><CardDescription>Safe metadata only: no tokens, inputs, results, client contacts or authentication records.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        <Button variant="outline" onClick={() => void audit.refetch()}>Refresh</Button>
        {audit.isError && <p role="alert">Unable to load activity.</p>}
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left border-b"><th className="p-2">Time</th><th>Credential</th><th>Operation</th><th>Outcome</th></tr></thead>
          <tbody>{audit.data?.map(row => <tr key={row.id} className="border-b"><td className="p-2 whitespace-nowrap">{new Date(row.created_at).toLocaleString()}</td><td>{credentials.data?.find(c => c.id === row.credential_id)?.name || (row.credential_id ? "Credential" : "Unauthenticated")}</td><td>{row.tool || row.event}</td><td>{row.outcome}</td></tr>)}</tbody>
        </table></div>
        {audit.data?.length === 0 && <p>No activity on this page.</p>}
        <div className="flex gap-2"><Button variant="outline" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</Button><Button variant="outline" disabled={(audit.data?.length || 0) < 50} onClick={() => setOffset(offset + 50)}>Next</Button></div>
      </CardContent>
    </Card>
  </div>;
}
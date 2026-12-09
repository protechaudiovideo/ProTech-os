import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/inventory-app/components/ui/card";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Label } from "@/pages/inventory-app/components/ui/label";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";

interface TokenRecord {
  id: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  ownerName: string;
}

export function McpAccessCard() {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const endpoint = `${window.location.origin}/mcp`;
  const { data: tokens = [], isLoading, isError } = useQuery<TokenRecord[]>({
    queryKey: ["/api/mcp/tokens"],
  });
  const create = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/mcp/tokens", { name: name.trim(), days: 90 })).json(),
    onSuccess: (data) => {
      setToken(data.token);
      setName("");
      queryClient.invalidateQueries({ queryKey: ["/api/mcp/tokens"] });
    },
    onError: (error) => toast({ title: "Could not create MCP token", description: error.message, variant: "destructive" }),
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/mcp/tokens/${id}`),
    onSuccess: () => {
      setRevokeId(null);
      setToken("");
      queryClient.invalidateQueries({ queryKey: ["/api/mcp/tokens"] });
      toast({ title: "MCP access revoked" });
    },
    onError: (error) => toast({ title: "Could not revoke token", description: error.message, variant: "destructive" }),
  });

  return (
    <Card data-testid="card-mcp-access">
      <CardHeader>
        <CardTitle className="text-lg">MCP Access</CardTitle>
        <CardDescription>
          Connect an AI assistant to inventory tools using Streamable HTTP.
          Sign in with OAuth in supported clients, or create a manual token below.
          All connections inherit your current role.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="mcp-endpoint">MCP server URL</Label>
          <Input id="mcp-endpoint" readOnly value={endpoint} data-testid="input-mcp-endpoint" />
          <p className="text-xs text-muted-foreground">
            When connecting outside this preview, use your published app’s URL ending in /mcp.
            Cursor can discover OAuth sign-in automatically. Manual tokens expire after 90 days;
            configure their Authorization header as Bearer followed by your token.
            OAuth access expires after 30 days and renews automatically for up to one year.
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          Admin tokens can create, modify and delete inventory, manage users and configure integrations.
          Only share tokens with trusted clients. Changes use the same audit history as the app.
        </p>
        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-2">
            <Label htmlFor="mcp-token-name">Connection name</Label>
            <Input id="mcp-token-name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)}
              placeholder="My AI assistant" data-testid="input-mcp-token-name" />
          </div>
          <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate()} data-testid="button-create-mcp-token">
            {create.isPending ? "Creating…" : "Create token"}
          </Button>
        </div>
        {token && (
          <div className="space-y-2 rounded-md border p-3">
            <Label htmlFor="mcp-new-token">Copy this token now — it is shown only once</Label>
            <Input id="mcp-new-token" readOnly value={token} onFocus={(event) => event.target.select()}
              autoComplete="off" data-testid="input-new-mcp-token" />
            <Button variant="outline" size="sm" onClick={async () => {
              try {
                await navigator.clipboard.writeText(token);
                toast({ title: "Token copied" });
              } catch {
                toast({ title: "Select and copy the token manually", variant: "destructive" });
              }
            }}>Copy token</Button>
            <Button variant="ghost" size="sm" onClick={() => setToken("")}>Hide token</Button>
          </div>
        )}
        {isLoading && <p className="text-sm text-muted-foreground">Loading connections…</p>}
        {isError && <p className="text-sm text-destructive">Could not load MCP connections.</p>}
        {!isLoading && !isError && tokens.length === 0 && <p className="text-sm text-muted-foreground">No MCP connections yet.</p>}
        {tokens.map((record) => {
          const inactive = !!record.revokedAt || new Date(record.expiresAt).getTime() < Date.now();
          return (
            <div key={record.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{record.name}</p>
                {record.name.startsWith("OAuth: ") && <p className="text-xs text-muted-foreground">Authorized by {record.ownerName}</p>}
                <p className="text-xs text-muted-foreground">
                  {record.revokedAt ? "Revoked" : inactive ? "Expired" : `Expires ${new Date(record.expiresAt).toLocaleDateString()}`}
                </p>
              </div>
              {!inactive && (
                revokeId === record.id ? (
                  <div className="flex gap-2">
                    <Button size="sm" variant="destructive" disabled={revoke.isPending} onClick={() => revoke.mutate(record.id)}>
                      Confirm revoke
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setRevokeId(null)}>Cancel</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setRevokeId(record.id)} data-testid={`button-revoke-mcp-${record.id}`}>
                    Revoke
                  </Button>
                )
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

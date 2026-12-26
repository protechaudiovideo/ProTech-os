import { DisclosureSummary } from '@/components/ui/disclosure';
import { useIsPhone } from '@/components/ds/use-phone';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clipboard, KeyRound, Plug, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { formatInstant } from '@shared/proposals/dates';
import { ButtonLink, Badge, Banner, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Select, useToast } from '../../components/ui';
import { apiFetch, errorMessage } from '../../lib/api';
import './agents.css';

interface TokenSummary {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
interface ToolInfo {
  name: string;
  title: string;
  description: string;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}
interface AgentInfo {
  name: string;
  version: string;
  mcp: { endpoint: string; transport: string; protocolVersions: { modern: string[]; legacy: string[] }; authentication: string };
  tools: ToolInfo[];
  boundaries: string[];
  guidance: string;
}

function CopyBlock({ text, label }: { text: string; label: string }) {
  const phone = useIsPhone();
  const toast = useToast();
  return (
    <div className="copyblock">
      <pre aria-label={label}>{text}</pre>
      <Button
        size="s"
        iconOnly={!phone}
        variant="ghost"
        aria-label={`Copy ${label}`}
        icon={<Clipboard aria-hidden />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            toast.show({ kind: 'success', message: `${label} copied` });
          } catch {
            toast.show({ kind: 'error', message: 'Copy failed — select the text and copy it manually.' });
          }
        }}
      >
        {phone && 'Copy'}
      </Button>
    </div>
  );
}

interface CheckStep {
  label: string;
  ok: boolean;
  detail: string;
}

/** Calls ProTech OS's agent endpoints exactly as a bot would (Bearer token; not through the Proposals API). */
async function runCheck(token: string): Promise<CheckStep[]> {
  const auth = { Authorization: `Bearer ${token.trim()}` };
  const steps: CheckStep[] = [];
  const call = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(path, { ...init, headers: { ...auth, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) } });
    const text = await r.text();
    const body = text ? JSON.parse(text) : null;
    if (!r.ok) throw new Error(body?.error?.message ?? body?.message ?? `HTTP ${r.status}`);
    return body;
  };
  try {
    const tools = (await call('/api/agent/tools')) as Array<{ name: string }>;
    const mine = tools.filter((t) => t.name.startsWith('proposals_'));
    steps.push({ label: 'REST: tools this token can use (GET /api/agent/tools)', ok: mine.length > 0, detail: mine.length ? `${mine.length} Proposals tools` : 'No Proposals tools: give the token the proposals:read or proposals:write scope.' });
    if (!mine.length) return steps;
  } catch (e) {
    steps.push({ label: 'REST: tools this token can use (GET /api/agent/tools)', ok: false, detail: errorMessage(e) });
    return steps;
  }
  try {
    const res = (await call('/api/agent/tools/proposals_workspace', { method: 'POST', body: '{}' })) as { result: { revision: number; company: { name: string }; clients: unknown[] } };
    steps.push({ label: 'REST: proposals_workspace call', ok: true, detail: `Read "${res.result.company.name}" at revision ${res.result.revision} (${res.result.clients.length} clients)` });
  } catch (e) {
    steps.push({ label: 'REST: proposals_workspace call', ok: false, detail: errorMessage(e) });
  }
  try {
    const r = await fetch('/mcp', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const text = await r.text();
    const json = text.trim().startsWith('{')
      ? JSON.parse(text)
      : JSON.parse(
          text
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5))
            .join(''),
        );
    if (json.result?.tools) steps.push({ label: 'MCP: tools/list over POST /mcp', ok: true, detail: `${json.result.tools.length} tools returned` });
    else steps.push({ label: 'MCP: tools/list over POST /mcp', ok: false, detail: json.error?.message ?? `HTTP ${r.status}` });
  } catch (e) {
    steps.push({ label: 'MCP: tools/list over POST /mcp', ok: false, detail: errorMessage(e) });
  }
  return steps;
}

/** Fieldline's tool names as ProTech OS lists them. */
const toolName = (name: string) => name.replace(/^fieldline_/, 'proposals_');

export default function AgentConnections() {
  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;
  const info = useQuery({ queryKey: ['agent-info'], queryFn: ({ signal }) => apiFetch<AgentInfo>('/api/agent', { signal }) });
  const me = useQuery({ queryKey: ['protech-me'], queryFn: async () => (await (await fetch('/api/auth/state')).json()) as { user?: { isAdmin?: boolean } | null } });
  const isAdmin = !!me.data?.user?.isAdmin;
  const [clientKind, setClientKind] = useState('Claude Code');
  const [checkToken, setCheckToken] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckStep[] | null>(null);

  const claudeCmd = `claude mcp add --transport http protech-os ${mcpUrl} \\\n  --header "Authorization: Bearer $PROTECH_OS_TOKEN"`;
  const codexToml = `# ~/.codex/config.toml\n[mcp_servers.protech-os]\nurl = "${mcpUrl}"\nbearer_token_env_var = "PROTECH_OS_TOKEN"`;
  const curlEx = `curl -s ${origin}/api/agent/tools/proposals_workspace \\\n  -H "Authorization: Bearer $PROTECH_OS_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{}'`;
  const exampleTask =
    'Use the Plaud connector to find my call recording for <client> from <date>. Fetch the COMPLETE finished transcript (follow every next_cursor page). Then use ProTech OS Proposals: call proposals_workspace, import the transcript with proposals_import_transcript (sourceKind "plaud-mcp", sourceId = the Plaud file ID) on the matching opportunity, search proposals_catalog for the equipment discussed, and create a draft with proposals_draft_proposal citing a segmentId and exact quote for every item. Save a draft only — do not present, approve, send, charge or order anything. Tell me the quote number and anything you were unsure about.';

  return (
    <div className="stack-l" style={{ maxWidth: 1100 }}>
      <PageHeader title="Agent connections" sub="Let GrokBot, Claude Code, Codex or another authorized agent read Proposals and prepare draft proposals through the same services as this app." />

      <section className="card" aria-labelledby="conn-h">
        <div className="card-head">
          <h2 id="conn-h" className="row" style={{ gap: 6 }}>
            <Plug size={16} aria-hidden /> Connection
          </h2>
        </div>
        <div className="card-body stack">
          <div className="stack">
            <div className="stack" style={{ gap: 6 }}>
              <span className="field-label">MCP server URL</span>
              <CopyBlock text={mcpUrl} label="MCP URL" />
              <span className="xs muted">The one ProTech OS MCP endpoint (Streamable HTTP). Proposals tools are named proposals_*.</span>
            </div>
            <details><DisclosureSummary className="field-label">REST endpoint</DisclosureSummary>
            <div className="stack" style={{ gap: 6 }}>
              <span className="field-label">REST equivalent</span>
              <CopyBlock text={`${origin}/api/agent/tools`} label="REST URL" />
              <span className="xs muted">GET for the tool list; POST /api/agent/tools/&lt;name&gt; with the arguments to call one.</span>
            </div>
            </details>
          </div>
          <Banner kind="info">
            A URL alone grants nothing: every tool call needs a ProTech OS bot token. For Proposals the token needs the proposals:read scope (read tools) or proposals:write (draft tools), and its user needs Proposals access. The tools never reach sign-in, settings, payments or accounting.
          </Banner>
          {origin.startsWith('http://') && !/localhost|127\.0\.0\.1/.test(origin) ? (
            <Banner kind="warn">This server is not on HTTPS. Use HTTPS before connecting agents over a network.</Banner>
          ) : null}
        </div>
      </section>

      <section className="card" aria-labelledby="tok-h">
        <div className="card-head">
          <h2 id="tok-h" className="row" style={{ gap: 6 }}>
            <KeyRound size={16} aria-hidden /> Agent tokens
          </h2>
          {isAdmin && (
            <ButtonLink variant="primary" size="s"><a href="/admin/tokens">
              Open bot tokens
            </a></ButtonLink>
          )}
        </div>
        <div className="card-body stack small">
          <p>
            Agents use ProTech OS bot tokens, created and revoked under Admin → Bot tokens. Create one token per agent or device so you can revoke them independently, and give it only the scopes it needs.
          </p>
          {!isAdmin && <p className="muted">Ask an admin to create a token for your agent.</p>}
        </div>
      </section>

      <section className="card" aria-labelledby="setup-h">
        <div className="card-head">
          <h2 id="setup-h">Connect a client</h2>
        </div>
        <div className="card-body stack">
          <p className="small">Store the token in an environment variable (never paste it into a chat or commit it), then add the server:</p>
          <label className="field-label grid min-w-0 gap-1.5">Client
            <Select value={clientKind} onChange={e => setClientKind(e.target.value)}>
              <option>Claude Code</option>
              <option>Codex CLI</option>
              <option>REST</option>
            </Select>
          </label>
          <CopyBlock text={clientKind === 'Claude Code' ? claudeCmd : clientKind === 'Codex CLI' ? codexToml : curlEx} label={clientKind + ' example'} />
          <Banner kind="warn" title="ChatGPT connectors and other OAuth-only clients">
            ChatGPT custom connectors cannot send a static token; they require an OAuth 2.1 authorization server, which this release does not include. Use Claude Code, Codex or another client that supports custom headers. No client is marked tested until you run a real round trip.
          </Banner>
        </div>
      </section>

      <section className="card" aria-labelledby="check-h">
        <div className="card-head">
          <h2 id="check-h" className="row" style={{ gap: 6 }}>
            <ShieldCheck size={16} aria-hidden /> Check agent API
          </h2>
        </div>
        <div className="card-body stack">
          <p className="small muted">Paste a bot token to make the same authenticated calls an agent would. The token stays in this page’s memory only and is never saved.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="Bot token" className="grow">
              {(p) => <Input {...p} type="password" autoComplete="off" value={checkToken} onChange={(e) => setCheckToken(e.target.value)} placeholder="Paste a bot token" />}
            </Field>
            <Button
              variant="primary"
              pending={checking}
              disabled={checkToken.trim().length < 20}
              onClick={async () => {
                setChecking(true);
                setCheckResult(null);
                try {
                  setCheckResult(await runCheck(checkToken));
                } finally {
                  setChecking(false);
                }
              }}
            >
              Run check
            </Button>
          </div>
          {checkResult && (
            <ul className="check-list" aria-live="polite">
              {checkResult.map((s, i) => (
                <li key={i} className={s.ok ? 'ok' : 'bad'}>
                  {s.ok ? <CheckCircle2 aria-hidden /> : <XCircle aria-hidden />}
                  <div>
                    <div style={{ fontWeight: 650 }}>{s.label}</div>
                    <div className="xs">{s.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="tools-h">
        <div className="card-head">
          <h2 id="tools-h">Tools and boundaries</h2>
          <span className="xs muted">{info.data ? `${info.data.tools.length} tools · v${info.data.version}` : ''}</span>
        </div>
        {info.isLoading ? (
          <div className="card-body">
            <Loading rows={3} />
          </div>
        ) : info.isError ? (
          <ErrorState error={info.error} onRetry={() => info.refetch()} />
        ) : (
          <div className="card-body stack">
            <ul className="tool-list">
              {info.data!.tools.map((t) => (
                <li key={t.name}>
                  <div className="row" style={{ gap: 6 }}>
                    <code className="mono">{toolName(t.name)}</code>
                    {t.annotations.readOnlyHint ? <Badge tone="info">Read-only</Badge> : <Badge tone="primary">Writes drafts</Badge>}
                    {t.annotations.idempotentHint && !t.annotations.readOnlyHint && <Badge plain>Idempotent by requestId</Badge>}
                    {t.annotations.destructiveHint === false && !t.annotations.readOnlyHint && <Badge plain>Non-destructive</Badge>}
                  </div>
                  <p className="xs muted">{t.description}</p>
                </li>
              ))}
            </ul>
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>
                Agents cannot
              </div>
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {info.data!.boundaries.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="plaud-h">
        <div className="card-head">
          <h2 id="plaud-h">Plaud call recordings</h2>
        </div>
        <div className="card-body stack small">
          <ol className="stack" style={{ margin: 0, paddingLeft: 18 }}>
            <li>
              Connect your agent to Plaud separately using Plaud’s official connector (remote server <span className="mono">https://mcp.plaud.ai/mcp</span>, OAuth sign-in with your Plaud account — see Plaud’s MCP documentation). ProTech OS never signs in to Plaud and does not poll your recordings.
            </li>
            <li>Make sure the recording has finished transcribing and synced (Plaud Cloud Sync) before asking the agent to fetch it.</li>
            <li>The agent must retrieve the complete transcript — Plaud returns long transcripts in pages; it must follow every next_cursor.</li>
            <li>Import with proposals_import_transcript using sourceKind “plaud-mcp” and the Plaud file/recording ID as sourceId, so re-imports are recognized and changed text is refused.</li>
            <li>Draft with proposals_draft_proposal, then review the draft, preview, and present it yourself here.</li>
          </ol>
          <p className="xs muted">Plaud details were checked against Plaud’s documentation on Nov 18, 2026; confirm them in Plaud’s current instructions before connecting.</p>
          <div className="field-label">Example request to your agent</div>
          <CopyBlock text={exampleTask} label="Example agent request" />
        </div>
      </section>

    </div>
  );
}

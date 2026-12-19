// Claude in Projects (cut list A11, Ben Dec 14 2026): the AI technician checklist (PRJ-029..032) and the AI manual
// identification (PRJ-107) moved from OpenAI to Claude, so ProTech OS has one AI provider. Same client and key handling
// as the consultations drafter and the parking-ticket reader: the official Anthropic TypeScript SDK; the key from
// ANTHROPIC_API_KEY (or the one pasted on Admin → Integrations, sealed); model claude-opus-5-5 unless
// ANTHROPIC_PROPOSAL_MODEL says otherwise; adaptive thinking with an explicit effort; server-side refusal fallbacks;
// streamed and read with finalMessage(). The answer is structured output (a JSON schema); each caller still validates
// it before use.
// The client is injectable (setProjectsClaude): server tests pass a fake that returns fixed JSON, so no test reaches
// the API.
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { getDb } from "../db";
import { FALLBACK_BETA, mapClaudeError } from "../proposals/consultations/drafter";
import { draftModel, resolveKey } from "../proposals/consultations/settings";

export type ProjectsClaudeMessage = Anthropic.Beta.Messages.BetaMessage;
export type ProjectsClaudeParams = BetaMessageStreamParams;

/** The one call Projects makes. The real one streams and returns finalMessage(); tests pass a fake. */
export interface ProjectsClaude {
  send(params: ProjectsClaudeParams, signal: AbortSignal): Promise<ProjectsClaudeMessage>;
}

function sdkClaude(apiKey: string): ProjectsClaude {
  const client = new Anthropic({ apiKey, maxRetries: 2 });
  return { send: (params, signal) => client.beta.messages.stream(params, { signal }).finalMessage() };
}

let override: ProjectsClaude | null = null;
/** Tests: a fake Claude (null restores the real one). */
export function setProjectsClaude(c: ProjectsClaude | null) {
  override = c;
}

/** The Claude client to use, or null when no key is set. */
export async function projectsClaude(): Promise<ProjectsClaude | null> {
  if (override) return override;
  const key = await resolveKey(getDb(), "claude");
  return key ? sdkClaude(key) : null;
}

export class ClaudeNotConfiguredError extends Error {}

export interface JsonRequest {
  system: string;
  user: string;
  /** JSON schema for output_config.format (no length or count limits: the caller validates those). */
  schema: Record<string, unknown>;
  effort: "low" | "medium" | "high";
  maxTokens?: number;
  timeoutMs?: number;
}

/**
 * One Claude call that must answer with JSON matching `schema`. Returns the answer's text (empty when Claude wrote
 * none). Throws ClaudeNotConfiguredError without a key, and a plain Error for a refusal, a cut-off answer or an API
 * failure.
 */
export async function askClaudeForJson(req: JsonRequest): Promise<string> {
  const claude = await projectsClaude();
  if (!claude) throw new ClaudeNotConfiguredError("This AI service is disabled.");
  let msg: ProjectsClaudeMessage;
  try {
    msg = await claude.send({
      model: draftModel(),
      max_tokens: req.maxTokens ?? 16_000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: req.effort, format: { type: "json_schema", schema: req.schema } },
      system: [{ type: "text", text: req.system }],
      messages: [{ role: "user", content: req.user }],
    }, AbortSignal.timeout(req.timeoutMs ?? 120_000));
  } catch (err) {
    const e = mapClaudeError(err);
    throw new Error(e.message
      .replace("Drafting", "The AI request")
      .replace(" Check the Claude key on Admin → Integrations → Plaud recorder.", " Check the Claude key (Admin → Integrations)."));
  }
  if (msg.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (msg.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off");
  return msg.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}

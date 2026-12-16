// The consultation drafter (CNS-040..CNS-049): Claude (official Anthropic TypeScript SDK) reads the transcript and
// builds the draft through ProTech OS tools in a manual tool-use loop:
//  - model claude-opus-5-5 unless ANTHROPIC_PROPOSAL_MODEL says otherwise; adaptive thinking with an explicit effort;
//  - streamed requests read with finalMessage(); strict tool schemas, inputs streamed eagerly and validated here;
//  - no forced tool_choice (the prompt asks for the tools); server-side refusal fallbacks ("default" routing);
//  - Ben's "draft again" notes go in as an operator (system) message, never mixed into the transcript;
//  - a turn cap, a wall-clock budget and a token budget; usage (tokens and an estimated cost) is returned.
// The Claude client is injectable: tests pass a fake that calls the tools, so nothing in a test reaches the API.
import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { DraftPlan, TranscriptSegmentRow } from '@shared/schema/consultations';
import { DRAFTER_SYSTEM, operatorMessage, transcriptMessage } from './prompt';
import { DRAFT_TOOLS, DraftState, runDraftTool, ToolRejected, type DraftToolDeps } from './draft-tools';
import type { DraftEffort } from './settings';

export type DrafterMessage = Anthropic.Beta.Messages.BetaMessage;
export type DrafterParams = BetaMessageStreamParams;

/** The one call the drafter makes. The real one streams and returns finalMessage(); tests pass a fake. */
export interface DrafterClaude {
  send(params: DrafterParams, signal: AbortSignal): Promise<DrafterMessage>;
}

export function sdkClaude(apiKey: string): DrafterClaude {
  const client = new Anthropic({ apiKey, maxRetries: 2 });
  return {
    send: (params, signal) => client.beta.messages.stream(params, { signal }).finalMessage(),
  };
}

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface DrafterLimits {
  maxTurns: number;
  /** Wall-clock budget for the whole run. */
  timeBudgetMs: number;
  /** Output tokens across all turns. */
  outputTokenBudget: number;
  /** Input tokens (uncached + cache writes + cache reads) across all turns. */
  inputTokenBudget: number;
  maxTokensPerTurn: number;
}

export const DEFAULT_LIMITS: DrafterLimits = {
  maxTurns: 40,
  timeBudgetMs: 240_000,
  outputTokenBudget: 150_000,
  inputTokenBudget: 4_000_000,
  maxTokensPerTurn: 32_000,
};

export interface DrafterUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Estimated, in hundredths of a cent. */
  costMicroCents: number;
}

export interface DrafterOutcome {
  /** finished: the model called finish; unfinished: it stopped without finish; stopped: a budget ran out; refused. */
  status: 'finished' | 'unfinished' | 'stopped' | 'refused';
  reason: string | null;
  plan: DraftPlan;
  model: string;
  usage: DrafterUsage;
  toolCalls: number;
  rejectedCalls: number;
  turns: number;
  ms: number;
  log: Array<{ tool: string; ok: boolean; note: string }>;
}

/** A failure that stops the run; `retryable` says whether trying again later can help. */
export class DrafterError extends Error {
  constructor(message: string, public retryable: boolean, public usage?: DrafterUsage) {
    super(message);
  }
}

// $ per million tokens (Claude Opus 5.5 list prices; used as the estimate for any model).
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const microCents = (tokens: number, dollarsPerM: number) => Math.round((tokens * dollarsPerM * 10_000) / 1_000_000);

function addUsage(u: DrafterUsage, m: DrafterMessage) {
  const input = m.usage?.input_tokens ?? 0;
  const output = m.usage?.output_tokens ?? 0;
  const read = m.usage?.cache_read_input_tokens ?? 0;
  const write = m.usage?.cache_creation_input_tokens ?? 0;
  u.inputTokens += input;
  u.outputTokens += output;
  u.cacheReadTokens += read;
  u.cacheWriteTokens += write;
  u.costMicroCents += microCents(input, PRICE.input) + microCents(output, PRICE.output) + microCents(read, PRICE.cacheRead) + microCents(write, PRICE.cacheWrite);
}

type Block = DrafterMessage['content'][number];

/**
 * The assistant turn to send back. After a mid-output fallback, blocks of the declined attempt that came before the
 * last fallback block (its thinking and tool calls) are left out; text and everything after the boundary stay, and
 * the fallback block stays where it was.
 */
export function echoContent(content: Block[]): Block[] {
  let last = -1;
  content.forEach((b, i) => { if (b.type === 'fallback') last = i; });
  if (last < 0) return content;
  return content.filter((b, i) => i >= last || b.type === 'text');
}

/** Typed SDK errors → a plain reason and whether to try again later. */
export function mapClaudeError(err: unknown): DrafterError {
  if (err instanceof DrafterError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new DrafterError('Claude refused the key. Check the Claude key on Admin → Integrations → Plaud recorder.', false);
  }
  if (err instanceof Anthropic.NotFoundError) return new DrafterError('Claude says the model is not available to this account. Check ANTHROPIC_PROPOSAL_MODEL.', false);
  if (err instanceof Anthropic.RateLimitError) return new DrafterError('Claude is busy (rate limit). It will be tried again.', true);
  if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) return new DrafterError('Drafting took longer than allowed. It will be tried again.', true);
  if (err instanceof Anthropic.APIConnectionError) return new DrafterError('ProTech OS could not reach Claude. It will be tried again.', true);
  if (err instanceof Anthropic.BadRequestError) return new DrafterError(`Claude rejected the request: ${err.message.slice(0, 300)}`, false);
  if (err instanceof Anthropic.InternalServerError) return new DrafterError('Claude had a temporary problem. It will be tried again.', true);
  if (err instanceof Anthropic.APIError) return new DrafterError(`Claude answered with an error (${err.status ?? 'unknown'}). It will be tried again.`, true);
  return new DrafterError(`Drafting failed: ${err instanceof Error ? err.message.slice(0, 300) : 'unknown error'}`, true);
}

export interface DraftInput {
  title: string;
  recordedAt: Date | null;
  durationSeconds: number | null;
  segments: TranscriptSegmentRow[];
  transcript: string | null;
  summary: string | null;
  operatorNotes: string | null;
}

export async function runDrafter(
  claude: DrafterClaude,
  deps: DraftToolDeps,
  input: DraftInput,
  opts: { model: string; effort: DraftEffort; limits?: Partial<DrafterLimits>; now?: () => number },
): Promise<DrafterOutcome> {
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const now = opts.now ?? Date.now;
  const started = now();
  const deadline = started + limits.timeBudgetMs;
  const state = new DraftState(deps, input.title);
  const usage: DrafterUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroCents: 0 };
  const log: DrafterOutcome['log'] = [];
  let toolCalls = 0;
  let rejectedCalls = 0;
  let model = opts.model;
  let turns = 0;
  let retries = 0;

  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: transcriptMessage(input) }];
  if (input.operatorNotes?.trim()) messages.push({ role: 'system', content: operatorMessage(input.operatorNotes) });

  const done = (status: DrafterOutcome['status'], reason: string | null): DrafterOutcome => ({
    status, reason, plan: state.plan(), model, usage, toolCalls, rejectedCalls, turns, ms: now() - started, log,
  });

  while (true) {
    if (turns >= limits.maxTurns) return done('stopped', `Stopped after ${limits.maxTurns} rounds with Claude. Review what was drafted.`);
    const left = deadline - now();
    if (left <= 5_000) return done('stopped', 'Stopped at the time limit. Review what was drafted.');
    if (usage.outputTokens >= limits.outputTokenBudget || usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens >= limits.inputTokenBudget) {
      return done('stopped', 'Stopped at the token budget. Review what was drafted.');
    }
    turns += 1;
    let msg: DrafterMessage;
    try {
      msg = await claude.send(
        {
          model: opts.model,
          max_tokens: limits.maxTokensPerTurn,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: opts.effort },
          cache_control: { type: 'ephemeral' },
          system: [{ type: 'text', text: DRAFTER_SYSTEM }],
          tools: DRAFT_TOOLS,
          messages,
        },
        AbortSignal.timeout(left),
      );
      retries = 0;
    } catch (err) {
      // Typed API errors stop the run. Anything else (a tool input the stream could not parse, a dropped
      // connection) re-issues the same turn, at most twice in a row.
      if (err instanceof Anthropic.APIError || retries >= 2) throw Object.assign(mapClaudeError(err), { usage });
      retries += 1;
      continue;
    }
    addUsage(usage, msg);
    model = msg.model || model;
    if (msg.stop_reason === 'refusal') {
      return done('refused', 'Claude declined to draft from this recording. Draft it by hand from the transcript.');
    }
    const content = echoContent(msg.content);
    messages.push({ role: 'assistant', content: content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
    if (msg.stop_reason === 'pause_turn') continue;
    const calls = content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use');
    if (!calls.length) return done(state.finished ? 'finished' : 'unfinished', state.finished ? null : 'Claude stopped without finishing the draft. Review it.');

    const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      toolCalls += 1;
      if (msg.stop_reason === 'max_tokens') {
        // A tool input cut off at the output limit can still parse as a smaller object: never run it.
        rejectedCalls += 1;
        log.push({ tool: call.name, ok: false, note: 'cut off at the output limit' });
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: 'Your output was cut off before this call was complete. Make the call again.' });
        continue;
      }
      try {
        const out = await runDraftTool(state, call.name, call.input);
        log.push({ tool: call.name, ok: true, note: noteFor(call.name, call.input) });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out) });
      } catch (err) {
        if (!(err instanceof ToolRejected)) throw err;
        rejectedCalls += 1;
        log.push({ tool: call.name, ok: false, note: err.message.slice(0, 200) });
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: err.message });
      }
    }
    if (state.finished) return done('finished', null);
    messages.push({ role: 'user', content: results });
  }
}

function noteFor(tool: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>;
  if (tool === 'search_catalog') return `“${String(a.query ?? '').slice(0, 80)}”`;
  if (tool === 'add_line') return `${String(a.quantity ?? '')} × ${String(a.productId ?? '').slice(0, 40)} in ${String(a.room ?? '').slice(0, 60)}`;
  if (tool === 'add_labor') return `${String(a.hours ?? '')} h ${String(a.description ?? '').slice(0, 60)}`;
  if (tool === 'add_open_question') return String(a.question ?? '').slice(0, 120);
  if (tool === 'add_room') return String(a.name ?? '').slice(0, 60);
  return '';
}

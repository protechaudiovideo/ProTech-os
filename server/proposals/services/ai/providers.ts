import { anthropicEnabled } from '../../anthropic-policy';
import type { AppConfig } from '../../config';
import type { FetchFn } from '../../context';
import { AppError } from '../../http/errors';
import { ANALYSIS_JSON_SCHEMA, rawAnalysisSchema, type RawAnalysis } from './schema';

/**
 * Server-side AI provider adapters for transcript analysis. Keys stay on the server.
 * Model names come only from configuration (OPENAI_PROPOSAL_MODEL / ANTHROPIC_PROPOSAL_MODEL);
 * nothing assumes a particular model exists.
 *
 * Both adapters use the providers' documented HTTP APIs with an injectable fetch so failure
 * modes can be tested with intercepted transports (see docs/PROVIDER_NOTES.md):
 * - OpenAI Responses API: text.format json_schema strict + store:false.
 * - Anthropic Messages API: output_config.format json_schema, anthropic-version 2026-10-21.
 * (The official @anthropic-ai/sdk / openai packages also accept a custom fetch; they are not
 * installed in this baseline, so the adapters call the HTTP APIs directly.)
 */

export type ProviderName = 'openai' | 'anthropic';

export interface AiReadiness {
  configured: boolean;
  provider: ProviderName | null;
  model: string | null;
  status: 'ready' | 'setup_required' | 'disabled';
  message: string;
}

export function aiReadiness(config: AppConfig): AiReadiness {
  const ai = config.ai;
  if (ai.provider === 'none') {
    return { configured: false, provider: null, model: null, status: 'disabled', message: 'In-app AI analysis is turned off (AI_PROVIDER=none). Import transcripts and use a connected agent or manual quoting.' };
  }
  const want: ProviderName | undefined = ai.provider ?? (ai.openaiKey ? 'openai' : ai.anthropicKey ? 'anthropic' : undefined);
  if (want === 'openai') {
    if (!ai.openaiKey || !ai.openaiModel)
      return {
        configured: false,
        provider: 'openai',
        model: ai.openaiModel ?? null,
        status: 'setup_required',
        message: `Setup required: set ${!ai.openaiKey ? 'OPENAI_API_KEY' : ''}${!ai.openaiKey && !ai.openaiModel ? ' and ' : ''}${!ai.openaiModel ? 'OPENAI_PROPOSAL_MODEL (a model your account can use with structured outputs)' : ''} on the server.`,
      };
    return { configured: true, provider: 'openai', model: ai.openaiModel, status: 'ready', message: `OpenAI Responses API with model ${ai.openaiModel}.` };
  }
  if (want === 'anthropic') {
    if (!anthropicEnabled()) {
      return { configured: false, provider: null, model: null, status: 'disabled', message: 'Automatic analysis is off. You can still import transcripts and quote manually.' };
    }
    if (!ai.anthropicKey || !ai.anthropicModel)
      return {
        configured: false,
        provider: 'anthropic',
        model: ai.anthropicModel ?? null,
        status: 'setup_required',
        message: `Setup required: set ${!ai.anthropicKey ? 'ANTHROPIC_API_KEY' : ''}${!ai.anthropicKey && !ai.anthropicModel ? ' and ' : ''}${!ai.anthropicModel ? 'ANTHROPIC_PROPOSAL_MODEL (a Claude model with structured outputs)' : ''} on the server.`,
      };
    return { configured: true, provider: 'anthropic', model: ai.anthropicModel, status: 'ready', message: `Anthropic Messages API with model ${ai.anthropicModel}.` };
  }
  return {
    configured: false,
    provider: null,
    model: null,
    status: 'setup_required',
    message: 'Setup required: configure AI_PROVIDER plus OPENAI_API_KEY/OPENAI_PROPOSAL_MODEL. Importing, manual quoting and connected agents work without it.',
  };
}

export interface ProviderRequest {
  instructions: string;
  input: string;
  timeoutMs: number;
}

export interface ProviderResult {
  raw: RawAnalysis;
  provider: ProviderName;
  model: string;
  responseId?: string;
}

const fail = (status: number, code: string, message: string, retryable: boolean) => new AppError(status, code, message, { retryable });

function mapHttpFailure(provider: string, status: number): AppError {
  if (status === 401 || status === 403) return fail(502, 'provider_auth', `${provider} rejected the configured API key or the key lacks access to the configured model. Check the server configuration.`, false);
  if (status === 404) return fail(502, 'provider_model_unavailable', `${provider} reported that the configured model is not available to this account. Check the model setting.`, false);
  if (status === 429) return fail(429, 'provider_rate_limited', `${provider} rate limit or quota reached. Wait and try again, or check your plan.`, true);
  if (status === 408 || status === 504) return fail(504, 'provider_timeout', `${provider} timed out. Try again.`, true);
  if (status === 529 || status >= 500) return fail(503, 'provider_unavailable', `${provider} is temporarily unavailable or overloaded. Try again shortly.`, true);
  if (status === 400 || status === 422) return fail(502, 'provider_request_rejected', `${provider} rejected the analysis request. Check the configured model supports structured outputs.`, false);
  return fail(502, 'provider_error', `${provider} returned an unexpected error (${status}).`, true);
}

async function post(fetchFn: FetchFn, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, provider: string): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') throw fail(504, 'provider_timeout', `${provider} did not respond within ${Math.round(timeoutMs / 1000)} seconds. The transcript is saved; try again.`, true);
    throw fail(503, 'provider_unreachable', `Fieldline could not reach ${provider}. Check network access and try again.`, true);
  }
  let json: unknown = null;
  const text = await res.text().catch(() => '');
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function parseOutput(provider: string, text: string): RawAnalysis {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw fail(502, 'provider_invalid_output', `${provider} returned output that was not valid JSON. Nothing was saved; try again.`, true);
  }
  const parsed = rawAnalysisSchema.safeParse(obj);
  if (!parsed.success) throw fail(502, 'provider_invalid_output', `${provider} returned JSON that did not match the analysis schema. Nothing was saved; try again.`, true);
  return parsed.data;
}

// ---------------------------------------------------------------------------
// OpenAI Responses API
// ---------------------------------------------------------------------------
export async function callOpenAI(fetchFn: FetchFn, apiKey: string, model: string, req: ProviderRequest): Promise<ProviderResult> {
  const { status, json } = await post(
    fetchFn,
    'https://api.openai.com/v1/responses',
    { authorization: `Bearer ${apiKey}` },
    {
      model,
      store: false,
      instructions: req.instructions,
      input: req.input,
      max_output_tokens: 16_000,
      text: { format: { type: 'json_schema', name: 'fieldline_transcript_analysis', schema: ANALYSIS_JSON_SCHEMA, strict: true } },
    },
    req.timeoutMs,
    'OpenAI',
  );
  if (status < 200 || status >= 300) throw mapHttpFailure('OpenAI', status);
  const r = json as {
    id?: string;
    status?: string;
    incomplete_details?: { reason?: string } | null;
    output?: { type: string; content?: { type: string; text?: string; refusal?: string }[] }[];
  } | null;
  if (!r || typeof r !== 'object') throw fail(502, 'provider_invalid_output', 'OpenAI returned an unreadable response.', true);
  const contents = (r.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
  if (contents.some((c) => c.type === 'refusal')) throw fail(502, 'provider_refused', 'The AI provider declined to analyze this transcript. The transcript is saved; you can draft manually or through a connected agent.', true);
  if (r.status === 'incomplete') {
    const reason = r.incomplete_details?.reason ?? 'unknown';
    throw fail(502, 'provider_incomplete', `OpenAI stopped before finishing (${reason}). Nothing was saved; try again${reason === 'max_output_tokens' ? ' or split the transcript' : ''}.`, true);
  }
  if (r.status && r.status !== 'completed') throw fail(502, 'provider_incomplete', `OpenAI response status was "${r.status}". Nothing was saved; try again.`, true);
  const text = contents.filter((c) => c.type === 'output_text').map((c) => c.text ?? '').join('');
  if (!text) throw fail(502, 'provider_invalid_output', 'OpenAI returned no analysis text.', true);
  return { raw: parseOutput('OpenAI', text), provider: 'openai', model, responseId: r.id };
}

// ---------------------------------------------------------------------------
// Anthropic Messages API (structured outputs via output_config.format)
// ---------------------------------------------------------------------------
export const ANTHROPIC_VERSION = '2026-10-21';

export async function callAnthropic(fetchFn: FetchFn, apiKey: string, model: string, req: ProviderRequest): Promise<ProviderResult> {
  const { status, json } = await post(
    fetchFn,
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    {
      model,
      max_tokens: 16_000,
      system: req.instructions,
      messages: [{ role: 'user', content: req.input }],
      output_config: { format: { type: 'json_schema', schema: ANALYSIS_JSON_SCHEMA } },
    },
    req.timeoutMs,
    'Anthropic',
  );
  if (status < 200 || status >= 300) throw mapHttpFailure('Anthropic', status);
  const r = json as { id?: string; stop_reason?: string; content?: { type: string; text?: string }[] } | null;
  if (!r || typeof r !== 'object') throw fail(502, 'provider_invalid_output', 'Anthropic returned an unreadable response.', true);
  if (r.stop_reason === 'refusal') throw fail(502, 'provider_refused', 'The AI provider declined to analyze this transcript. The transcript is saved; you can draft manually or through a connected agent.', true);
  if (r.stop_reason === 'max_tokens') throw fail(502, 'provider_incomplete', 'Anthropic stopped at the output limit before finishing. Nothing was saved; try again or split the transcript.', true);
  const text = (r.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
  if (!text) throw fail(502, 'provider_invalid_output', 'Anthropic returned no analysis text.', true);
  return { raw: parseOutput('Anthropic', text), provider: 'anthropic', model, responseId: r.id };
}

export async function runProvider(config: AppConfig, fetchFn: FetchFn, req: Omit<ProviderRequest, 'timeoutMs'>): Promise<ProviderResult> {
  const ready = aiReadiness(config);
  if (!ready.configured || !ready.provider || !ready.model) throw new AppError(503, 'setup_required', ready.message, { retryable: false });
  const full = { ...req, timeoutMs: config.ai.timeoutMs };
  return ready.provider === 'openai' ? await callOpenAI(fetchFn, config.ai.openaiKey!, ready.model, full) : await callAnthropic(fetchFn, config.ai.anthropicKey!, ready.model, full);
}

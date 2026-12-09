// The app reached OpenAI through Replit AI Integrations. In ProTech OS it uses ProTech's own key
// (OPENAI_API_KEY in Vercel). Without a key every AI feature answers "AI features are off" and makes no call.
// Tests inject a fake client with setOpenAIClient, so they never reach OpenAI.
import OpenAI from 'openai';
import { InputError } from './proposal-common';

export type OpenAIClient = Pick<OpenAI, 'chat' | 'images'>;
let client: OpenAIClient | undefined;
let injected: OpenAIClient | undefined;

export function setOpenAIClient(fake: OpenAIClient | undefined) {
  injected = fake;
}

export function aiConfigured() {
  return Boolean(injected || process.env.OPENAI_API_KEY);
}

/** Checked before any AI call is counted against a person's limits (RCK-112). */
export function requireAi() {
  if (!aiConfigured()) throw new InputError('AI features are off: OPENAI_API_KEY is not set on the server', 503);
}

export function openai(): OpenAIClient {
  if (injected) return injected;
  requireAi();
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

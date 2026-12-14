// Claude in Projects (cut list A11): the request the AI checklist and manual identification send, and what happens
// without a key, on a refusal or a cut-off answer. A fake client stands in for the API; nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../../server/env';
import { askClaudeForJson, ClaudeNotConfiguredError, setProjectsClaude, type ProjectsClaudeMessage, type ProjectsClaudeParams } from '../../../server/projects/claude';
import { resetDb } from '../helpers';

const SCHEMA = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false };

function fake(reply: Partial<ProjectsClaudeMessage>, seen: ProjectsClaudeParams[]) {
  return {
    async send(params: ProjectsClaudeParams) {
      seen.push(params);
      return {
        id: 'msg_fake', type: 'message', role: 'assistant', model: params.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: '{"name":"Sonos Amp"}', citations: null }], usage: { input_tokens: 1, output_tokens: 1 }, ...reply,
      } as unknown as ProjectsClaudeMessage;
    },
  };
}

describe('Projects → Claude (cut list A11)', () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  beforeEach(async () => {
    await resetDb();
    delete process.env.ANTHROPIC_API_KEY;
    resetEnvCache();
  });
  afterEach(() => {
    setProjectsClaude(null);
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
    resetEnvCache();
  });

  it('sends one streamed structured-output request: claude-opus-5-5, adaptive thinking, effort, refusal fallbacks', async () => {
    const seen: ProjectsClaudeParams[] = [];
    setProjectsClaude(fake({}, seen));
    const text = await askClaudeForJson({ system: 'Identify the product.', user: 'Filename: amp.pdf', schema: SCHEMA, effort: 'low', maxTokens: 4000 });
    expect(text).toBe('{"name":"Sonos Amp"}');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 4000,
      thinking: { type: 'adaptive' },
      fallbacks: 'default',
      betas: ['server-side-fallback-2026-07-01'],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: [{ type: 'text', text: 'Identify the product.' }],
      messages: [{ role: 'user', content: 'Filename: amp.pdf' }],
    });
  });

  it('without a Claude key nothing is sent', async () => {
    await expect(askClaudeForJson({ system: 's', user: 'u', schema: SCHEMA, effort: 'low' })).rejects.toBeInstanceOf(ClaudeNotConfiguredError);
  });

  it('a refusal or a cut-off answer is an error, never a half answer', async () => {
    setProjectsClaude(fake({ stop_reason: 'refusal' }, []));
    await expect(askClaudeForJson({ system: 's', user: 'u', schema: SCHEMA, effort: 'low' })).rejects.toThrow(/declined/);
    setProjectsClaude(fake({ stop_reason: 'max_tokens' }, []));
    await expect(askClaudeForJson({ system: 's', user: 'u', schema: SCHEMA, effort: 'low' })).rejects.toThrow(/cut off/);
  });
});

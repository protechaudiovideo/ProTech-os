import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../../../server/env';
import { agent, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

let office: ReturnType<typeof agent>, admin: string, tech: string;
const base = '/api/projects/field-reports/voice/';

beforeAll(async () => {
  vi.stubEnv('FIELD_REPORT_WRITER_ENABLED', '1');
  vi.stubEnv('FIELD_REPORT_WRITER_KEY_SOURCE', 'dedicated');
  vi.stubEnv('FIELD_REPORT_OPENAI_KEY', 'sk-fictional-test');
  vi.stubEnv('FIELD_REPORT_WRITER_MONTHLY_ATTEMPTS', '500');
  vi.stubEnv('FIELD_REPORT_WRITER_MONTHLY_CENTS', '2500');
  vi.stubEnv('FIELD_REPORT_OPENAI_ENABLED', '0');
  vi.stubEnv('DEEPGRAM_API_KEY', '');
  resetEnvCache();
  await resetDb();
  const owner = await botTokens('Field writer owner', 'admin');
  const staff = await botTokens('Field writer tech', 'technician');
  office = await loggedIn(owner.bot.email);
  admin = await owner.mint(['projects:read']);
  tech = await staff.mint(['projects:write']);
}, 30000);
afterAll(() => { vi.unstubAllEnvs(); resetEnvCache(); });

it('shows the writer meter to OS admins only and never discloses credentials or invokes a provider', async () => {
  const name = 'field_report_writer_status';
  expect((await listTools(admin)).some(tool => tool.name === 'projects_' + name)).toBe(true);
  expect((await listTools(tech)).some(tool => tool.name === 'projects_' + name)).toBe(false);
  expect((await callTool(tech, name)).isError).toBe(true);
  const result = await callTool(admin, name);
  expect(result.json, result.text).toMatchObject({
    enabled:true, formatting:true, transcription:false, limit:500, budgetMicros:25_000_000, attempts:0,
  });
  expect(result.text).not.toContain('sk-');
  const available = await office.get(base + 'status').expect(200);
  expect(available.body).toEqual({transcription:false, formatting:true});
  await office.post(base + 'token').send({}).expect(400);
  await office.post(base + 'organize').send({transcript:'Installed a TV.',date:'2026-12-29'}).expect(400);
  const notes = await office.post(base + 'extract').send({transcript:'The left speaker buzzes. PIN 1234.'}).expect(200);
  expect(notes.body).toMatchObject({filtered:true,sections:{ notes:['The left speaker buzzes.'] }});
});

it('routes a reviewed draft through the writer once and reconciles the real database reservation', async () => {
  const call = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
    status: 'completed', usage: { input_tokens: 100, output_tokens: 20 },
    output: [{ type:'message', content:[{ type:'output_text', text:JSON.stringify({
      title:'Theater setup',
      items:[
        { id:0, section:'done', text:'Installed the Denon 3800 in the theater.' },
        { id:1, section:'notes', text:'Can John bring the bracket tomorrow?' },
        { id:2, section:'done', text:'Mounted the projector in the kitchen.' },
      ],
    }) }] }],
  }));
  vi.stubGlobal('fetch', call);
  try {
    const request = {
      date:'2026-12-29',consent:true,
      transcript:'We installed the Denon 3800 in the theater. Can John bring the bracket tomorrow? We mounted the projector in the lounge.',
    };
    const result = await office.post(base + 'organize').send(request).expect(200);
    expect(result.body).toEqual({
      title:'Theater setup', filtered:false, restored:true,
      sections:{
        done:['Installed the Denon 3800 in the theater.'],
        notes:['Can John bring the bracket tomorrow?', 'We mounted the projector in the lounge.'],
      },
    });
    await office.post(base + 'organize').send(request).expect(409);
    const status = await callTool(admin, 'field_report_writer_status');
    expect(status.json).toMatchObject({attempts:1,meteredMicros:1600,heldMicros:0});
    expect(status.text).not.toMatch(/John|kitchen|Denon|lounge|sk-/);
    expect(call).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

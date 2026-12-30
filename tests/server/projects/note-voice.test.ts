import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auditLog, files } from '@shared/schema';
import { projects } from '@shared/schema/projects';
import { resetEnvCache } from '../../../server/env';
import { getStorage, setStorage } from '../../../server/platform/files';
import { purgeNoteVoice } from '../../../server/projects/note-voice';
import { agent, createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

const notes = '/api/project-notes';
const base = notes + '/voice';
const projectId = 'front-room';
const projectB = 'back-room';
const consent = 'X-Voice-Consent';
const clip = Buffer.alloc(44 + 32000);
clip.write('RIFF'); clip.writeUInt32LE(clip.length - 8, 4); clip.write('WAVEfmt ', 8);
clip.writeUInt32LE(16, 16); clip.writeUInt16LE(1, 20); clip.writeUInt16LE(1, 22);
clip.writeUInt32LE(16000, 24); clip.writeUInt32LE(32000, 28);
clip.writeUInt16LE(2, 32); clip.writeUInt16LE(16, 34);
clip.write('data', 36); clip.writeUInt32LE(32000, 40);
type Agent = ReturnType<typeof agent>;
const upload = (a: Agent, project = projectId) => a.post(base + '?projectId=' + project).type('audio/wav');
async function record(a: Agent, project = projectId): Promise<string> {
  const result = await upload(a, project).set(consent, 'record').send(clip).expect(201);
  return result.body.voiceId;
}
const post = (voiceId: string) => ({ requestId: randomUUID(), projectId, voiceId, body: '', photoIds: [] });
const transcribe = (a: Agent, id: string) => a.post(base + '/' + id + '/transcribe').set(consent, 'transcribe');

describe('staff project voice notes', () => {
  let tech: Agent, other: Agent, view: Agent;
  let read: string, write: string, limited: string;
  const fetchMock = vi.fn<typeof fetch>();
  const store = new Map<string, Buffer>();
  beforeAll(async () => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('DEEPGRAM_API_KEY', 'voice-fixture-fake');
    resetEnvCache();
    setStorage({
      kind: 'local', get: async key => store.get(key) ?? null, put: async (key, value) => { store.set(key, value); },
      delete: async key => { store.delete(key); },
    });
    await resetDb();
    const user = await botTokens('Crew', 'technician');
    const office = await botTokens('Office', 'virtual_assistant');
    await createUser({ role: 'technician', email: 'coworker@example.test' });
    tech = await loggedIn(user.bot.email);
    other = await loggedIn('coworker@example.test');
    view = await loggedIn(office.bot.email);
    read = await user.mint(['projects:read']);
    write = await user.mint(['projects:write']);
    limited = await office.mint(['projects:read']);
    await db.insert(projects).values([{ id: projectId, name: 'Front' }, { id: projectB, name: 'Back' }]);
  });
  afterAll(() => {
    setStorage(undefined);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetEnvCache();
  });

  it('exposes only non-secret configuration to Projects editors including the read-only MCP mirror', async () => {
    const config = { transcription: true, recording: true, maxSeconds: 90 };
    await agent().get(base + '/status').expect(401);
    await view.get(base + '/status').expect(403);
    await tech.get(base + '/status').expect(200, config);
    expect((await listTools(read)).some(t => t.name === 'projects_note_voice_status')).toBe(true);
    expect((await listTools(limited)).some(t => t.name === 'projects_note_voice_status')).toBe(false);
    expect((await callTool(read, 'note_voice_status')).json).toEqual(config);
    expect((await callTool(limited, 'note_voice_status')).isError).toBe(true);
    expect((await callTool(read, 'note_voice_status', { id: 'no' })).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a signed-in editor, explicit consent, a real project and a bounded mono WAV', async () => {
    await upload(view).set(consent, 'record').send(clip).expect(403);
    await upload(agent()).set('Authorization', 'Bearer ' + write).set(consent, 'record').send(clip).expect(403);
    await upload(tech).send(clip).expect(400);
    await upload(tech, 'missing').set(consent, 'record').send(clip).expect(404);
    await upload(tech).set(consent, 'record').send(Buffer.from('invalid')).expect(400);
    const bad = Buffer.from(clip);
    bad.writeUInt16LE(2, 22);
    await upload(tech).set(consent, 'record').send(bad).expect(400);
    await upload(tech).set(consent, 'record').send(Buffer.alloc(3_100_000)).expect(413);
    expect(store.size).toBe(0);
  });

  it('keeps failed transcriptions retryable and sends only the audio to the speech provider', async () => {
    const id = await record(tech);
    await tech.post(base + '/' + id + '/transcribe').expect(400);
    await transcribe(other, id).expect(404);
    await transcribe(agent(), id).set('Authorization', 'Bearer ' + write).expect(403);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 502 }));
    await transcribe(tech, id).expect(502);
    await tech.get(base + '/' + id).expect(200);
    fetchMock.mockResolvedValueOnce(Response.json({
      metadata: { duration: 1 }, results: { channels: [{ alternatives: [{ transcript: 'Tested h d m i on the Epson 5050 in the theater.' }] }] },
    }));
    await transcribe(tech, id).expect(200, { transcript: 'Tested HDMI on the Epson 5050 in the theater.', durationSeconds: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(String(url)).toContain('mip_opt_out=true');
    expect(String(url)).toContain('model=nova-3');
    expect(String(url)).not.toContain(projectId);
    expect(clip.equals(init!.body as Uint8Array)).toBe(true);
    expect(JSON.stringify(await db.select().from(auditLog).where(eq(auditLog.entityId, id)))).not.toContain('theater');
    await tech.delete(base + '/' + id).expect(204);
  });

  it('claims only the recorder’s matching draft, allows idempotent posting and protects playback', async () => {
    const id = await record(tech);
    const url = base + '/' + id;
    const input = { ...post(id), body: 'HDMI tested.' };
    await other.get(url).expect(404);
    await other.delete(url).expect(404);
    await tech.get('/api/files/' + id).expect(404);
    await tech.delete('/api/files/' + id).expect(404);
    await other.post(notes).send(input).expect(400);
    await tech.post(notes).send({ ...input, projectId: projectB }).expect(400);
    expect((await callTool(write, 'create_project_note', input)).isError).toBe(true);
    const saved = await tech.post(notes).send(input).expect(201);
    expect(saved.body.voiceId).toBe(id);
    const replay = await tech.post(notes).send(input).expect(201);
    expect(replay.body.id).toBe(saved.body.id);
    await tech.post(notes).send(post(id)).expect(400);
    await tech.delete(url).expect(404);
    await transcribe(tech, id).expect(404);
    await agent().get(url).expect(401);
    await agent().get(url).set('Authorization', 'Bearer ' + read).expect(403);
    const response = await other.get(url).expect('Content-Type', /audio\/wav/).expect('Cache-Control', 'private, no-store').expect(200);
    expect(response.body).toEqual(clip);
    const probe = await view.get(url).set('Range', 'bytes=0-1').expect('Content-Range', 'bytes 0-1/' + clip.length).expect(206);
    expect(probe.body).toEqual(clip.subarray(0, 2));
    await view.get(url).set('Range', 'bytes=999999-').expect(416);
    await purgeNoteVoice(db, new Date(Date.now() + 3600000));
    await tech.get(url).expect(200);
  });

  it('expires drafts and safely retries a failed storage deletion without restoring access', async () => {
    const id = await record(tech);
    const url = base + '/' + id;
    await db.execute(sql`update core.files set created_at=now()-interval '25 hours' where id=${id}`);
    await tech.get(url).expect(404);
    await tech.post(notes).send(post(id)).expect(400);
    const storage = getStorage();
    setStorage({ ...storage, delete: async () => { throw new Error('temporary'); } });
    try { await purgeNoteVoice(db, new Date()); } finally { setStorage(storage); }
    expect((await db.select().from(files).where(eq(files.id, id)))[0]?.entity).toBe('discard');
    await tech.get(url).expect(404);
    await purgeNoteVoice(db, new Date());
    expect(await db.select().from(files).where(eq(files.id, id))).toHaveLength(0);
  });

  it('hides an attached recording after the project is deleted even if the ID is reused', async () => {
    const id = await record(tech, projectB);
    await tech.post(notes).send({ ...post(id), projectId: projectB }).expect(201);
    await db.delete(projects).where(eq(projects.id, projectB));
    await db.insert(projects).values({ id: projectB, name: 'Replacement' });
    await tech.get(base + '/' + id).expect(404);
  });
});

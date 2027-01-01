import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  connectAudits, connectMembers, connectRecaps, connectReviews, connectSessions, customers, inboxItems,
  integrationEvents, matchReviews, meetingNotes, projects, properties, timelineEvents, users, type ConnectSession,
} from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { findSite } from '../../server/connect/access';
import { playbackRecap, pruneRecaps, readRecap, repairRecap, reviewRecaps } from '../../server/connect/recaps';
import { resetEnvCache } from '../../server/env';
import { setFirefliesFetch, type FirefliesTranscript } from '../../server/integrations/fireflies';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { app, createUser, db, resetDb } from './helpers';

const secret = 'fireflies-intake-fake-secret';
const host = 'ben@example.test', guest = 'mike@example.test', outside = 'pat@example.test';
const room = '81112345678', first = 'fixture-first';
const instance = 'projectabc_20261116T180000Z';
const action = 'Mike will confirm the four speaker locations.';
let source: FirefliesTranscript;
let query = '';

function signal(event = 'meeting.summarized', id = source.id, valid = true) {
  const body = JSON.stringify({event, meeting_id:id, timestamp: Date.now()});
  const signature = createHmac('sha256', secret).update(body).digest('hex');
  return request(app).post('/api/webhooks/fireflies').type('json')
    .set('X-Hub-Signature', 'sha256=' + (valid ? signature : '0'.repeat(64))).send(body);
}

beforeEach(async () => {
  for (const [key, value] of Object.entries({
    CONNECT_ENABLED:'true', CONNECT_PRIVATE_ROUTING:'true', CONNECT_HOST_EMAILS:host,
    CONNECT_ALLOWED_EMAILS:[host,guest,'staff@example.test'].join(','), CONNECT_RETENTION_DAYS:'30',
    DATA_ENCRYPTION_KEY:randomBytes(32).toString('base64'), OUTBOUND_ENABLED:'false',
    FIREFLIES_API_KEY:'fixture', FIREFLIES_WEBHOOK_SECRET:secret,
  })) vi.stubEnv(key, value);
  resetEnvCache();
  await resetDb();
  await setIntegrationSetting(db, 'fireflies', { enabled:true }, null);
  query = '';
  source = {
    id:first, date: Date.now(), duration:12, title:'Proposal review',
    transcript_url:'https://app.fireflies.ai/view/A-private-meeting::' + first,
    privacy:'participants', shared_with:[], user:{email:host}, organizer_email:host, participants:[host,guest],
    meeting_attendees:[{email:host, name:'Ben'}, {email:guest, name:'Mike'}],
    meeting_attendance:[{name:'Ben'}, {name:'Mike'}],
    meeting_link:'https://us02web.zoom.us/j/' + room + '?pwd=never-log-it',
    summary:{overview:'Private session evidence', action_items:action},
  };
  setFirefliesFetch(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.variables).toEqual({ id:source.id });
    query = body.query;
    return Response.json({data:{transcript:source}});
  });
});
afterEach(() => { setFirefliesFetch(null); vi.unstubAllEnvs(); resetEnvCache(); });

async function setup() {
  const one = await createUser({email:host,role:'admin'});
  const two = await createUser({email:guest,role:'project_manager'});
  const owner = (await loadPrincipal(db,one.id))!, mike = (await loadPrincipal(db,two.id))!;
  const [client] = await db.insert(customers).values({displayName:'Willow',email:outside}).returning();
  const [site] = await db.insert(properties).values({customerId:client.id,address1:'42 Front Lane'}).returning();
  async function create(name:string, roomId:string, occurrenceId:string|null = null) {
    const [job] = await db.insert(projects).values({customerId:client.id,name,propertyId:site.id}).returning();
    const [session] = await db.insert(connectSessions).values({
      ownerId:one.id,ownerEmail:host,jobId:job.id,propertyId:site.id,propertyKey:(await findSite(db,job.id))!.propertyKey,
      customerId:client.id,requestId:randomUUID(),requestHash:randomUUID(),roomId,occurrenceId,
      purpose:name,scope:'screen',capture:'stopped',call:'ended',recordingAt:new Date(),endedAt:new Date(),retentionDays:30,
    }).returning();
    for (const person of [one,two]) {
      await db.insert(connectMembers).values({sessionId:session.id,userId:person.id,email:person.email,
        consent:'screen',consentAt:session.recordingAt,joinedAt:session.recordingAt,role:person.id === one.id ? 'owner':'participant'});
    }
    return session;
  }
  const a = await create('Proposal review',room);
  const b = await create('Kickoff','82212345678',instance);
  return {owner,mike,a,b};
}

const current = async (s:ConnectSession) => (await db.select().from(connectSessions).where(eq(connectSessions.id,s.id)))[0]!;
const saved = async (id = source.id) => (await db.select().from(connectRecaps).where(eq(connectRecaps.meetingId,id)))[0]!;
const confirmation = (s:ConnectSession) => ({ confirmJobId:s.jobId, confirmOwnerId:s.ownerId, confirmPropertyId:s.propertyId });

async function noClientEntry() {
  for (const table of [timelineEvents, matchReviews, inboxItems, meetingNotes]) {
    expect(await db.select().from(table)).toHaveLength(0);
  }
  const evidence = JSON.stringify([await db.select().from(integrationEvents),await db.select().from(connectAudits),
    await db.select().from(connectRecaps)]);
  for (const unsafe of ['never-log-it', 'https:', 'Private session evidence', action, 'Proposal review']) {
    expect(evidence).not.toContain(unsafe);
  }
}

it('separates signed bot status from a completed summary and deduplicates without touching CRM or the inbox', async () => {
  const {owner,mike,a,b} = await setup();
  await signal('meeting.summarized',source.id,false).expect(403);
  await request(app).post('/api/webhooks/fireflies/' + secret).send({event:'meeting.summarized',meeting_id:first}).expect(403);
  await signal('meeting.transcribed').expect(200);
  expect(query).toBe('');
  await db.update(connectSessions).set({capture:'requested',call:'joined',endedAt:null,recordingAt:null}).where(eq(connectSessions.id,a.id));
  await signal('meeting.bot_joined').expect(200);
  expect(await current(a)).toMatchObject({capture:'present',recordingAt:null,recap:'none'});
  expect((await signal('meeting.bot_joined')).body.status).toBe('duplicate');
  expect((await saved()).sealedRecap).toBeNull();
  await db.update(connectSessions).set({capture:'recording',recordingAt:new Date()}).where(eq(connectSessions.id,a.id));
  await request(app).post('/api/webhooks/fireflies/' + secret)
    .send({meetingId:first,eventType:'Transcription completed'}).expect(200);
  expect((await current(a)).recap).toBe('none');
  const results = await Promise.all([signal(),signal()]);
  expect(results.map(r => r.body.status).sort()).toEqual(['duplicate','ignored']);
  for (const field of ['cal_id','calendar_id','meeting_link','organizer_email','privacy','shared_with']) expect(query).toContain(field);
  expect(query).not.toMatch(/audio_url|video_url|sentences/);
  expect(await saved()).toMatchObject({sessionId:a.id,status:'ready'});
  expect(await readRecap(db,mike,a)).toMatchObject({actions:[action],playback:true});
  expect(await playbackRecap(db,owner,a)).toBe('https://app.fireflies.ai/view/' + first);
  expect(await readRecap(db,owner,b)).toBeNull();
  expect(await reviewRecaps(db,owner,b)).toEqual([]);
  await noClientEntry();
});

it('requires the exact occurrence, never a series ID, and rejects contradictory room and occurrence evidence', async () => {
  const {owner,b} = await setup();
  source.meeting_link = null;
  source.calendar_id = 'projectabc';
  await signal().expect(200);
  expect(await saved()).toMatchObject({status:'review',sessionId:null});
  source.id = 'conflict';
  source.meeting_link = 'https://zoom.us/j/' + room;
  source.cal_id = instance;
  await signal().expect(200);
  expect(await saved()).toMatchObject({status:'review',sessionId:null});
  source.id = 'correct';
  source.meeting_link = null;
  source.meeting_attendees!.push({name:'Fred',email:'fred@fireflies.ai'});
  await db.update(connectSessions).set({botAt:new Date()}).where(eq(connectSessions.id,b.id));
  await signal().expect(200);
  expect(await saved()).toMatchObject({status:'ready',sessionId:b.id});
  expect(await readRecap(db,owner,b)).toMatchObject({playback:false});
  await noClientEntry();
});

it('quarantines missing, incorrect or unsafe metadata, broad sharing, unexpected attendees, and a second summary', async () => {
  const {a} = await setup();
  const initial = source;
  const changes: Partial<FirefliesTranscript>[] = [
    {meeting_link:null}, {meeting_link:'https://zoom.us/j/89999999999'},
    {date:Date.now() - 86_400_000}, {date:Date.now() + 86_400_000},
    {meeting_link:'https://us02web.zoom.us/s/' + room + '?zak=unsafe'},
    {user:{email:outside}}, {organizer_email:outside}, {user:null}, {privacy:'link'},
    {shared_with:[{}]}, {privacy:'teammates'}, {meeting_attendance:[{name:'Ben'},{name:'Unknown'}]},
    {participants:[host,guest,outside]}, {meeting_attendees:[{name:'Mike'}]},
  ];
  for (const [index, patch] of changes.entries()) {
    source = {...initial,...patch,id:'hold-' + index};
    await signal().expect(200);
    expect((await saved()).status).toBe('review');
  }
  source = initial;
  await signal().expect(200);
  source.id = 'another';
  await signal().expect(200);
  expect((await saved()).status).toBe('review');
  expect((await current(a)).recap).toBe('ready');
  expect((await saved(first)).status).toBe('ready');
  await noClientEntry();
});

it('retries missing summaries and provider failures without leaking private data', async () => {
  const {a,owner} = await setup();
  const complete = source.summary;
  source.summary = null;
  await signal().expect(500);
  expect((await current(a)).recap).toBe('failed');
  expect(await reviewRecaps(db,owner,a)).toMatchObject([{meetingId:first}]);
  source.summary = complete;
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
    .mockImplementation(async () => Response.json({data:{transcript:source}}));
  setFirefliesFetch(fetch);
  await signal().expect(500);
  await signal().expect(200);
  expect((await current(a)).recap).toBe('ready');
  const version = (await current(a)).version;
  await db.transaction(tx => repairRecap(tx,owner,a,{kind:'retry',meetingId:first}));
  expect((await current(a)).version).toBe(version);
  await noClientEntry();
});

it('denies consent withdrawal, bot tokens, outsiders, removed users and a changed installation site', async () => {
  const {owner,mike,a} = await setup();
  const outsider = await createUser({email:'staff@example.test',role:'admin'});
  await db.update(connectMembers).set({consent:null}).where(eq(connectMembers.userId,mike.userId));
  await signal().expect(200);
  expect((await saved()).status).toBe('review');
  await expect(readRecap(db,{...owner,via:'token'},a)).rejects.toMatchObject({status:404});
  await expect(reviewRecaps(db,mike,a)).rejects.toMatchObject({status:404});
  await expect(readRecap(db,(await loadPrincipal(db, outsider.id))!,a)).rejects.toMatchObject({status:404});
  await db.update(connectMembers).set({consent:'screen'}).where(eq(connectMembers.userId,mike.userId));
  await db.transaction(tx => repairRecap(tx,owner,a,{kind:'retry',meetingId:first}));
  await db.update(users).set({isActive:false}).where(eq(users.id,mike.userId));
  expect(await readRecap(db,mike,a)).toBeNull();
  await db.update(properties).set({address1:'81 Other Lane'}).where(eq(properties.id,a.propertyId));
  await expect(readRecap(db,owner,a)).rejects.toMatchObject({status:404});
  await noClientEntry();
});

it('revalidates private access and playback, purges a removed source, and blocks detour URLs', async () => {
  const {owner,mike,a} = await setup();
  await signal().expect(200);
  for (const url of ['https://app.fireflies.ai.evil.test/view/' + first,'https://app.fireflies.ai/view/p/guest',
      'https://app.fireflies.ai/view/' + first + '?token=private','https://app.fireflies.ai/view/not-this']) {
    source.transcript_url = url;
    await expect(playbackRecap(db,owner,a)).rejects.toMatchObject({status:404});
  }
  source.privacy = 'owner';
  expect(await readRecap(db,mike,a)).toBeNull();
  expect(await readRecap(db,owner,a)).toMatchObject({actions:[action]});
  source.privacy = 'participatingteammates';
  expect(await readRecap(db,mike,a)).toBeNull();
  source.workspace_users = [guest];
  expect(await readRecap(db,mike,a)).not.toBeNull();
  setFirefliesFetch(async () => new Response(null,{status:503}));
  expect(await readRecap(db,owner,a)).toBeNull();
  expect((await saved()).status).toBe('ready');
  setFirefliesFetch(async () => Response.json({errors:[{code:'object_not_found'}]}));
  expect(await readRecap(db,owner,a)).toBeNull();
  expect(await saved()).toMatchObject({sealedRecap:null,status:'detached'});
  await noClientEntry();
});

it('requires explicit manual confirmation and audited correction across two jobs for one client', async () => {
  const {owner,mike,a,b} = await setup();
  const input = {kind:'attach' as const,meetingId:first,...confirmation(a)};
  const correct = {kind:'relink' as const,meetingId:first,reason:'Job mismatch',...confirmation(b)};
  source.meeting_link = null;
  await expect(db.transaction(tx => repairRecap(tx,owner,a,{...input,confirmPropertyId:randomUUID()}))).rejects.toMatchObject({status:400});
  await expect(db.transaction(tx => repairRecap(tx,mike,a,input))).rejects.toMatchObject({status:404});
  await db.transaction(tx => repairRecap(tx,owner,a,input));
  expect(await readRecap(db,owner,a)).not.toBeNull();
  source.meeting_link = 'https://zoom.us/j/' + b.roomId;
  await expect(db.transaction(tx => repairRecap(tx,owner,b,{...input,...confirmation(b)}))).rejects.toMatchObject({status:409});
  await expect(db.transaction(tx => repairRecap(tx,owner,b,{...correct,reason:''}))).rejects.toMatchObject({status:400});
  await db.transaction(tx => repairRecap(tx,owner,b,correct));
  expect(await readRecap(db,mike,a)).toBeNull();
  expect(await readRecap(db,mike,b)).not.toBeNull();
  expect((await saved()).confirmedById).toBe(owner.userId);
  await db.transaction(tx => repairRecap(tx,owner,b,{kind:'detach',meetingId:first,reason:'Wrong association'}));
  expect(await saved()).toMatchObject({status:'detached',sealedRecap:null});
  await signal().expect(200);
  expect((await saved()).status).toBe('detached');
  expect((await db.select().from(connectAudits).where(eq(connectAudits.userId,owner.userId))).length).toBeGreaterThanOrEqual(4);
  await noClientEntry();
});

it('drops linked reminders and sealed contents on retention expiry', async () => {
  const {a} = await setup();
  await signal().expect(200);
  const [reminder] = await db.insert(inboxItems).values({
    type:'action_item',source:'connect-review',dedupeKey:'fixture-only',title:'Review privately',options:['Reviewed'],body:'Review',
  }).returning();
  await db.insert(connectReviews).values({sessionId:a.id,candidateId:'fixture-candidate',inboxId:reminder.id});
  await db.update(connectSessions).set({recordingAt:new Date(Date.now() - 31*86400_000)}).where(eq(connectSessions.id,a.id));
  expect(await pruneRecaps(db)).toBe(1);
  expect(await pruneRecaps(db)).toBe(0);
  expect((await saved()).sealedRecap).toBeNull();
  expect(await db.select().from(connectReviews)).toEqual([]);
  await noClientEntry();
});

it('keeps disabled sessions private while allowing unrelated client calls from the same staff through normal intake', async () => {
  const {owner,a,b} = await setup();
  await signal().expect(200);
  vi.stubEnv('CONNECT_ENABLED','false');
  vi.stubEnv('CONNECT_PRIVATE_ROUTING','false');
  resetEnvCache();
  expect(await readRecap(db,owner,a)).not.toBeNull();
  source.id = 'delayed';
  source.meeting_link = 'https://zoom.us/j/' + b.roomId;
  await signal().expect(200);
  expect(await saved()).toMatchObject({status:'review',sealedRecap:null});
  await noClientEntry();
  source.id = 'other';
  source.meeting_link = 'https://zoom.us/j/89999999999';
  source.date = Date.now() - 86_400_000;
  source.participants = [host, guest, outside];
  expect((await signal()).body.status).toBe('filed');
  expect(await db.select().from(meetingNotes)).toMatchObject([{meetingId:'other'}]);
  await expect(db.transaction(tx => repairRecap(tx,owner,a,{kind:'retry',meetingId:first}))).rejects.toMatchObject({status:409});
});

it('handles bot admission before a transcript exists and warns on a declined session', async () => {
  const { a } = await setup();
  await db.update(connectSessions).set({ capture:'declined', call:'joined', endedAt:null, recordingAt:null })
    .where(eq(connectSessions.id,a.id));
  const transport = vi.fn()
    .mockResolvedValueOnce(Response.json({ errors:[{ code:'object_not_found' }] }))
    .mockResolvedValueOnce(Response.json({ data:{ user:{email:host}, active_meetings:[
      { id:first, meeting_link:source.meeting_link, organizer_email:host, start_time:new Date().toISOString() },
    ] } }));
  setFirefliesFetch(transport);
  await signal('meeting.bot_joined').expect(200);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(transport.mock.calls[1]![1].body)).query).toContain('active_meetings');
  expect(await current(a)).toMatchObject({capture:'stop_required', recordingAt:null, recap:'none'});
  expect(await saved()).toMatchObject({status:'pending', sealedRecap:null});
  await noClientEntry();
});

it('discards stale summaries and recovery links when access or source details change', async () => {
  const { owner,a } = await setup();
  await signal().expect(200);
  source.summary = { overview:'Replacement https://example.test/file?secret=invisible', action_items:'Password: unknown' };
  expect(await readRecap(db,owner,a)).toBeNull();
  expect(await saved()).toMatchObject({status:'review',sealedRecap:null});
  await db.transaction(tx => repairRecap(tx,owner,a,{kind:'retry',meetingId:first}));
  const updated = await readRecap(db,owner,a);
  expect(updated).toMatchObject({summary:'Replacement [removed]',actions:['[removed]']});
  source.privacy = 'link';
  expect(await readRecap(db,owner,a)).toBeNull();
  expect(await saved()).toMatchObject({status:'review',sealedRecap:null});
  await noClientEntry();
});

it('refuses provider IDs already filed in the general workflow and blocks mismatched corrections', async () => {
  const {owner,a,b} = await setup();
  const input = {kind:'attach' as const,meetingId:first,...confirmation(a)};
  source.participants = [outside];
  source.meeting_attendees = [];
  source.meeting_link = 'https://zoom.us/j/81119999999';
  source.date = Date.now() - 86_400_000;
  expect((await signal()).body.status).toBe('filed');
  await expect(db.transaction(tx => repairRecap(tx,owner,a,input))).rejects.toMatchObject({status:409});
  source.id = 'unsafe-manual';
  source.meeting_link = 'https://zoom.us/j/' + b.roomId;
  await expect(db.transaction(tx => repairRecap(tx,owner,a,{...input,meetingId:source.id}))).rejects.toMatchObject({status:409});
  expect(await db.select().from(connectRecaps)).toHaveLength(0);
});

it('warns about a second distinct bot and tracks failed delivery until a successful retry', async () => {
  const {a} = await setup();
  await db.update(connectSessions).set({capture:'requested',call:'joined',endedAt:null,recordingAt:null})
    .where(eq(connectSessions.id,a.id));
  await signal('meeting.bot_joined').expect(200);
  await signal('meeting.bot_joined').expect(200);
  expect((await current(a)).capture).toBe('present');
  source.id = 'second';
  await signal('meeting.bot_joined').expect(200);
  expect((await current(a)).capture).toBe('stop_required');
  setFirefliesFetch(async () => new Response(null,{status:503}));
  await signal().expect(500);
  expect((await current(a)).recap).toBe('failed');
  setFirefliesFetch(async () => Response.json({data:{transcript:source}}));
  await db.update(connectSessions).set({call:'ended',capture:'stopped',recordingAt:new Date(),endedAt:new Date()})
    .where(eq(connectSessions.id,a.id));
  await signal().expect(200);
  expect(await saved()).toMatchObject({status:'review',sealedRecap:null});
  await noClientEntry();
});

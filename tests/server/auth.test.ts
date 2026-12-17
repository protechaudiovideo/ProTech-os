import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { accountLinks, auditLog, sessions, users } from '@shared/schema';
import { agent, app, completeMfa, createUser, db, loggedIn, ORIGIN, resetDb, roleId, TEST_PASSWORD } from './helpers';

beforeEach(resetDb);

describe('first-run setup', () => {
  it('reports that setup is needed on an empty system', async () => {
    const res = await agent().get('/api/auth/state');
    expect(res.body).toMatchObject({ needsSetup: true, setupEnabled: true, user: null });
  });

  it('refuses a wrong setup code', async () => {
    const res = await agent().post('/api/auth/setup').send({ token: 'nope', name: 'Ben', email: 'ben@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(403);
  });

  it('creates the first admin once and signs them in after MFA', async () => {
    const a = agent();
    const res = await a.post('/api/auth/setup').send({ token: process.env.SETUP_TOKEN, name: 'Ben', email: 'Ben@Example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(201);
    expect((await a.get('/api/auth/me')).status).toBe(401);
    await completeMfa(a);
    const me = await a.get('/api/auth/me');
    expect(me.body).toMatchObject({ email: 'ben@example.com', role: 'Admin', isAdmin: true });
    expect(Object.values(me.body.access).every((l) => l === 'manage')).toBe(true);
    const again = await agent().post('/api/auth/setup').send({ token: process.env.SETUP_TOKEN, name: 'X', email: 'x@example.com', password: TEST_PASSWORD });
    expect(again.status).toBe(403);
  });

  it.each(['Short!12345', 'Long but only letters and 1234'])('rejects an invalid password (%s)', async (password) => {
    const res = await agent().post('/api/auth/setup').send({ token: process.env.SETUP_TOKEN, name: 'Ben', email: 'ben@example.com', password });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('weak_password');
  });
});

describe('login', () => {
  beforeEach(async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
  });

  it('sets an httpOnly challenge cookie and issues a session only after MFA', async () => {
    const a = agent();
    const res = await a.post('/api/auth/login').send({ email: 'TECH@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.get('Set-Cookie')).toContainEqual(expect.stringMatching(/^pt_challenge=[^;]+;.*HttpOnly/i));
    expect((await a.get('/api/auth/me')).status).toBe(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(await completeMfa(a)).toMatch(/^pt_session=[^;]+;.*HttpOnly/i);
    const me = await a.get('/api/auth/me');
    expect(me.body.role).toBe('Technician');
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await agent().post('/api/auth/login').send({ email: 'tech@example.com', password: 'wrong password' });
    const unknown = await agent().post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong password' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it('blocks inactive users', async () => {
    await createUser({ email: 'gone@example.com', role: 'technician', active: false });
    const res = await agent().post('/api/auth/login').send({ email: 'gone@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(401);
  });

  it('locks an email after repeated failures, even with the right password', async () => {
    for (let i = 0; i < 8; i++) await agent().post('/api/auth/login').send({ email: 'tech@example.com', password: `bad ${i}` });
    const res = await agent().post('/api/auth/login').send({ email: 'tech@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(429);
  });

  it('stores only a hash of the session token', async () => {
    const a = agent();
    await a.post('/api/auth/login').send({ email: 'tech@example.com', password: TEST_PASSWORD }).expect(200);
    const cookie = await completeMfa(a);
    const token = /pt_session=([^;]+)/.exec(cookie)![1]!;
    const rows = await db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toContain(token);
  });

  it('logs out and the old cookie stops working', async () => {
    const a = await loggedIn('tech@example.com');
    await a.post('/api/auth/logout');
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });

  it('has no public sign-up route (decision D-07)', async () => {
    const res = await agent().post('/api/auth/register').send({ email: 'x@example.com', password: TEST_PASSWORD });
    expect([401, 404]).toContain(res.status);
    expect(await db.select().from(users)).toHaveLength(1);
  });
});

describe('cross-site protection', () => {
  it('blocks a state-changing request from another origin', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const res = await request(app).post('/api/auth/login').set('Origin', 'https://evil.example').set('Host', '127.0.0.1').send({ email: 'tech@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(403);
  });

  it('allows the app origin', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const res = await request(app).post('/api/auth/login').set('Origin', ORIGIN).set('Host', '127.0.0.1').send({ email: 'tech@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(200);
  });
});

describe('invites and password resets', () => {
  it('an admin invites a user, who sets a password through the link and enrolls in MFA', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const created = await admin.post('/api/admin/users').send({ name: 'New Tech', email: 'new@example.com', roleId: await roleId('technician') });
    expect(created.status).toBe(201);
    const token = created.body.link.split('/account/')[1];

    const info = await agent().get(`/api/auth/link/${token}`);
    expect(info.body).toMatchObject({ purpose: 'invite', email: 'new@example.com' });

    const invitee = agent();
    expect((await invitee.post(`/api/auth/link/${token}`).send({ password: TEST_PASSWORD })).status).toBe(200);
    expect((await invitee.get('/api/auth/me')).status).toBe(401);
    await completeMfa(invitee);
    expect((await invitee.get('/api/auth/me')).body.email).toBe('new@example.com');
    // Links work once.
    expect((await agent().post(`/api/auth/link/${token}`).send({ password: 'Another password 2!' })).status).toBe(404);
    // Only a hash is stored.
    const [link] = await db.select().from(accountLinks);
    expect(link!.tokenHash).not.toBe(token);
  });

  it('changing your password signs out your other sessions', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const phone = await loggedIn('tech@example.com');
    const laptop = await loggedIn('tech@example.com');
    await laptop.post('/api/auth/password').send({ current: TEST_PASSWORD, next: TEST_PASSWORD }).expect(400);
    const res = await laptop.post('/api/auth/password').send({ current: TEST_PASSWORD, next: 'A brand new password 2!' });
    expect(res.status).toBe(200);
    expect((await phone.get('/api/auth/me')).status).toBe(401);
    expect((await laptop.get('/api/auth/me')).status).toBe(200);
  });

  it('records who did it in the audit log', async () => {
    const admin = await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ben' });
    const a = await loggedIn('admin@example.com');
    await a.post('/api/admin/users').send({ name: 'VA', email: 'va@example.com', roleId: await roleId('virtual_assistant') });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'user.invited'));
    expect(rows[0]).toMatchObject({ actorUserId: admin.id, actorKind: 'user', actorLabel: 'Ben' });
    const [va] = await db.select().from(users).where(eq(users.email, 'va@example.com'));
    expect(va!.passwordHash).toBeNull();
  });
});

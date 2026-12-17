// Exercise the actual staff middleware on Preview inside one rolled-back
// transaction. No public test endpoint, persistent account, real login or mail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import type { Db } from '../server/db';
import { roles, users } from '../shared/schema';
import { authenticate, sameOrigin } from '../server/auth/authenticate';
import { authRoutes } from '../server/auth/routes';
import { hashPassword } from '../server/auth/password';
import { totp } from '../server/auth/totp';
import { HttpError } from '../server/lib/http';

export async function verifyPreviewAuth(db: Db) {
  if (process.env.VERCEL_ENV !== 'preview' || !process.env.REHEARSAL_DATABASE_URL) throw Error('Preview only');
  const rollback = new Error('Successful preview check');
  const email = randomUUID() + '@example.invalid';
  try {
    await db.transaction(async tx => {
      const [role] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key,'technician'));
      const password = randomUUID();
      const next = randomUUID() + '!';
      await tx.insert(users).values({ email, roleId:role.id, name:'Preview test', passwordHash:await hashPassword(password) });
      const app = express();
      app.use(express.json(), authenticate(tx), sameOrigin, authRoutes(tx));
      app.use((err: unknown, _req:express.Request, res:express.Response, _next:express.NextFunction) => {
        res.status(err instanceof HttpError ? err.status : 500).end();
      });
      const jar = new Map<string,string>();
      async function check(path: string, status: number, body?: object) {
        const call = body ? request(app).post(path).send(body) : request(app).get(path);
        const response = await call.set('Host','preview.example.invalid').set('Origin','https://preview.example.invalid')
          .set('Cookie',Array.from(jar.values()).join('; '));
        assert.equal(response.status,status,'Unexpected auth response for '+path);
        for (const header of response.get('Set-Cookie') ?? []) {
          const pair = header.split(';')[0];
          jar.set(pair.split('=')[0],pair);
        }
        return response.body;
      }
      await check('/login',200,{email,password});
      await check('/me',401);
      const { challenge } = await check('/state?enroll=1',200);
      assert(challenge.passwordChangeRequired && challenge.mode==='enroll');
      const code = totp(challenge.secret, Math.floor(Date.now()/30000));
      await check('/mfa',400,{code,newPassword:'No symbols here'});
      const result = await check('/mfa',200,{code,newPassword:next});
      assert(result.recoveryCodes?.length===8);
      await check('/me',200);
      await check('/logout',200,{});
      await check('/login',200,{email,password:next});
      assert((await check('/state',200)).challenge.mode==='verify');
      await check('/mfa',400,{code});
      await check('/me',401);
      await check('/mfa',200,{code:result.recoveryCodes[0]});
      await check('/me',200);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw new Error('Preview authentication check failed. ' +
      (error instanceof assert.AssertionError ? error.message : 'Check the schema and encryption configuration.'));
  }
  const [left] = await db.select({id:users.id}).from(users).where(eq(users.email,email));
  assert(!left,'Preview check failed to roll back.');
  console.log('Preview MFA passed: rotation, enrollment, session gating, replay denial, recovery and rollback.');
}

// "Sign in with Google" (decision D-21). Google only proves who someone is: they get in only if
// an admin already gave them a ProTech OS account (no public sign-up, decision D-07).
// Flow: OAuth 2.0 authorization code with PKCE and a nonce. The ID token comes straight from
// Google's token endpoint over TLS, so its claims are checked (issuer, audience, expiry, nonce,
// verified email) without fetching signing keys (OpenID Connect Core 3.1.3.7).
// The same redirect address also finishes "Connect Google Calendar" in Admin → Integrations (D-44): those state rows
// say purpose 'calendar_connect' and go to server/integrations/calendar/connection.ts, which stores the calendar
// tokens and returns to the admin page. A calendar state is never accepted as a sign-in, and a sign-in state is
// never accepted as a calendar connect.
import { Router, type Request } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { oauthStates, users } from '@shared/schema';
import type { Db } from '../db';
import { env, isProduction } from '../env';
import { badRequest, HttpError, notFound, parseBody, unauthorized } from '../lib/http';
import { acceptLink, canSignIn, findLink } from './invite-acceptance';
import { randomToken, sha256 } from '../lib/crypto';
import { audit } from '../core/audit';
import { cancelChallenge } from './mfa';
import { createVerifiedSession, destroySession } from './sessions';
import { finishCalendarConnect, takeCalendarState } from '../integrations/calendar/connection';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const STATE_MINUTES = 10;
// Only the system sign-in sheet returns here. Google still uses our registered HTTPS callback.
// The device keeps its own verifier separate from the server's Google PKCE verifier.
const IOS_RETURN = 'com.protechaudiovideo.os.owner.d7164a21://google/complete';
const iosToken = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const iosProof = z.object({ code: iosToken, verifier: iosToken }).strict();
const challengeFor = (secret: string) => createHash('sha256').update(secret).digest('base64url');
const identityProof = (sub: string, email: string) => sha256(JSON.stringify([sub, email.toLowerCase()]));
const stateCookie = (value: string) => stringifySetCookie({
  name: 'pt_google_state', value, maxAge: value ? STATE_MINUTES * 60 : 0,
  path: '/api/auth/google/callback', httpOnly: true, secure: isProduction(), sameSite: 'lax',
});

export function googleConfigured(): boolean {
  return Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);
}

/** Exchanges the code for tokens. Replaceable in tests so they never call Google (plan §7). */
export type TokenExchange = (body: URLSearchParams) => Promise<{ id_token?: string; error?: string }>;

let exchange: TokenExchange = async (body) => {
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  return (await res.json()) as { id_token?: string; error?: string };
};

export function setTokenExchange(fn: TokenExchange) {
  exchange = fn;
}

export interface GoogleClaims {
  iss: string;
  aud: string;
  sub: string;
  exp: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

export function decodeIdToken(idToken: string): GoogleClaims {
  const part = idToken.split('.')[1];
  if (!part) throw new Error('Malformed ID token');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as GoogleClaims;
}

/** Why a Google sign-in was refused; shown on the sign-in page. */
type Failure = 'google_invite' | 'google_cancelled' | 'google_expired' | 'google_failed' | 'google_unverified' | 'google_no_account';

/** The redirect address registered in Google Cloud for this app (sign-in and the calendar connect share it). */
export function googleRedirectUri(req: Request): string {
  const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
  return `${base.replace(/\/$/, '')}/api/auth/google/callback`;
}

export function googleRoutes(db: Db) {
  const r = Router();

  async function start(req: Request, invite?: { id: string; userId: string }, challenge?: string) {
    // The stored hash binds the app challenge to the exact request and the browser cookie.
    const state = challenge ? `ios.${challenge}.${randomToken()}` : randomToken();
    const codeVerifier = randomToken(48);
    const nonce = randomToken();
    const uri = googleRedirectUri(req);
    await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
    await db.insert(oauthStates).values({
      stateHash: sha256(state), codeVerifier, nonce, redirectUri: uri,
      expiresAt: new Date(Date.now() + STATE_MINUTES * 60_000),
      inviteLinkId: invite?.id, userId: invite?.userId,
    });
    const params = new URLSearchParams({
      client_id: env().GOOGLE_CLIENT_ID!,
      redirect_uri: uri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challengeFor(codeVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return { url: `${AUTH_URL}?${params}`, state };
  }

  // @mcp skip Interactive Google authorization requires the user's browser state cookie.
  r.get('/start', async (req, res) => {
    const parsed = iosToken.optional().safeParse(req.query.ios_challenge);
    if (!parsed.success) throw badRequest('Invalid app sign-in challenge.');
    if (!googleConfigured()) return void res.redirect(302, '/login?error=google_failed');
    const { state, url } = await start(req, undefined, parsed.data);
    res.append('Set-Cookie', stateCookie(sha256(state)));
    res.set('Cache-Control', 'no-store').redirect(302, url);
  });

  // The raw grant stays out of the provider URL. Bind this browser to the
  // login state and resolve the same, still-live grant again at callback.
  r.post('/invite', async (req, res) => {
    if (!googleConfigured()) throw new HttpError(503, 'Google sign-in is unavailable.');
    const { token } = parseBody(z.object({ token: z.string().min(1).max(256) }), req);
    const link = await findLink(db, token, 'google');
    if (link.authMethod !== 'google') throw notFound();
    const { state, url } = await start(req, link);
    res.append('Set-Cookie', stateCookie(sha256(state)));
    res.set('Cache-Control', 'no-store').json({ url });
  });

  // @mcp skip Google returns the interactive user's provider code and browser state here.
  r.get('/callback', async (req, res) => {
    const { code, state, error } = req.query;
    const appChallenge = typeof state === 'string' && /^ios\.([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/.exec(state)?.[1];
    res.set('Cache-Control', 'no-store');
    const fail = (reason: Failure) => res.redirect(302, `${appChallenge ? IOS_RETURN : '/login'}?error=${reason}`);
    if ((state && typeof state !== 'string') || (code && typeof code !== 'string') || (error && typeof error !== 'string')) {
      return fail('google_failed');
    }
    // An admin connecting Google Calendar: finish that and go back to Admin → Integrations. No sign-in happens.
    if (state) {
      const calendar = await takeCalendarState(db, state);
      if (calendar) return void res.redirect(302, await finishCalendarConnect(db, req, calendar, { code, error }));
    }
    if (!state || (!appChallenge && (error || !code))) return fail(error === 'access_denied' ? 'google_cancelled' : 'google_failed');
    if (!googleConfigured()) return fail('google_failed');

    // Single use: the state row is deleted as it is read.
    const [saved] = await db
      .delete(oauthStates)
      .where(and(eq(oauthStates.stateHash, sha256(state)), eq(oauthStates.purpose, 'login'), gt(oauthStates.expiresAt, new Date())))
      .returning();
    if (!saved) return fail('google_expired');
    if (parseCookie(req.headers.cookie ?? '').pt_google_state !== saved.stateHash) {
      return fail(saved.inviteLinkId ? 'google_invite' : 'google_expired');
    }
    res.append('Set-Cookie', stateCookie(''));
    if (error || !code) return fail(error === 'access_denied' ? 'google_cancelled' : 'google_failed');
    if (saved.inviteLinkId && !saved.userId) return fail('google_invite');

    let claims: GoogleClaims;
    try {
      const tokens = await exchange(
        new URLSearchParams({
          code,
          client_id: env().GOOGLE_CLIENT_ID!,
          client_secret: env().GOOGLE_CLIENT_SECRET!,
          redirect_uri: saved.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: saved.codeVerifier,
        }),
      );
      if (!tokens.id_token) throw new Error(tokens.error ?? 'No ID token');
      claims = decodeIdToken(tokens.id_token);
    } catch (err) {
      console.error('Google sign-in failed', err instanceof Error ? err.message : err);
      return fail('google_failed');
    }
    if (!claims || !ISSUERS.includes(claims.iss) || claims.aud !== env().GOOGLE_CLIENT_ID || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() || claims.nonce !== saved.nonce || typeof claims.sub !== 'string' || !claims.sub) {
      return fail('google_failed');
    }
    if (typeof claims.email !== 'string' || !claims.email || claims.email_verified !== true) return fail('google_unverified');

    const email = claims.email.toLowerCase();
    let userId: string;
    let accountEmail = email;
    if (saved.inviteLinkId) {
      // Never fall back to another existing account on an invite callback.
      try {
        userId = await acceptLink(db, saved.inviteLinkId, saved.userId!, { method: 'google', email, sub: claims.sub });
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) return fail('google_invite');
        throw err;
      }
    } else {
      let [user] = await db.select().from(users).where(eq(users.googleSub, claims.sub));
      if (!user) {
        // Only pre-policy accounts may link by email without an invitation.
        [user] = await db.update(users).set({ googleSub: claims.sub, updatedAt: new Date() })
          .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.googleSub), isNull(users.authMethod), eq(users.isActive, true)))
          .returning();
        if (user) await audit(db, null, { module: 'core', action: 'account.google_linked', entity: 'user', entityId: user.id, after: { email } });
      }
      if (!user || !canSignIn(user, 'google') || (user.authMethod === 'google' && user.email.toLowerCase() !== email)) {
        return fail('google_no_account');
      }
      userId = user.id;
      accountEmail = user.email;
    }

    if (appChallenge) {
      // No session in Safari, no Google token or reusable session in the return URL.
      // Reuse the short-lived state store, with a separate purpose for atomic redemption.
      const handoff = randomToken();
      await db.insert(oauthStates).values({
        stateHash: sha256(handoff), purpose: 'ios_complete', userId,
        codeVerifier: appChallenge, nonce: identityProof(claims.sub, accountEmail),
        redirectUri: IOS_RETURN, expiresAt: new Date(Date.now() + 90_000),
      });
      return res.redirect(302, `${IOS_RETURN}?code=${handoff}`);
    }

    // Recheck the account under lock after linking or accepting an invitation.
    // Google handles its own verification. Do not enroll an app authenticator here.
    const signedIn = await db.transaction(async tx => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (!user || !canSignIn(user, 'google') || user.googleSub !== claims.sub ||
          (user.authMethod === 'google' && user.email.toLowerCase() !== email)) return false;
      if (req.sessionId) await destroySession(tx, res, req.sessionId);
      await cancelChallenge(tx, req, res);
      const now = new Date();
      await tx.update(users).set({ lastLoginAt: now }).where(eq(users.id, userId));
      await createVerifiedSession(tx, req, res, userId, { googleVerifiedAt: now });
      return true;
    });
    if (!signedIn) return fail('google_no_account');
    res.redirect(302, '/');
  });

  // @mcp skip Only the initiating iPhone can redeem its interactive login. Agents must never receive a user session.
  r.post('/ios/finish', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { code, verifier } = parseBody(iosProof, req);
    const signedIn = await db.transaction(async tx => {
      const [proof] = await tx.delete(oauthStates).where(and(
        eq(oauthStates.purpose, 'ios_complete'), eq(oauthStates.stateHash, sha256(code)),
        eq(oauthStates.codeVerifier, challengeFor(verifier)), gt(oauthStates.expiresAt, new Date()),
      )).returning();
      if (!proof?.userId || !googleConfigured()) return false;
      const [user] = await tx.select().from(users).where(eq(users.id, proof.userId)).for('update');
      if (!user || !canSignIn(user, 'google') || !user.googleSub ||
          identityProof(user.googleSub, user.email) !== proof.nonce) return false;
      if (req.sessionId) await destroySession(tx, res, req.sessionId);
      await cancelChallenge(tx, req, res);
      await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await createVerifiedSession(tx, req, res, user.id, { googleVerifiedAt: proof.createdAt });
      return true;
    });
    if (!signedIn) throw unauthorized('Sign in with Google again.');
    res.status(204).end();
  });

  return r;
}

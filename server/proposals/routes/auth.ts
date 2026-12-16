import type { Hono } from 'hono';
import type { AppEnv } from '../http/hono';

/**
 * Fieldline's sign-in, first-run setup and logout are replaced by ProTech OS login (D-07), and its agent
 * tokens by ProTech OS bot tokens (Admin → Bot tokens). ProTech OS has one workspace, so there is no setup or
 * sign-up state (cut list A6). The web app still asks for /api/auth/state, so this answers it from the
 * ProTech OS session.
 */
export function registerAuthRoutes(app: Hono<AppEnv>) {
  app.get('/api/auth/state', (c) => {
    const ctx = c.get('ctx');
    const p = c.get('principal');
    return c.json({
      authenticated: !!p,
      user: p ? { name: p.displayName, email: p.email } : null,
      environment: ctx.config.env,
    });
  });
}

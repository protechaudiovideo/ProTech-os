// Sign in, first-run setup, and the invite / password-reset link page.
import { type FormEvent, type ReactNode, useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ApiError, get, post } from '@/lib/api';
import type { AuthMethod } from '@/lib/types';
import { useAuth } from '@/hooks/use-auth';
import { BrandLogo } from '@/components/brand-logo';

const GOOGLE_ERRORS: Record<string, string> = {
  google_no_account: 'That Google account is not set up in ProTech OS. Ask an admin to invite that email address.',
  google_unverified: 'Google has not verified that email address, so it cannot be used to sign in.',
  google_expired: 'The Google sign-in took too long. Please try again.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_failed: 'Google sign-in did not work. Please try again.',
  google_invite: 'Reopen your invitation and choose the Google account matching the invited email. If the link expired, ask an administrator for a new one.',
};

function GoogleButton({ label = 'Sign in with Google' }: { label?: string }) {
  return (
    <Button variant="outline" className="w-full" asChild data-testid="button-google">
      <a href="/api/auth/google/start">
        <svg viewBox="0 0 48 48" aria-hidden="true" className="size-4">
          <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
          <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
          <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
          <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
        </svg>
        {label}
      </a>
    </Button>
  );
}

function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
    </div>
  );
}

function AuthFrame({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-6">
        <BrandLogo className="mx-auto h-16" />
        <Card className="min-w-0 [overflow-wrap:anywhere]">
          <CardHeader>
            <CardTitle className="text-xl">{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </div>
  );
}

function useSubmit(action: () => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, onSubmit };
}

function Field({ id, label, ...props }: { id: string; label: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} data-testid={`input-${id}`} {...props} />
    </div>
  );
}

export function LoginPage() {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { data: state } = useAuth();
  const googleError = GOOGLE_ERRORS[new URLSearchParams(window.location.search).get('error') ?? ''];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/api/auth/login', { email, password });
    await qc.invalidateQueries();
    navigate('/');
  });
  return (
    <AuthFrame title="Sign in" description="Use the sign-in method in your ProTech OS invitation.">
      <form onSubmit={onSubmit} className="space-y-4">
        {(error ?? googleError) && <Alert variant="destructive"><AlertDescription data-testid="text-error">{error ?? googleError}</AlertDescription></Alert>}
        {state?.googleEnabled && (
          <>
            <GoogleButton />
            <OrDivider />
          </>
        )}
        <Field id="email" label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="password" aria-describedby="password-help" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <p id="password-help" className="text-sm text-muted-foreground">Forgot your password? Ask a ProTech OS administrator for a reset link.</p>
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-sign-in">{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
    </AuthFrame>
  );
}

export function SetupPage() {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ token: '', name: '', email: '', password: '' });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/api/auth/setup', form);
    await qc.invalidateQueries();
    navigate('/');
  });
  return (
    <AuthFrame title="Set up ProTech OS" description="Create the first admin account. You need the setup code from the server settings.">
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Field id="token" label="Setup code" required value={form.token} onChange={set('token')} autoComplete="off"
          aria-invalid={!!invalid.token} aria-describedby={invalid.token ? 'token-error' : undefined}
          onInvalid={e => setInvalid(v => ({ ...v, token: (e.target as HTMLInputElement).validationMessage }))}
          onInput={() => setInvalid(v => ({ ...v, token: '' }))} />
        {invalid.token && <p id="token-error" role="alert" className="text-sm text-destructive">{invalid.token}</p>}
        <Field id="name" label="Your name" required value={form.name} onChange={set('name')} autoComplete="name"
          aria-invalid={!!invalid.name} aria-describedby={invalid.name ? 'name-error' : undefined}
          onInvalid={e => setInvalid(v => ({ ...v, name: (e.target as HTMLInputElement).validationMessage }))}
          onInput={() => setInvalid(v => ({ ...v, name: '' }))} />
        {invalid.name && <p id="name-error" role="alert" className="text-sm text-destructive">{invalid.name}</p>}
        <Field id="email" label="Email" type="email" required value={form.email} onChange={set('email')} autoComplete="username"
          aria-invalid={!!invalid.email} aria-describedby={invalid.email ? 'email-error' : undefined}
          onInvalid={e => setInvalid(v => ({ ...v, email: (e.target as HTMLInputElement).validationMessage }))}
          onInput={() => setInvalid(v => ({ ...v, email: '' }))} />
        {invalid.email && <p id="email-error" role="alert" className="text-sm text-destructive">{invalid.email}</p>}
        <Field id="password" label="Password (10 characters or more)" type="password" required minLength={10} value={form.password} onChange={set('password')} autoComplete="new-password"
          aria-invalid={!!invalid.password} aria-describedby={invalid.password ? 'password-error' : undefined}
          onInvalid={e => setInvalid(v => ({ ...v, password: (e.target as HTMLInputElement).validationMessage }))}
          onInput={() => setInvalid(v => ({ ...v, password: '' }))} />
        {invalid.password && <p id="password-error" role="alert" className="text-sm text-destructive">{invalid.password}</p>}
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-setup">{busy ? 'Creating…' : 'Create admin account'}</Button>
      </form>
    </AuthFrame>
  );
}

export function AccountLinkPage({ token }: { token: string }) {
  const { data: state } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const info = useQuery<{ purpose: 'invite' | 'reset'; name: string; email: string; authMethod: AuthMethod | null }>({
    queryKey: ['account-link', token],
    queryFn: () => get(`/api/auth/link/${encodeURIComponent(token)}`),
    retry: false,
    gcTime: 0,
  });
  const { error, busy, onSubmit } = useSubmit(async () => {
    if (info.data?.authMethod === 'google') {
      const { url } = await post<{ url: string }>('/api/auth/google/invite', { token });
      window.location.assign(url);
      return;
    }
    if (password !== confirm) throw new ApiError(400, 'The two passwords do not match.');
    await post(`/api/auth/link/${encodeURIComponent(token)}`, { password });
    // Drop the used link and any cached data from a previously signed-in account.
    window.location.replace('/');
  });
  if (info.isLoading) return <AuthFrame title="One moment…"><p className="text-sm text-muted-foreground">Checking your link.</p></AuthFrame>;
  if (info.error || !info.data) {
    return <AuthFrame title="Link not valid"><p className="text-sm text-muted-foreground">{(info.error as Error)?.message ?? 'This link is not valid.'}</p></AuthFrame>;
  }
  const invite = info.data.purpose === 'invite';
  if (info.data.authMethod === 'google') {
    return (
      <AuthFrame title={`Welcome, ${info.data.name}`} description={`Accept your ProTech OS invitation with the Google account for ${info.data.email}.`}>
        <form onSubmit={onSubmit} className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {state?.googleEnabled && invite ? (
            <Button type="submit" disabled={busy} className="w-full" data-testid="button-accept-google">
              {busy ? 'Opening Google…' : 'Accept with Google'}
            </Button>
          ) : <p className="text-sm text-ink-muted">Google sign-in is unavailable. Contact your ProTech OS administrator.</p>}
        </form>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title={invite ? `Welcome, ${info.data.name}` : 'Choose a new password'} description={`${info.data.email} · Choose a password to ${invite ? 'finish setting up your account' : 'sign in again'}.`}>
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Field id="new-password" label="Password (10 characters or more)" type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        <Field id="confirm-password" label="Confirm password" aria-invalid={!!confirm && confirm !== password}
          aria-describedby={confirm && confirm !== password ? 'confirm-error' : undefined} type="password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        {confirm && confirm !== password && <p role="status" className="text-sm text-destructive" id="confirm-error">The two passwords do not match.</p>}
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-set-password">{busy ? 'Saving…' : invite ? 'Accept invitation' : 'Save password'}</Button>
        {invite && !info.data.authMethod && state?.googleEnabled && (
          <>
            <OrDivider />
            <GoogleButton label="Use Google instead" />
          </>
        )}
      </form>
    </AuthFrame>
  );
}

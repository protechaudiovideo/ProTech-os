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

function AuthFrame({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-6">
        <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="mx-auto h-16 w-auto dark:rounded-lg dark:bg-white dark:p-2" />
        <Card>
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/api/auth/login', { email, password });
    await qc.invalidateQueries();
    navigate('/');
  });
  return (
    <AuthFrame title="Sign in" description="ProTech OS">
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert variant="destructive"><AlertDescription data-testid="text-error">{error}</AlertDescription></Alert>}
        <Field id="email" label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-sign-in">{busy ? 'Signing in…' : 'Sign in'}</Button>
        <p className="text-center text-xs text-muted-foreground">Forgot your password? Ask an admin for a reset link.</p>
      </form>
    </AuthFrame>
  );
}

export function SetupPage() {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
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
        <Field id="token" label="Setup code" required value={form.token} onChange={set('token')} autoComplete="off" />
        <Field id="name" label="Your name" required value={form.name} onChange={set('name')} autoComplete="name" />
        <Field id="email" label="Email" type="email" required value={form.email} onChange={set('email')} autoComplete="username" />
        <Field id="password" label="Password (10 characters or more)" type="password" required minLength={10} value={form.password} onChange={set('password')} autoComplete="new-password" />
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-setup">{busy ? 'Creating…' : 'Create admin account'}</Button>
      </form>
    </AuthFrame>
  );
}

export function AccountLinkPage({ token }: { token: string }) {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const info = useQuery<{ purpose: 'invite' | 'reset'; name: string; email: string }>({
    queryKey: ['account-link', token],
    queryFn: () => get(`/api/auth/link/${encodeURIComponent(token)}`),
    retry: false,
  });
  const { error, busy, onSubmit } = useSubmit(async () => {
    if (password !== confirm) throw new ApiError(400, 'The two passwords do not match.');
    await post(`/api/auth/link/${encodeURIComponent(token)}`, { password });
    await qc.invalidateQueries();
    navigate('/');
  });
  if (info.isLoading) return <AuthFrame title="One moment…"><p className="text-sm text-muted-foreground">Checking your link.</p></AuthFrame>;
  if (info.error || !info.data) {
    return <AuthFrame title="Link not valid"><p className="text-sm text-muted-foreground">{(info.error as Error)?.message ?? 'This link is not valid.'}</p></AuthFrame>;
  }
  const invite = info.data.purpose === 'invite';
  return (
    <AuthFrame title={invite ? `Welcome, ${info.data.name}` : 'Choose a new password'} description={`${info.data.email} · Choose a password to ${invite ? 'finish setting up your account' : 'sign in again'}.`}>
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Field id="new-password" label="Password (10 characters or more)" type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        <Field id="confirm-password" label="Type it again" type="password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-set-password">{busy ? 'Saving…' : 'Save password'}</Button>
      </form>
    </AuthFrame>
  );
}

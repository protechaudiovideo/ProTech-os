// The page a TV or wall screen opens to become a Mission Control device (D-30b). The link's token is in the URL
// fragment, so it never reaches a server log; it is read here, removed from the address bar, checked, and only used
// when someone confirms on the screen (a link preview cannot sign anything in).
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { McError, mcFetch } from './lib/api';

type State = { kind: 'checking' } | { kind: 'ready'; name: string } | { kind: 'working' } | { kind: 'error'; message: string };

export default function DeviceLinkPage() {
  const [token] = useState(() => window.location.hash.replace(/^#/, ''));
  const [state, setState] = useState<State>({ kind: 'checking' });

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
    if (!token) {
      setState({ kind: 'error', message: 'This link is incomplete. Ask an admin for a new one.' });
      return;
    }
    mcFetch<{ name: string }>('POST', '/api/public/missioncontrol/device-link/check', { token })
      .then((r) => setState({ kind: 'ready', name: r.name }))
      .catch((e) => setState({ kind: 'error', message: e instanceof McError ? e.message : 'Could not check this link.' }));
  }, [token]);

  async function confirmScreen() {
    setState({ kind: 'working' });
    try {
      await mcFetch('POST', '/api/public/missioncontrol/device-link/redeem', { token });
      window.location.replace('/mission-control');
    } catch (e) {
      setState({ kind: 'error', message: e instanceof McError ? e.message : 'Could not sign this screen in.' });
    }
  }

  return (
    <div className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4 text-center">
        <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="mx-auto mb-2 h-12 w-auto dark:rounded-md dark:bg-white dark:px-2 dark:py-1" />
        <h1 className="text-2xl font-semibold" data-testid="text-device-title">Mission Control screen</h1>
        {state.kind === 'checking' && <p className="text-sm text-muted-foreground">Checking the link…</p>}
        {state.kind === 'error' && <p className="text-sm text-destructive" data-testid="text-device-error">{state.message}</p>}
        {(state.kind === 'ready' || state.kind === 'working') && (
          <>
            <p className="text-sm text-muted-foreground" data-testid="text-device-intro">
              {state.kind === 'ready' ? <>Sign this screen in as <span className="font-medium text-foreground">{state.name}</span>.</> : 'Signing in…'}{' '}
              It will show Mission Control only and stay signed in until an admin revokes it. Anyone signed in to ProTech OS in this browser is signed out.
            </p>
            <Button className="w-full" size="lg" disabled={state.kind === 'working'} onClick={() => void confirmScreen()} data-testid="button-use-screen">
              Use this screen for Mission Control
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

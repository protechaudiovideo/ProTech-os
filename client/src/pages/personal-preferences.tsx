import { useState } from 'react';
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Segmented } from '@/components/ds/segmented';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { Switch } from '@/components/ui/switch';
import { setSolidSurfaces, useSolidSurfaces } from '@/components/ui/glass';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useTheme } from '@/hooks/use-theme';
import { patch } from '@/lib/api';
import { isIPhoneApp } from '@/lib/iphone-app';
import { saveStartPage, startPage, startPages } from '@/lib/start-page';
import type { AuthState, Me } from '@/lib/types';
import { Group } from './grouped';

type LockChoice = NonNullable<Me['iphoneLock']>;
export function IPhoneLock({ user }: { user: Me }) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const mode = user.iphoneLock ?? 'immediate';
  const enabled = mode !== 'off';
  // The old shell always locks immediately, even after saving this preference.
  // This hint only controls explanatory text. iOS enforces the lock.
  const needsUpdate = isIPhoneApp() && !/\bProTechLock\/\d+/.test(navigator.userAgent);
  const save = useMutation({
    mutationFn: (iphoneLock: LockChoice) => patch<{ iphoneLock: LockChoice }>('/api/auth/iphone-lock', { iphoneLock }),
    retry: false,
    onSuccess: async ({ iphoneLock }) => {
      const queryKey = ['/api/auth/state'];
      await client.cancelQueries({ queryKey });
      client.setQueryData<AuthState>(queryKey, old => old?.user?.id === user.id
        ? { ...old, user: { ...old.user, iphoneLock } } : old);
    },
  });
  return <LayoutStack space="related" id="iphone-lock" className="px-3 py-2" aria-busy={save.isPending}>
    <label className="flex cursor-pointer items-center justify-between gap-3" htmlFor="iphone-lock-switch">
      <span className="text-sm font-medium">Face ID <span className="text-small font-normal text-ink-muted">· iPhone app</span>
        <span className="mt-0.5 block text-small font-normal text-ink-muted">
          {enabled ? 'Lock ProTech OS when you leave the app.' : 'Skip the unlock prompt when you return.'}
        </span>
      </span>
      <Switch id="iphone-lock-switch" data-testid="iphone-lock" aria-label="Face ID" className="shrink-0"
        disabled={save.isPending} checked={enabled}
        onCheckedChange={on => on ? save.mutate('fiveMinutes') : setConfirm(true)} />
    </label>
    {enabled && <Segmented<'immediate' | 'fiveMinutes'> aria-label="Lock after leaving" size="compact"
      value={mode} onChange={next => { if (!save.isPending && next !== mode) save.mutate(next); }}
      options={[{ value: 'immediate', label: 'Immediately' }, { value: 'fiveMinutes', label: 'After 5 min' }]} />}
    <p className="text-small text-ink-muted">{needsUpdate
      ? 'This iPhone still locks immediately. Your preference applies once you install ProTech OS build 12 or later.'
      : 'Applies to your iPhones with ProTech OS build 12 or later. Your phone can also use Touch ID or its passcode.'}</p>
    {save.isError && <p role="alert" className="text-small text-destructive">Couldn’t save your app lock setting. Try again.</p>}
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off app lock?</AlertDialogTitle>
          <AlertDialogDescription>Anyone using one of your unlocked iPhones could open your signed-in workspace. This applies to all your iPhones.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => save.mutate('off')}>Turn off</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </LayoutStack>;
}

function Appearance() {
  const { choice, setChoice } = useTheme();
  const solid = useSolidSurfaces();
  const [error, setError] = useState(false);
  return <>
    <LayoutRow className="justify-between px-3 py-2" id="appearance">
      <span className="text-sm font-medium">Appearance</span>
      <Segmented aria-label="Appearance" size="compact" fill={false} value={choice} onChange={setChoice}
        options={[
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
          { value: 'system', label: 'System', ariaLabel: 'System (match device)' },
        ]} />
    </LayoutRow>
    <div className="px-3 py-2">
      <label htmlFor="reduce-transparency" className="flex cursor-pointer items-center justify-between gap-3">
        <span className="text-sm font-medium">Reduce transparency
          <span className="block text-small font-normal text-ink-muted">Use solid backgrounds for navigation and search.</span>
        </span>
        <Switch id="reduce-transparency" className="shrink-0" aria-label="Reduce transparency" checked={solid}
          onCheckedChange={next => {
            try { setSolidSurfaces(next); setError(false); }
            catch { setError(true); }
          }} />
      </label>
      {error && <p role="alert" className="text-small text-destructive">Allow browser storage to save this display setting.</p>}
    </div>
  </>;
}

function StartPage({ user }: { user: Me }) {
  const [selected, setSelected] = useState(() => startPage(user)?.key ?? 'today');
  const [error, setError] = useState(false);
  const pages = startPages(user).sort((a, b) =>
    Number(b.key === 'today') - Number(a.key === 'today') || a.label.localeCompare(b.label));
  return <div className="px-3 py-2">
    <LayoutRow className="justify-between">
      <label className="min-w-0 flex-auto text-sm font-medium" htmlFor="start-page">Start page
        <span className="block text-small font-normal text-ink-muted" id="start-hint">Open here when you launch ProTech OS.</span>
      </label>
      <ChoiceField id="start-page" aria-label="Start page" aria-describedby="start-hint" className="max-w-full flex-auto sm:max-w-64"
        value={pages.some(item => item.key === selected) ? selected : 'today'}
        onChange={event => {
          const key = event.currentTarget.value;
          try { saveStartPage(user, key); setSelected(key); setError(false); }
          catch { setError(true); }
        }}>
        {pages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </ChoiceField>
    </LayoutRow>
    {error && <p role="alert" className="text-small text-destructive">Allow browser storage to save your start page.</p>}
  </div>;
}

function PreferenceLink({ title, detail, href }: { title: string; detail: string; href: string }) {
  return <Link href={href} className="flex min-w-0 items-center gap-3 px-3 py-2 hover:bg-accent focus-visible:bg-accent">
    <span className="min-w-0 flex-1 text-sm font-medium">{title}
      <span className="block text-small font-normal text-ink-muted">{detail}</span>
    </span>
    <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden />
  </Link>;
}

export function PersonalPreferences({ user }: { user: Me }) {
  return <LayoutStack space="group">
    <Group title="On this device">
      <StartPage key={user.id} user={user} />
      <Appearance />
    </Group>
    <Group title="Account and alerts">
      <PreferenceLink title="My account" detail="Sign-in and password options" href="/account" />
      {user.kind !== 'device' && <>
        <PreferenceLink title="Notifications" detail="Choose alerts by app and test this device" href="/settings/notifications" />
        <IPhoneLock key={user.id} user={user} />
      </>}
    </Group>
  </LayoutStack>;
}

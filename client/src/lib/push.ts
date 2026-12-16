// Phone push (decision D-16). On iPhone, push works once ProTech OS is added to the home screen.
import { get, post } from './api';

export type PushStatus = 'unsupported' | 'not-configured' | 'needs-install' | 'blocked' | 'off' | 'on' | 'reconnect' | 'error';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.register('/sw.js');
}

export async function pushStatus(): Promise<PushStatus> {
  const cfg = await get<{ configured: boolean }>('/api/notifications/push');
  if (!cfg.configured) return 'not-configured';
  if (isIos() && !isStandalone()) return 'needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub || Notification.permission !== 'granted') return 'off';
  const status = await post<{ registered: boolean }>('/api/notifications/push/status', { endpoint: sub.endpoint });
  return status.registered ? 'on' : 'reconnect';
}

export async function enablePush(): Promise<PushStatus> {
  // Ask synchronously from the user's tap, before network work consumes iOS user activation.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  const { publicKey } = await get<{ publicKey: string | null }>('/api/notifications/push');
  if (!publicKey) return 'not-configured';
  const reg = (await registerServiceWorker())!;
  await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  await post('/api/notifications/push/subscribe', sub.toJSON());
  return 'on';
}

export async function disablePush(): Promise<PushStatus> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await post('/api/notifications/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return 'off';
}

function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

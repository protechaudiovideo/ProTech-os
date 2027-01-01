import { MODULE_HOME } from './module-home';

const build = document.querySelector<HTMLMetaElement>('meta[name="protech-build"]')?.content;

// The worker saves only public executable assets. Never navigate, including when
// the controller changes while an editor or upload is active.
export function preparePageRecovery() {
  if (!build) return;
  try {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const prepare = () => worker.controller?.postMessage({ type: 'prepare-pages', build });
    // The previously installed notification worker may still control the first
    // visit. Send the same idempotent request when its replacement takes over.
    worker.addEventListener('controllerchange', prepare);
    prepare();
    return () => worker.removeEventListener('controllerchange', prepare);
  } catch { /* Storage may be disabled. The app must still open. */ }
}

export async function reportPageFailure(path: string, asset: boolean) {
  const segment = '/' + path.split('/')[1];
  const module = Object.keys(MODULE_HOME).find(key => MODULE_HOME[key]?.paths.includes(segment)) ?? 'shell';
  let version: 'changed' | 'current' | 'unknown' = 'unknown';
  try {
    if (build) {
      const response = await fetch('/', { cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4000) });
      const current = response.ok && (await response.text()).match(/<meta name="protech-build" content="([a-f0-9]{64})"/)?.[1];
      if (current) version = current === build ? 'current' : 'changed';
    }
  } catch { /* The network itself may be unavailable. */ }
  void fetch('/api/page-failures', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, referrerPolicy: 'origin',
    body: JSON.stringify({ module, kind: asset ? 'asset' : 'render', version }),
  }).catch(() => {});
  return version;
}

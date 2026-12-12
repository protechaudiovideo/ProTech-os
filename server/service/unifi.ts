// UniFi Site Manager device health, read only (plan 5.8; SVC-025). Off until UNIFI_SITE_MANAGER_API_KEY is set.
// Reads the official API (GET https://api.ui.com/v1/devices) for the site's UniFi host and shows each device's
// name, model, MAC, IP and online state. Never changes anything in UniFi. Tests hand in a fake fetch.
import type { Db } from '../db';
import { env } from '../env';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(20_000) });
export function setUnifiFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(20_000) }));
}

export const unifiConfigured = () => !!env().UNIFI_SITE_MANAGER_API_KEY;

export interface UnifiDevice { name: string; model: string | null; mac: string | null; ip: string | null; online: boolean; firmware: string | null }
export type UnifiHealth =
  | { state: 'needs_keys'; label: string }
  | { state: 'no_host'; label: string }
  | { state: 'error'; label: string }
  | { state: 'ok'; label: string; devices: UnifiDevice[]; online: number; offline: number; checkedAt: string };

const cache = new Map<string, { at: number; value: UnifiHealth }>();

export async function unifiHealth(_db: Db, hostId: string | null): Promise<UnifiHealth> {
  if (!unifiConfigured()) return { state: 'needs_keys', label: 'Off — add UNIFI_SITE_MANAGER_API_KEY in settings to see device health.' };
  if (!hostId) return { state: 'no_host', label: 'Add the site’s UniFi host id to see device health.' };
  const hit = cache.get(hostId);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value: UnifiHealth;
  try {
    const res = await fetchImpl(`https://api.ui.com/v1/devices?hostIds[]=${encodeURIComponent(hostId)}`, {
      method: 'GET', headers: { 'X-API-KEY': env().UNIFI_SITE_MANAGER_API_KEY!, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`UniFi answered ${res.status}.`);
    const data = (await res.json()) as { data?: Array<{ hostId?: string; devices?: Array<Record<string, unknown>> }> };
    const devices: UnifiDevice[] = (data.data ?? []).filter((h) => !h.hostId || h.hostId === hostId).flatMap((h) => h.devices ?? []).map((d) => ({
      name: String(d.name ?? d.model ?? 'Device'), model: d.model ? String(d.model) : null, mac: d.mac ? String(d.mac).toUpperCase() : null, ip: d.ip ? String(d.ip) : null,
      online: String(d.status ?? '').toLowerCase() === 'online', firmware: d.version ? String(d.version) : null,
    }));
    const online = devices.filter((d) => d.online).length;
    value = { state: 'ok', label: `${online} of ${devices.length} online`, devices, online, offline: devices.length - online, checkedAt: new Date().toISOString() };
  } catch (err) {
    value = { state: 'error', label: `Could not read UniFi: ${(err as Error).message}` };
  }
  cache.set(hostId, { at: Date.now(), value });
  return value;
}

export function clearUnifiCache() {
  cache.clear();
}

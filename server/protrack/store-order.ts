import { authenticated } from './shipping-evidence';

// Only the UI Store's exact US order-status page. Rebuild the destination
// locally, stripping click tracking and ignoring arbitrary redirects.
export function storeOrderPage(from: string, auth: string, text: string) {
  if (!/^(?:[^<>]*<store@ui\.com>|store@ui\.com)$/i.test(from.trim()) ||
    !authenticated(auth,'ui.com') || text.length > 1_048_576) return;
  const urls = new Set<string>();
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  for (const [raw] of text.matchAll(/https:\/\/[^"'<>\s]+/gi)) {
    if (raw.length>8192) continue;
    try {
      let link = new URL(raw.replace(/&amp;/gi,'&'));
      if (/^[\w-]+\.r\.[\w-]+\.awstrack\.me$/.test(link.hostname) && link.pathname.startsWith('/L0/')) {
        link = new URL(decodeURIComponent(link.pathname.split('/')[2]));
      }
      if (link.origin!=='https://store.ui.com' || link.username || link.password || link.hash) continue;
      const order = /^\/us\/en\/order\/([^/]+)\/status$/.exec(link.pathname)?.[1];
      const ids = link.searchParams.getAll('customerId');
      if (order && uuid.test(order) && ids.length===1 && uuid.test(ids[0])) {
        urls.add('https://store.ui.com/us/en/order/'+order+'/status?customerId='+ids[0]);
      }
    } catch { /* Skip broken links. */ }
  }
  return urls.size === 1 ? [...urls][0] : undefined;
}

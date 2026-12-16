// Mission Control's job: once ProTech OS sending is switched on (OUTBOUND_ENABLED=true), answers Ben gave while it was
// off, and a sync request made then, go to Grok's webhook exactly as they would have at the time (oldest first). It also
// removes old device-link rows. Nothing is sent while sending is off or the webhook is not configured.
import { registerJob } from '../platform/jobs';
import { assertWebhookConfigured, outboundEnabled } from './webhook';
import { sendHeld } from './store';
import { purgeDeviceLinks } from './devices';

registerJob({
  name: 'missioncontrol-outbox',
  schedule: '*/5 * * * *',
  leaseSeconds: 280,
  async run({ db }) {
    await purgeDeviceLinks(db);
    if (!outboundEnabled()) return 'Sending is off (OUTBOUND_ENABLED): held answers wait.';
    try {
      assertWebhookConfigured();
    } catch {
      return 'Grok webhook is not configured: held answers wait.';
    }
    const r = await sendHeld(db);
    return `Held answers sent: ${r.sent}, still held: ${r.failed}; sync request: ${r.sync}.`;
  },
});

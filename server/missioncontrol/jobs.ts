// Existing sync requests and device cleanup only. A toggled switch or restarted
// job cannot replay held, failed or unacknowledged answers.
import { registerJob } from '../platform/jobs';
import { assertWebhookConfigured, outboundEnabled } from './webhook';
import { sendHeldSync } from './store';
import { purgeDeviceLinks } from './devices';

registerJob({
  name: 'missioncontrol-outbox',
  schedule: '*/5 * * * *',
  leaseSeconds: 280,
  async run({ db }) {
    await purgeDeviceLinks(db);
    if (!outboundEnabled()) return 'Sending is off (OUTBOUND_ENABLED): saved answers are unchanged.';
    try {
      assertWebhookConfigured();
    } catch {
      return 'Grok webhook is not configured: saved answers are unchanged.';
    }
    return `Sync request: ${await sendHeldSync(db)}. Saved answers were left in place.`;
  },
});

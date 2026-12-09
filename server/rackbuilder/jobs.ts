// Rack Builder's AI front-panel worker (RCK-077) as a ProTech OS scheduled job. The app drained the queue in
// process after each job request and status poll; on Vercel that work could be frozen once the reply is sent,
// so a Vercel Schedule runs the same worker every minute (the in-process wake still runs off Vercel).
// The worker keeps the app's Postgres session lock, so two runs never process jobs at the same time.
import { registerJob } from '../platform/jobs';
import { wakeArtworkWorker } from './lib/artwork-worker';

registerJob({
  name: 'rackbuilder-artwork',
  schedule: '* * * * *',
  // One image job may take up to 180 s (the app's OpenAI timeout); the function may run 300 s.
  leaseSeconds: 290,
  async run() {
    await wakeArtworkWorker();
    return 'artwork queue drained';
  },
});

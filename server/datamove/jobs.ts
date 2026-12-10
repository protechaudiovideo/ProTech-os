// The data-move worker: every minute, carry on with the active run for about 240 s. When no run is
// active it does one query and returns. Vercel's function limit is 300 s (vercel.json).
import { registerJob } from '../platform/jobs';
import { tick } from './runner';

registerJob({
  name: 'datamove-worker',
  schedule: '* * * * *',
  leaseSeconds: 290,
  run: ({ db, log }) => tick(db, { log }),
});

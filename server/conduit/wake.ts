import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { assertWebhookConfigured, postToWebhook } from '../missioncontrol/webhook';

// Only the first committed queue action calls this. The durable review is the
// queue itself, so a failed notification never creates an approved-order retry.
export async function wakeConduitReview(
  db: Db, projectId: string, version: number,
): Promise<'sent' | 'held' | 'failed' | 'stale'> {
  if (env().VERCEL_ENV !== 'production' || !outboundEnabled()) return 'held';
  try { assertWebhookConfigured(); } catch { return 'held'; }

  const stale = new Error('Conduit review changed');
  let attempted = false;
  try {
    const sent = await postToWebhook({
      type: 'conduit_review_requested', source: 'protech-os', project_id: projectId, version,
      idempotency_key: `conduit-review:${projectId}:${version}`,
      text: 'Review only. Read projects_conduit_queue and match projectId and version. Stop if missing or changed. This is not an order approval. No purchase, claim, checkout or client contact is authorized.',
    }, {
      // The shared sender checks bot delivery and the destination allowlist first.
      async beforeAttempt() {
        const current = await db.execute(sql`
          select 1 from projects.conduit_plans c join projects.projects p on p.id = c.project_id
          where c.project_id = ${projectId} and c.version = ${version} and c.queued_at is not null
            and p.core_project_id is not distinct from c.job_id
            and lower(trim(coalesce(p.status, 'Active'))) = 'active'`);
        if (!current.rows.length) throw stale;
        attempted = true;
      },
    }, { attempts: 1 });
    return sent ? 'sent' : attempted ? 'failed' : 'held';
  } catch (error) {
    return error === stale ? 'stale' : 'failed';
  }
}

import { sql } from "drizzle-orm";
import { sha256 } from "../lib/crypto";

// Revisions are append-only, including moves and cancellations. Count only this
// signed-in employee's rows, using the worker prefix of the revision index.
export function crewSignal(userId: string) {
  return sql<string | null>`(select count(d.worker_id)::text from timeclock.users w
    left join timeclock.dispatch_revisions d on d.worker_id = w.id
    where w.core_user_id = ${userId} and w.is_active and w.login_enabled and w.employment_type = 'employee'
    group by w.id)`.mapWith(changes => sha256(`my-plan:${userId}:${changes}`));
}

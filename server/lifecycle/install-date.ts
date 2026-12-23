import { sql, type SQL } from 'drizzle-orm';

// Join core.job_lifecycle as jl. Lists predate the job schedule, so a crew or
// checklist edit alone must not discard their dates. Explicit clears do.
export const useListDate = sql`jl.install_start is null and not coalesce(jl.install_date_cleared, false)`;
export const jobInstallDate = (listDate: SQL) =>
  sql`case when ${useListDate} then ${listDate} else jl.install_start end`;

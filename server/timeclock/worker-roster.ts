import { eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { users as accounts } from "@shared/schema/core";
import { users } from "@shared/schema/timeclock";

// Both tables are named users. A left join keeps unlinked workers and historical
// names, and neither archive flag overwrites the other on reactivation.
export const linkedAccount = alias(accounts, "linked_account");
export const accountLink = eq(users.coreUserId, linkedAccount.id);
export const coreInactive = sql<boolean>`${linkedAccount.isActive} is false`;
export const rosterActive = sql<boolean>`${users.isActive} and ${linkedAccount.isActive} is not false`;

// KGEAR Calculator → kgear schema (docs/features/kgear-calculator.md, "ProTech OS status").
// The app's source schema is created by its start-up code (artifacts/api-server/src/lib/db.ts):
// users, projects, password_reset_tokens. Only saved projects carry data; each now belongs to the
// ProTech OS user with the same email as the project's old owner.
import { kgearProjects } from '@shared/schema';
import { loadSourceUsers, type SourceUser } from '../matching';
import { skip, type Copier } from '../types';

export const NO_OWNER = 'owner has no ProTech OS user';

export const kgearCopier: Copier = {
  key: 'kgear',
  label: 'KGEAR Calculator',
  envVar: 'SRC_KGEAR_DATABASE_URL',
  ignoredTables: {
    users: 'Logins: ProTech OS login replaces them (D-07). Read only to match project owners by email.',
    password_reset_tokens: 'Password reset links: ProTech OS login replaces them.',
  },
  steps: [
    {
      key: 'projects',
      label: 'Saved projects',
      source: { table: 'projects', key: 'id', columns: ['id', 'user_id', 'name', 'data', 'created_at', 'updated_at'] },
      target: kgearProjects,
      async prepare(ctx) {
        ctx.state.users = await loadSourceUsers(ctx.source, { table: 'users', id: 'id', email: 'email', name: ['first_name', 'last_name'] });
      },
      transform(row, ctx) {
        const owner = (ctx.state.users as Map<string, SourceUser>).get(String(row.user_id));
        const userId = ctx.person(owner?.email, { name: owner?.name || `KGEAR user #${row.user_id}`, what: 'KGEAR projects', ref: `projects #${row.id}` });
        if (!userId) return skip(NO_OWNER);
        return { id: row.id, user_id: userId, name: row.name, data: row.data, created_at: row.created_at, updated_at: row.updated_at };
      },
    },
  ],
};

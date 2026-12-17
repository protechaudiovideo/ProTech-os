// Creates the first admin from the command line (alternative to /setup):
//   OWNER_EMAIL=... OWNER_NAME=... OWNER_PASSWORD=... npm run create-owner
import { eq } from 'drizzle-orm';
import { roles, users } from '@shared/schema';
import { closeDb, getDb } from '../server/db';
import { ensureBuiltInRoles, userCount } from '../server/core/seed';
import { hashPassword, passwordProblem } from '../server/auth/password';

const { OWNER_EMAIL, OWNER_NAME, OWNER_PASSWORD } = process.env;
if (!OWNER_EMAIL || !OWNER_NAME || !OWNER_PASSWORD) throw new Error('Set OWNER_EMAIL, OWNER_NAME and OWNER_PASSWORD.');
const problem = passwordProblem(OWNER_PASSWORD);
if (problem) throw new Error(problem);
const db = getDb();
await ensureBuiltInRoles(db);
if ((await userCount(db)) > 0) throw new Error('Users already exist; invite people from Admin → Users instead.');
const [admin] = await db.select().from(roles).where(eq(roles.key, 'admin'));
await db.insert(users).values({ email: OWNER_EMAIL.toLowerCase(), name: OWNER_NAME, passwordHash: await hashPassword(OWNER_PASSWORD), passwordChangedAt: new Date(), roleId: admin!.id });
await closeDb();
console.log(`Admin ${OWNER_EMAIL} created.`);

import { and, eq, gt, count, sql } from "drizzle-orm";
import { db, aiUsage } from "../db";
import { InputError } from "./proposal-common";
import { requireAi } from "./openai";

export async function reserveAiCall(ownerId: string, kind: "pdf" | "artwork") {
  requireAi(); // ProTech OS: AI stays off until OPENAI_API_KEY is set, and nothing is counted.
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ai-${ownerId}`}))`);
    const [usage] = await tx.select({ n: count() }).from(aiUsage).where(and(eq(aiUsage.ownerId, ownerId),
      eq(aiUsage.kind, kind), gt(aiUsage.createdAt, new Date(Date.now() - 86400000))));
    if (usage.n >= (kind === "pdf" ? 10 : 6)) throw new InputError(`Daily ${kind} AI limit reached`, 429);
    const [recent] = await tx.select({ n: count() }).from(aiUsage).where(and(eq(aiUsage.ownerId, ownerId),
      gt(aiUsage.createdAt, new Date(Date.now() - 30000))));
    if (recent.n) throw new InputError("Wait 30 seconds between AI requests", 429);
    await tx.insert(aiUsage).values({ ownerId, kind });
  });
}
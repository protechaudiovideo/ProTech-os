// Payment settings (docs/features/payments.md PAY-050..PAY-056): stored in core.money_settings under "payments",
// all off by default. Live mode has its own confirmed, audited switch (PAY-052).
import { eq } from 'drizzle-orm';
import { moneySettings } from '@shared/schema';
import { DEFAULT_PAYMENT_SETTINGS, paymentSettingsSchema, type PaymentSettings } from '@shared/payments';
import type { Db } from '../db';

const KEY = 'payments';
const priorDefault = 'Payment is due by the date shown. Pay online by card or by bank transfer (ACH), or by check made out to ProTech Audio & Video. Thank you for your business.';

// A single snapshot of the previous default protects older invoices and schedules.
// No customer row, signed document or active setting is overwritten by the migration.
export async function earlierInstructions(db: Db) {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, 'payment-instructions-v1'));
  const text = (row?.value as { terms?: unknown } | undefined)?.terms;
  return { terms: typeof text === 'string' ? text.trim() : priorDefault, changedAt: row?.updatedAt };
}

export async function scheduleInstructions(db: Db, signedAt: Date | null) {
  if (signedAt) {
    const previous = await earlierInstructions(db);
    if (previous.changedAt && signedAt <= previous.changedAt) return previous.terms;
  }
  return (await getPaymentSettings(db)).terms;
}

export async function getPaymentSettings(db: Db): Promise<PaymentSettings> {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, KEY));
  const parsed = paymentSettingsSchema.safeParse({ ...DEFAULT_PAYMENT_SETTINGS, ...((row?.value as object) ?? {}) });
  if (!parsed.success) return DEFAULT_PAYMENT_SETTINGS;
  // A save of unrelated switches also persisted the old stock paragraph.
  // Leave any individually written instructions alone.
  return parsed.data.terms === priorDefault ? { ...parsed.data, terms: DEFAULT_PAYMENT_SETTINGS.terms } : parsed.data;
}

export async function savePaymentSettings(db: Db, patch: Partial<PaymentSettings>, userId: string | null): Promise<PaymentSettings> {
  const value = paymentSettingsSchema.parse({ ...(await getPaymentSettings(db)), ...patch });
  await db.insert(moneySettings).values({ key: KEY, value, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: moneySettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
  return value;
}

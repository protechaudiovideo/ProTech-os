// Payment settings (docs/features/payments.md PAY-050..PAY-056): stored in core.money_settings under "payments",
// all off by default. Live mode has its own confirmed, audited switch (PAY-052).
import { eq } from 'drizzle-orm';
import { moneySettings } from '@shared/schema';
import { DEFAULT_PAYMENT_SETTINGS, paymentSettingsSchema, type PaymentSettings } from '@shared/payments';
import type { Db } from '../db';

const KEY = 'payments';

export async function getPaymentSettings(db: Db): Promise<PaymentSettings> {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, KEY));
  const parsed = paymentSettingsSchema.safeParse({ ...DEFAULT_PAYMENT_SETTINGS, ...((row?.value as object) ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_PAYMENT_SETTINGS;
}

export async function savePaymentSettings(db: Db, patch: Partial<PaymentSettings>, userId: string | null): Promise<PaymentSettings> {
  const value = paymentSettingsSchema.parse({ ...(await getPaymentSettings(db)), ...patch });
  await db.insert(moneySettings).values({ key: KEY, value, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: moneySettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
  return value;
}

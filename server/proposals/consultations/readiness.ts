import { desc, inArray, isNotNull, and } from 'drizzle-orm';
import { consultations } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { getIntegrationSetting } from '../../integrations/settings';
import { calendarSource } from '../../integrations/calendar';
import { salesKey, webhookSecretState, resolveKey } from './settings';

// A switch says nothing about whether Plaud is actually delivering to this workspace.
// Keep credentials, customer identities and transcript content out of this response.
export async function consultationReadiness(db: Db) {
  const incoming = inArray(consultations.source, ['plaud', 'zapier']);
  const [setting, secret, sales, audio, calendar, [latest], [lastDraft]] = await Promise.all([
    getIntegrationSetting(db, 'plaud'),
    webhookSecretState(db),
    salesKey(db),
    resolveKey(db, 'deepgram'),
    calendarSource(db)
      .then(Boolean)
      .catch(() => false),
    db
      .select({ at: consultations.createdAt })
      .from(consultations)
      .where(incoming)
      .orderBy(desc(consultations.createdAt))
      .limit(1),
    db
      .select({ at: consultations.updatedAt })
      .from(consultations)
      .where(and(incoming, isNotNull(consultations.quoteId)))
      .orderBy(desc(consultations.updatedAt))
      .limit(1),
  ]);
  return {
    enabled: setting.enabled,
    receiver: secret.set,
    signedReceiver: secret.signatureReady,
    openai: Boolean(sales),
    deepgram: Boolean(audio),
    calendar,
    lastRecordingAt: latest?.at.toISOString() ?? null,
    lastProposalUpdatedAt: lastDraft?.at.toISOString() ?? null,
  };
}

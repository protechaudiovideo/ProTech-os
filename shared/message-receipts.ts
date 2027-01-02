import type { ChatPrefs } from './messages';

type StoredPreferences = Partial<ChatPrefs> & {
  adminReceipts?: boolean;
  adminChannelReceipts?: boolean;
};

/** Sharing never affects which receipts a sender can see. */
export function receiptDefaults(isAdmin: boolean) {
  return { receipts: !isAdmin, channelReceipts: !isAdmin };
}

// Keep in sync with the server-side readBy projection. Legacy choices and
// preferences saved before an employee's promotion cannot opt an admin in.
export function receiptSettings(isAdmin: boolean, preferences?: StoredPreferences | null) {
  const { receipts, channelReceipts, adminReceipts, adminChannelReceipts, ...rest } = preferences ?? {};
  const defaults = receiptDefaults(isAdmin);
  return {
    ...rest,
    receipts: (isAdmin ? adminReceipts : receipts) ?? defaults.receipts,
    channelReceipts: (isAdmin ? adminChannelReceipts : channelReceipts) ?? defaults.channelReceipts,
  };
}

export function savedPreferences(isAdmin: boolean, prefs: ChatPrefs): StoredPreferences {
  const { receipts, channelReceipts, ...rest } = prefs;
  return isAdmin ? { ...rest, adminReceipts: receipts, adminChannelReceipts: channelReceipts } : prefs;
}

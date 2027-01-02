// Leave newer pushes and unrelated app alerts alone. Browser support for
// enumerating notifications varies, so this must never fail a read receipt.
export async function dismissMessageAlerts(roomId: string, through: number) {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.getNotifications) return;
    const prefix = `message:${roomId}:`;
    for (const alert of await registration.getNotifications()) {
      if (alert.tag.startsWith(prefix) && Number(alert.tag.slice(prefix.length)) <= through) alert.close();
    }
  } catch { /* Device notification access may be unavailable. */ }
}

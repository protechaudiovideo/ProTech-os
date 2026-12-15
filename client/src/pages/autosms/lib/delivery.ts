import type { SettingsView } from "../AutoSmsApp";

// Presentation only. Mirror the manual-send and provider checks without
// estimating delivery from a settings form that hasn't been saved.
export function delivery(settings: SettingsView) {
  const mode = settings.sendMode === "auto" ? "Auto Send" : settings.sendMode === "manual_approval" ? "Manual" : "Dry Run";
  const provider = settings.clicksend?.usernameSet && settings.clicksend?.apiKeySet;
  const status = !settings.globalSendEnabled ? "Paused"
    : settings.sendMode === "dry_run" ? "Log only"
    : !settings.outboundEnabled || !provider ? "Held" : "Active";
  const reason = !settings.outboundEnabled ? "Texting is off in ProTech OS."
    : !provider ? "ClickSend setup is incomplete." : "";
  return { mode, status, reason };
}

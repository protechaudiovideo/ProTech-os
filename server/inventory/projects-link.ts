// The Projects → Inventory link inside ProTech OS (plan §5: "an in-codebase call between the Projects and
// Inventory modules"). Both apps' own code is kept: Projects' outbox still delivers each stock event exactly
// once and Inventory's receiver still matches, deducts, flags and restores. Only the address changes: Projects
// posts to Inventory's private 127.0.0.1 server with a per-process key, so nothing leaves the server and the
// live Replit apps are never called. A job every minute replaces the app's 60-second timer.
import { registerJob } from "../platform/jobs";
import { setInventoryReceiver } from "../projects/inventory-receiver";
import { deliverInventoryDeduction } from "../projects/inventory-deduction-worker";
import { syncInventoryReservedNotes } from "../projects/inventory-reserved-notes";
import { projectsReceiver } from "./index";

setInventoryReceiver(projectsReceiver);

/** Delivers queued stock events (oldest first), then refreshes the reserved-stock notes on Projects items. */
export async function runProjectsInventorySync(budgetMs = 45_000): Promise<string> {
  const started = Date.now();
  let handled = 0;
  while (handled < 200 && Date.now() - started < budgetMs && (await deliverInventoryDeduction())) handled++;
  await syncInventoryReservedNotes();
  return `${handled} stock event(s) handled; reserved notes refreshed`;
}

registerJob({
  name: "projects-inventory-sync",
  schedule: "* * * * *",
  leaseSeconds: 55,
  run: () => runProjectsInventorySync(),
});

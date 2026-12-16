// ProTech OS: where the Projects module reaches the Inventory module. In ProTech OS both are in one codebase,
// so instead of the Replit apps' HTTP webhook (INVENTORY_BASE_URL / INVENTORY_API_KEY) the Inventory module
// registers its private 127.0.0.1 address and a per-process key here (server/inventory/projects-link.ts).
// Nothing leaves the server. Unset (as in the app's own tests), the app's original rules apply unchanged.
export type InventoryReceiver = { baseUrl: string; apiKey: string };

let receiver: (() => Promise<InventoryReceiver>) | undefined;

export function setInventoryReceiver(fn: (() => Promise<InventoryReceiver>) | undefined) {
  receiver = fn;
}

/** Fills in the Inventory module's address and key when the caller did not pass its own. */
export async function linkedInventory<T extends { baseUrl?: string; apiKey?: string }>(options: T): Promise<T> {
  if (options.baseUrl || !receiver) return options;
  const linked = await receiver();
  return { ...options, baseUrl: linked.baseUrl, apiKey: options.apiKey ?? linked.apiKey };
}

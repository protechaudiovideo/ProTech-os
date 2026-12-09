import { storage } from "./storage";

/** Active pickup_location dropdown values, read fresh at write time. */
export async function activePickupLocationOptions(): Promise<string[]> {
  const options = await storage.getDropdownOptionsByType("pickup_location");
  return options.filter(option => option.isActive !== false).map(option => option.value);
}

import { db, devices } from "../db";

// Starter catalog is explicitly unverified. Unknown dimensions, electrical specs and prices stay null.
const starters = [
  ["Ubiquiti (UniFi)", "Dream Machine Pro", "networking", 1, "https://store.ui.com/us/en/category/all-unifi-cloud-gateways/products/udm-pro"],
  ["Control4", "CORE 3", "control", 0, "https://www.control4.com/solutions/products/controllers/"],
  ["Sonos", "Port", "control", 0, "https://www.sonos.com/en-us/shop/port"],
  ["Lutron", "Caséta Smart Hub", "control", 0, "https://www.casetawireless.com/us/en/products/expansion-kits-and-smart-bridge"],
  ["Q-SYS", "Core 110f", "control", 1, "https://www.qsys.com/products-solutions/q-sys/processing/core-110f/"],
  ["Crestron", "CP4", "control", 0, "https://www.crestron.com/Products/Control-Hardware-Software/Hardware/Control-Systems/CP4"],
  ["Araknis", "AN-210-SW-R-16-POE", "networking", 0, "https://www.snapav.com/shop/en/snapav/araknis"],
  ["WattBox", "WB-800-IPVM-12", "power", 0, "https://www.snapav.com/shop/en/snapav/wattbox"],
  ["Episode", "EA-AMP-8D-70A", "amplification", 0, "https://www.snapav.com/shop/en/snapav/episode"],
  ["Middle Atlantic", "U1", "accessories", 1, "https://www.legrandav.com/products/racks"],
] as const;

export async function seedStarterDevices() {
  for (const [manufacturer, model, category, ru, productUrl] of starters) {
    await db.insert(devices).values({
      manufacturer, model, category, ru: ru || null, width: null, productUrl,
      verified: false, rackMountable: null,
      notes: `Unverified starter reference; ${ru === 0 ? "RU unknown; " : ""}rack width/mount compatibility and all unspecified technical fields must be checked against manufacturer documentation. Source: ${productUrl}`,
    }).onConflictDoNothing();
  }
}
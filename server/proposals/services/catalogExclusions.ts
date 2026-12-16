import { partKey } from '@shared/proposals/catalogIdentity';

// ProTech's reviewed D-Tools exclusions. Only suppress automatic re-creation.
// An explicit manual product can still be added from the catalog editor.
const exclusions = new Set([
  partKey("ADI Pro", "811914029960"),
  partKey("Chamberlain", "MYQ-G0303-SP"),
  partKey("Clara Shades", "Motorized Shade"),
  partKey("Comcast Business", "CBR2"),
  partKey("cresza", "TVAMP2"),
  partKey("EPV Screens", "FRT100HUST-DS"),
  partKey("Hanwha Vision", "QND-C8013R"),
  partKey("Hisense Residential", "L9Q"),
  partKey("Hisense Residential", "PL1"),
  partKey("LEDMAN", "LV138Pro"),
  partKey("ProCo Sound", "AODDP-4XF"),
  partKey("ProConnect", "189941"),
  partKey("Qolsys", "IQPK048"),
  partKey("Shade Innovations", "Nino Manual Shades"),
  partKey("UltraTech Power Products", "811914025719"),
  partKey("Western Digital", "HDD2TWDP"),
  partKey("AIRTAK", "1/2 Inch EMT Offset Connectors, 6 Pack, UL Listed, Zinc Alloy"),
  partKey("OSD Audio", "300W In-Wall Volume Control"),
  partKey("wabracket", "C-R-SE"),
  partKey("Zooz", "ZEN74"),
  partKey("IC Realtime", "NVR-MX08POE-1U16MP1-10TB"),
  partKey("Ring", "B08TG6NCTS"),
  partKey("Shure", "SLXD24D/SM58"),
]);

export const isExcluded = (manufacturer: string | undefined, sku: string) =>
  exclusions.has(partKey(manufacturer, sku));

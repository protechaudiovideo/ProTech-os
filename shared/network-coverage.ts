import { hardwareFor } from './network-hardware';
import { stream } from './network-retention';

type Identity = { sku: string; model?: string; name?: string; manufacturer?: string; category?: string };
export const inWallT5 = (sku: string) => /^C4-T5IW\d{1,2}(?:-(?:WH|BL))?$/i.test(sku);

// The G6 Instant ships with a USB supply and uses Wi-Fi. A separately ordered
// PoE adapter or a dedicated cable must be planned on its own evidence.
// https://techspecs.ui.com/unifi/physical-security/uvc-g6-ins
export const localPowerCamera = (sku?: string) => /^UVC-G6-INS(?:-[WB])?$/i.test(sku?.trim() ?? '');

// Only a known profile can certify a load. The patterns below route unmatched equipment
// into Engineering for review. A product name alone cannot prove a zero draw.
export function networkSku(raw: string, name = '', manufacturer = '', category = '') {
  const sku = raw.trim();
  const spec = hardwareFor(sku);
  if (spec) return spec.sku;
  if (localPowerCamera(sku)) return null;
  if (
    /^(?:C4-CORE(?:1|3|5|-LITE-(?:TS-)?V-BL)|1588447|1588466|PROA\d+\.\d+|SONOS-(?:AMP|PORT)|OVRC-300-PRO|WB-800-IPVM-(?:6|12))$/i.test(
      sku,
    )
  )
    return 'LAN';
  // This Wi-Fi model can use an optional wired adapter. Keep it visible
  // in both storage and network review until the actual feed is identified.
  if (/^G4 Doorbell Pro$/i.test(sku)) return 'UVC-G4-DOORBELL-PRO';
  // Passive accessories, wireless sensors and dry contact controls do not occupy switch ports.
  if (
    /^(?:USW-Flex-Utility|UA-Button|UA-Card-.*|UA-Lock-.*|UACC-Lock-.*|UP-Sense|UP-Chime-US|USL-(?:Alarm-Keypad|Entry|Environmental|GlassBreak|Motion|Relay|Smoke|Siren))$/i.test(
      sku,
    )
  )
    return null;
  if (
    /\b(?:brackets?|junction boxes?|junction box|keystone|patch panel|wall plates?|mounting plate|mounting kit|weather shield|camera mount|gang box|tilt wedge)\b/i.test(
      name,
    )
  )
    return null;
  // In-wall T5 panels need their own power verification. Never borrow
  // the T4 rating or count an accessory such as a backbox as a panel.
  if (inWallT5(sku) && !/\b(?:back[ -]?box|adapter|kit)\b/i.test(name)) return sku;
  if (
    /^(?:AN-\d+-(?:AP|SW)-|UVC-|UAP-|C4-T4IW|U[67](?:-|\+)|U[AD]M-|USW-|UA-|UDW\b|UNVR\b|UCK-|U5G\b|UDB-|UP-|UCI$|USL-|UACC-Retrofit-PoE)/i.test(
      sku,
    )
  )
    return sku;
  if (
    /\b(?:mount|cable|bracket|utility|cover|accessory|accessories|patch|door closer|adapter plate|rack ears|hard drive)\b/i.test(
      name + ' ' + sku,
    )
  )
    return null;
  if (
    /\b(?:PoE|ethernet switch|network switch|PoE injector)\b/i.test(name) ||
    (/\b(?:unifi|ubiquiti|araknis)\b/i.test(manufacturer + ' ' + name) &&
      /\b(?:hubs?|gateways?|switch(?:es)?|access points?|cameras?|doorbells?|intercom|readers?|recorder|bridge|dream wall|dream machine|viewports?|modem|router|controllers?|cloudkey)\b/i.test(
        name + ' ' + category,
      ))
  )
    return sku || 'UNKNOWN-POE';
  return null;
}

export function networkCoverage(item: Identity) {
  const model = item.model?.trim() ?? '';
  const spec = hardwareFor(item.sku) ?? hardwareFor(model);
  const sku = spec?.sku ?? networkSku(item.sku, item.name, item.manufacturer, item.category) ?? networkSku(model);
  if (!sku) return null;
  const missing: string[] = [];
  if (!hardwareFor(sku) || sku === 'UNKNOWN-POE')
    missing.push('Network interface, link speed, power method and maximum draw');
  if (/^UVC-/i.test(sku) && !stream(sku.toUpperCase())) missing.push('Camera streams and recording bitrate');
  return { sku, missing };
}

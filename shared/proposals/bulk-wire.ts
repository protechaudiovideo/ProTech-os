// A unit of wire stock may be a box, a reel or a foot. None is an
// installation unit. Use the same test when copying a product to a quote
// and when reconciling the estimator's independently counted routes.
type Product = {
  name: string;
  category?: string | null;
  sku?: string | null;
  model?: string | null;
};

export const networkCable =
  /\b(?:cat(?:egory)?\s*[- ]?(?:[5-8][ae]?(?:pl|s)?|six(?:es)?)|ethernet|data|network|twisted pair)\b/i;
const wire = /\b(?:cables?|wires?|utp|stp|cmr|cmp)\b/i;
const trade =
  /\b(?:speakers?|alarm|security|led|shade|curtain|blind|drape|coax(?:ial)?|rg[ -]?(?:6|59)|[12]\d[/-][2468])\b/i;
const stock =
  /\b(?:bulk|spools?|reels?|rolls?|drums?|unterminated|per[ -](?:ft|foot|met(?:er|re))|by the foot|pull[ -]box|cut[ -]length)\b/i;
const structured =
  /\b(?:structured|direct[ -]burial|plenum|riser|in[ -]wall|cm[prx]|cl[23][pr]?|[12]\d[/-][2468])\b/i;
const bareCable = /\b(?:cat(?:egory)?[ -]?[5-8][ea]?|rg[ -]?(?:6|59)|coax(?:ial)?|fib(?:er|re)(?: optic)?|[12]\d[/-][2468])\b/i;
const longRun =
  /\b(?:[2-9]\d\d|[1-9],?\d{3})[ -]?(?:ft\b|feet\b|foot\b|['′])|\b(?:100|152|305|500|1000)[ -]?(?:m|meters?|metres?)\b/i;
const length = /\b\d+(?:\.\d+)?[ -]?(?:ft\b|feet\b|foot\b|['′]|m\b|meters?\b|metres?\b)/i;
const excluded =
  /\b(?:patch|power strips?|speaker terminals?|back[ -]?box|junction box|cords?|jumpers?|hdmi|plugs?|jacks?|keystones?|adapters?|extenders?|testers?|wall plates?|usb|connectors?|couplers?|pull(?:ing)? (?:line|string|rope|tape)|fish tape|brackets?|supply|management|organizer|clips?|ties|strippers?|bars?|leads?|harness|pre[- ]?terminated|enclosures?|covers?|splitters?|converters?|decoders?|receivers?|install(?:ation)?|labor|services?)\b/i;
const toolsAndHardware =
  /\b(?:dispensers?|tools?|crimpers?|reel stands?|caddies|caddy|trays?|supports?|kits?|cutters?|detectors?|retractable|hooks?|clamps?|magnets?|labels?|locators?)\b/i;
const interconnect =
  /\b(?:interconnects?|rca|xlr|toslink|optical audio|s\/?pdif|trs|trrs|(?:fe)?male[ -]to[ -](?:fe)?male)\b/i;
const wireSku =
  /\b(?:(?:NST|SP)-(?:CAT[56][AE]?(?:PL)?|1[246][24])(?:-DB)?-(?:250|500|1000)|SB-22[24](?:PL)?-SLD-500|LMR®?400 Equivalent Coaxial Cable 100ft)\b/i;

export function hasWirePackage(line: Product): boolean {
  return (
    stock.test(line.name) ||
    stock.test(line.category ?? '') ||
    longRun.test(line.name) ||
    /\bbox(?:es)?\b/i.test(line.name) ||
    wireSku.test([line.name, line.sku, line.model].join(' '))
  );
}

export function isBulkWire(line: Product): boolean {
  const { name } = line;
  if (excluded.test(name) || toolsAndHardware.test(name)) return false;
  const identity = [name, line.sku, line.model].join(' ');
  if (wireSku.test(identity) || /\bQSC-M\b/i.test(identity)) return true;
  const label = [name, line.category].join(' ');
  const network = networkCable.test(name);
  const type = network || trade.test(name);
  const material = wire.test(name);
  const packaged = hasWirePackage(line);
  if (interconnect.test(label) && !packaged && !structured.test(name) && !network) return false;
  // Short premade network leads often omit "patch" from the product name.
  // Cut lengths marked as such, conductor gauges and per-foot wire are stock.
  if (!packaged && length.test(name) && !structured.test(name)) return false;
  if (packaged && (bareCable.test(name) || (material && (type || stock.test(label) || longRun.test(name))))) return true;
  return material && (type || structured.test(name) || networkCable.test(label));
}

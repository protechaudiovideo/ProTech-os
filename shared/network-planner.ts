import { hardwareFor } from './network-hardware';
import { stream } from './network-retention';
export const NETWORK_VERSION = '2026.12.21.2';
import type {
  NetworkNode,
  NetworkPlan,
  NetworkResult,
  NetworkHardware,
  PowerMode,
  NetworkIssue,
} from './network-types';
export { hardwareFor, NETWORK_HARDWARE } from './network-hardware';

type Port = NonNullable<NetworkHardware['ports']>[number];
type Link = NetworkResult['links'][number];
const tiers: PowerMode[] = ['none', 'PoE', 'PoE+', 'PoE++', 'PoE+++'];
const tier = (feed: PowerMode) => Math.max(0, tiers.indexOf(feed));
// PSE class reservations and the device's rated draw are different values.
// https://help.ui.com/hc/en-us/articles/115000263008-PoE-Availability-and-Modes
const reservation: Partial<Record<PowerMode, number>> = { PoE: 15.4, 'PoE+': 30, 'PoE++': 60, 'PoE+++': 100 };
const round = (w: number) => Math.round(w * 100) / 100;
const copper = (p: Port) => p.media !== 'fiber';
const maxConnections = (capacity: number) =>
  capacity === 16 ? 10 : capacity === 24 ? 18 : capacity === 48 ? 38 : capacity;
type State = {
  n: NetworkNode;
  hw?: NetworkHardware;
  children: State[];
  upstream?: Port;
  source?: NetworkHardware;
  assignment?: Port;
  feed: PowerMode;
  draw: number | null;
  total: number | null;
  knownDraw?: number;
  occupied: Set<number>;
  traffic: number;
  inbound: number;
  required: number;
};
const remote = (s: State) => !!s.hw?.ports?.some((p) => p.input);
function preferredFeed(s: State, available: PowerMode): PowerMode {
  if (!remote(s)) return s.feed;
  if (s.source?.kind === 'adapter') return 'AC';
  if (s.n.feed) return s.n.feed;
  const supported = tiers.filter((m) => s.hw?.budgets?.[m] != null);
  return supported.filter((m) => tier(m) <= tier(available)).at(-1) ?? supported[0];
}
function rate(s: State, p?: Port) {
  const max = Math.min(
    s.n.cableMbps ?? Infinity,
    s.n.speed ?? Infinity,
    s.hw?.speed ?? Infinity,
    s.source?.kind === 'injector' ? (s.source.speed ?? 0) : Infinity,
  );
  if (s.upstream && p && s.upstream.media !== 'combo' && p.media !== s.upstream.media) return 0;
  if (!s.upstream && p?.media === 'fiber') return 0;
  return (
    (p?.rates ?? s.upstream?.rates ?? []).find((r) => r <= max && (!s.upstream || s.upstream.rates.includes(r))) ?? 0
  );
}
// The Alarm Hub's 90 W maximum is available only with a 90 W feed.
// Reserve the entire lower input when running on its 60 W supply.
function alarmDraw(s: State, mode: PowerMode) {
  return s.hw?.sku === 'UP-AlarmHub-Kit' && preferredFeed(s, mode) === 'PoE++' ? Math.max(60, s.n.watts ?? 0) : s.draw;
}
function supports(s: State, p: Port, allowance: number) {
  if (p.input) return false;
  const source = s.source ?? p;
  const mode = 'poe' in source ? source.poe : (source.feed ?? 'none');
  const feed = preferredFeed(s, mode);
  if ((feed === 'AC' || feed === 'none') && !remote(s)) return true;
  if (tier(mode) < tier(feed) || (alarmDraw(s, mode) ?? 0) > (source.watts ?? 0)) return false;
  if (!remote(s)) return true;
  const budget = s.hw?.budgets?.[feed];
  return budget != null && budget >= (s.total ?? 0) * allowance - 1e-6;
}
function selectPort(s: State, available: Port[], allowance: number) {
  // Fit actual needs first. Prefer a free compatible port that leaves the expansion allowance intact.
  const score = (port: Port) => {
    const speed = rate(s, port);
    return (
      (!speed ? 1e8 : 0) +
      (!supports(s, port, 1) ? 1e7 : 0) +
      (speed < Math.max(s.required, s.traffic, s.inbound) ? 1e6 : 0) +
      (!supports(s, port, allowance) ? 1e5 : 0) -
      speed +
      10 * tier(port.poe) +
      port.number / 100
    );
  };
  return available.reduce<Port | undefined>((best, p) => (!best || score(p) < score(best) ? p : best), undefined);
}

export function calculateNetwork(plan: NetworkPlan): NetworkResult {
  const issues: NetworkIssue[] = [];
  const issue = (node: string, level: NetworkIssue['level'], code: string, message: string) =>
    issues.push({ node, level, code, message });
  const result: NetworkResult = {
    version: NETWORK_VERSION,
    status: 'pass',
    issues,
    devices: 0,
    dark: 0,
    links: [],
    switches: [],
  };
  const nodes = new Map<string, State>();
  const ids = new Set<string>();
  // A supply in the bill of materials is not an additional endpoint. Pair each
  // one with a single connection. Blank scenarios can model inline supplies.
  const supplies = new Map<string, NetworkNode[]>();
  const usedSupplies = new Map<string, number>();
  const allowance = 1 + Math.max(0, plan.reservePercent ?? 20) / 100;
  for (const n of plan.nodes) {
    if (!n.id || ids.has(n.id)) {
      issue(n.id, 'error', 'duplicate', 'Give every endpoint and switch a unique ID.');
      continue;
    }
    ids.add(n.id);
    if (n.dark) {
      if (n.sku !== 'LAN' || n.injector || n.parent || n.port || n.uplink)
        issue(n.id, 'error', 'dark', 'Only an unpatched LAN prewire can be excluded from port and power counts.');
      result.dark++;
      continue;
    }
    const hw = hardwareFor(n.sku);
    const source = n.injector ? hardwareFor(n.injector) : undefined;
    if (n.injector && source?.kind !== 'adapter' && source?.kind !== 'injector')
      issue(n.id, 'error', 'supply', 'Select a supported injector or adapter.');
    if (hw?.kind === 'injector' || hw?.kind === 'adapter') {
      if (n.parent || n.port || n.uplink || n.injector)
        issue(
          n.id,
          'error',
          'placement',
          'Attach this supply through the powered device, without assigning it a switch port.',
        );
      const units = supplies.get(hw.sku) ?? [];
      units.push(n);
      supplies.set(hw.sku, units);
      continue;
    }
    // UniFi injectors are passive. Only the models explicitly documented
    // with the 60 W adapter can bypass individual compatibility verification.
    if (
      source?.kind === 'injector' &&
      !(source.sku === 'U-PoE++' && (hw?.sku === 'USW-Flex' || hw?.sku === 'USW-Ultra'))
    )
      issue(
        n.id,
        'review',
        'passive-injector',
        'Verify voltage, pinout and passive power support for ' + source.sku + ' with ' + n.sku + ' before connection.',
      );
    if (source) usedSupplies.set(source.sku, (usedSupplies.get(source.sku) ?? 0) + 1);
    if (!hw?.ports || hw.kind === 'device') result.devices++;
    if (hw?.sku === 'UAP-AC-Lite' && n.existing)
      issue(
        n.id,
        'review',
        'revision',
        'Verify this installed AC Lite revision accepts standard PoE before connecting it.',
      );
    if (hw && /^UVC-/i.test(hw.sku) && !stream(hw.sku.toUpperCase()) && !n.trafficMbps)
      issue(
        n.id,
        'review',
        'camera-rate',
        'Enter the peak combined recording rate for ' + hw.name + ' before approving uplink capacity.',
      );
    if (hw?.sku === 'UNVR-Instant')
      issue(
        n.id,
        'review',
        'recorder-output',
        'Only the recorder uplink is mapped. Verify its integrated camera ports, PoE output and recording limits separately.',
      );
    if (n.feed === 'passive')
      issue(n.id, 'error', 'passive', 'Passive power requires separate voltage, polarity and pinout verification.');
    if (!hw || (!hw.ports && (!hw.feed || hw.watts == null))) {
      issue(
        n.id,
        'review',
        'missing-spec',
        'Confirm the exact model, maximum draw, power mode and data rate of ' + (n.label || n.sku) + '.',
      );
    }
    if (hw?.feed && n.feed && hw.feed !== n.feed && !(tier(n.feed) > tier(hw.feed) && tier(hw.feed) > 0))
      issue(n.id, 'error', 'feed', 'Full operation requires ' + hw.feed + ' on ' + hw.sku + '.');
    const feed =
      hw?.feed && tier(hw.feed) > 0 && n.feed && tier(n.feed) > tier(hw.feed) ? n.feed : (hw?.feed ?? n.feed ?? 'none');
    if (n.watts != null && n.watts < (hw?.watts ?? 0))
      issue(n.id, 'review', 'draw', 'Using the higher manufacturer maximum of ' + hw!.watts + ' W.');
    const draw =
      hw?.feed === 'AC' || hw?.feed === 'none'
        ? 0
        : hw?.watts == null && n.watts == null
          ? null
          : Math.max(n.watts ?? 0, hw?.watts ?? 0);
    if (source?.kind === 'adapter' && n.feed && n.feed !== 'AC')
      issue(n.id, 'error', 'adapter-feed', 'Select AC for an external AC adapter.');
    if (source?.kind === 'adapter' && hw?.budgets?.AC == null)
      issue(n.id, 'error', 'adapter', 'The selected adapter cannot power this model.');
    if (source && hw?.feed && tier(hw.feed) === 0)
      issue(n.id, 'error', 'supply', 'This model does not use an external PoE supply.');
    if (hw?.kind === 'gateway' && (n.parent || n.uplink != null))
      issue(n.id, 'error', 'gateway', 'Gateways are network roots. Their WAN ports are excluded from LAN capacity.');
    if (!hw?.ports && n.uplink != null)
      issue(n.id, 'error', 'uplink', 'A client device does not have a switch uplink.');
    if (!n.parent && n.port != null) issue(n.id, 'error', 'port', 'Select a parent before assigning a parent port.');
    nodes.set(n.id, {
      n,
      hw,
      source,
      feed,
      children: [],
      draw,
      total: 0,
      occupied: new Set(),
      traffic: 0,
      inbound: 0,
      required: 0,
    });
  }

  for (const [sku, units] of supplies) {
    const count = usedSupplies.get(sku) ?? 0;
    if (count > units.length)
      issue(
        units[0].id,
        'error',
        'supply-count',
        'Provide one ' + sku + ' per feed. ' + count + ' specified and ' + units.length + ' available.',
      );
    for (const n of units.slice(count))
      issue(n.id, 'review', 'supply-unused', 'Assign the unused ' + sku + ' to its powered device.');
  }

  // Validate the forest before assigning any capacity. A node has exactly one upstream path.
  const roots: State[] = [];
  for (const s of nodes.values()) {
    const { n } = s;
    const parent = n.parent ? nodes.get(n.parent) : undefined;
    if (parent?.hw?.ports) parent.children.push(s);
    else {
      if (n.parent) issue(n.id, 'error', 'parent', 'The chosen parent is missing or has no LAN ports.');
      else if (!s.hw?.ports)
        issue(
          n.id,
          'review',
          'unassigned',
          'Assign ' +
            (n.label || n.sku) +
            ' to a switch' +
            (tier(s.feed) ? ' with ' + s.feed + ' (' + s.draw + ' W)' : '') +
            '.',
        );
      roots.push(s);
    }
  }
  if (roots.filter((s) => s.hw?.ports).length > 1)
    issue(
      roots.find((s) => s.hw?.ports)!.n.id,
      'review',
      'disconnected',
      'Confirm separate networks or connect the switches to a shared upstream device.',
    );
  const order = [...roots];
  for (const s of order) order.push(...s.children);
  if (order.length !== nodes.size) {
    const seen = new Set(order);
    for (const s of nodes.values())
      if (!seen.has(s)) issue(s.n.id, 'error', 'loop', 'Break the loop and use one upstream link per switch.');
    return { ...result, status: 'fail' };
  }

  // Only links along a flow's actual path carry its traffic. Track opposite directions
  // independently for full-duplex links. A local recorder keeps traffic off the WAN.
  const path = (s: State) => {
    const chain: State[] = [];
    for (let p: State | undefined = s; p; p = p.n.parent ? nodes.get(p.n.parent) : undefined) {
      chain.push(p);
      if (!nodes.get(p.n.parent ?? '')?.hw?.ports) break;
    }
    return chain;
  };
  for (const s of order) {
    const { n } = s;
    if (!n.destination && !n.trafficMbps && !n.requiredMbps) continue;
    const out = path(s);
    const target = n.destination ? nodes.get(n.destination) : undefined;
    const back = target ? path(target) : [];
    if (n.destination && (!target || out.at(-1) !== back.at(-1) || target === s)) {
      issue(n.id, 'error', 'destination', 'Choose a different, reachable destination on this network.');
    } else {
      while (out.length && out.at(-1) === back.at(-1)) {
        out.pop();
        back.pop();
      }
    }
    for (const link of out) {
      link.traffic += n.trafficMbps ?? 0;
      link.required = Math.max(link.required, n.requiredMbps ?? 0);
    }
    for (const link of back) {
      link.inbound += n.trafficMbps ?? 0;
      link.required = Math.max(link.required, n.requiredMbps ?? 0);
    }
  }

  // Bottom-up pass: a remote's own demand and all loads powered through it appear
  // once on the parent. Reserve is never compounded through child switches.
  const cost = (s: State) => (s.source || (s.feed === 'AC' && !remote(s)) ? 0 : s.draw);
  for (const s of [...order].reverse()) {
    const ports = s.hw?.ports;
    if (!ports) continue;
    const { n } = s;
    const input = ports.find((p) => p.input);
    const pinned = new Set(s.children.map((c) => c.n.port));
    if (s.hw?.kind === 'switch' || input) {
      const copperPorts = ports.filter(copper);
      // Preserve the higher-power banks for powered clients. Spend a faster
      // port on the uplink only where the projected demand warrants it.
      const demand = Math.max(s.traffic, s.inbound, s.required);
      const upstreamScore = (p: Port) => {
        const ceiling = p.rates.find((r) => r <= Math.min(n.cableMbps ?? Infinity, n.speed ?? Infinity)) ?? 0;
        return (!ceiling ? 1e8 : 0) + (ceiling < demand ? 1e6 - ceiling : 0) + tier(p.poe) * 100 - p.number;
      };
      const candidate = copperPorts
        .filter((p) => !pinned.has(p.number))
        .sort((a, b) => upstreamScore(a) - upstreamScore(b))[0];
      s.upstream =
        n.uplink != null ? ports.find((p) => p.number === n.uplink) : (input ?? candidate ?? copperPorts.at(-1));
      if (!s.upstream || (input && s.upstream !== input))
        issue(
          n.id,
          'error',
          'uplink',
          input ? 'The input on this switch is port ' + input.number + '.' : 'Choose a valid uplink.',
        );
      if (s.upstream) s.occupied.add(s.upstream.number);
    }
    // Manual assignments are always retained. Restrictive endpoints get first
    // choice of the remaining banks. Never consume a fiber slot implicitly.
    const options = (c: State) =>
      ports.filter(
        (p) =>
          !p.input && !s.occupied.has(p.number) && (c.upstream?.media === 'fiber' ? p.media === 'fiber' : copper(p)),
      );
    const choices = new Map(
      s.children.map((c) => [
        c,
        options(c).filter(
          (p) =>
            !pinned.has(p.number) && supports(c, p, 1) && rate(c, p) >= Math.max(c.required, c.traffic, c.inbound, 1),
        ).length,
      ]),
    );
    const children = [...s.children].sort(
      (a, b) =>
        Number(b.n.port != null) - Number(a.n.port != null) ||
        choices.get(a)! - choices.get(b)! ||
        Math.max(b.required, b.traffic, b.inbound) - Math.max(a.required, a.traffic, a.inbound) ||
        tier(b.feed) - tier(a.feed) ||
        (b.hw?.speed ?? 0) - (a.hw?.speed ?? 0),
    );
    const problems: (() => void)[] = [];
    let knownDraw = 0;
    for (const c of children) {
      const desired = c.n.port;
      const available = options(c);
      const p = desired != null ? ports.find((p) => p.number === desired) : selectPort(c, available, allowance);
      const suggestion = () => {
        const alt = selectPort(c, options(c), allowance);
        return alt && supports(c, alt, 1) && rate(c, alt) >= Math.max(c.required, c.traffic, c.inbound, 1)
          ? ' Try free port ' + alt.number + '.'
          : ' Check a compatible injector, supply or switch.';
      };
      if (!p || p.input || s.occupied.has(p.number)) {
        problems.push(() =>
          issue(
            c.n.id,
            'error',
            'port',
            (!p
              ? 'No available matching port'
              : p.input
                ? 'Port ' + p.number + ' is input only'
                : 'Port ' + p.number + ' is occupied') +
              ' on ' +
              (n.label || n.sku) +
              '.' +
              suggestion(),
          ),
        );
      } else {
        c.assignment = p;
        c.draw = alarmDraw(c, c.source?.feed ?? p.poe);
        s.occupied.add(p.number);
        if (!supports(c, p, 1))
          problems.push(() =>
            issue(
              c.n.id,
              'error',
              'port-power',
              'Port ' +
                p.number +
                ' on ' +
                (n.label || n.sku) +
                ' offers ' +
                p.poe +
                ' (' +
                p.watts +
                ' W). ' +
                (c.n.label || c.n.sku) +
                ' needs ' +
                (remote(c)
                  ? 'a feed supporting ' + (c.total ?? 'unknown') + ' W downstream'
                  : c.feed + ' at ' + (c.draw ?? 'unknown') + ' W') +
                '.' +
                suggestion(),
            ),
          );
      }
      const watts = cost(c);
      if (watts != null) knownDraw = round(knownDraw + watts);
      s.total = s.total == null || watts == null ? null : knownDraw;
    }
    // Suggestions are based on the final map and never point at ports
    // consumed later by another endpoint or a manual assignment.
    for (const explain of problems) explain();
    s.knownDraw = knownDraw;
    if (input && !s.hw?.includesOutputs) s.draw = s.total == null ? null : round((s.draw ?? 0) + s.total);
  }

  const links = new Map<State, Link>();
  for (const s of order) {
    const { n, hw, assignment: p, upstream } = s;
    const label = n.label || n.sku;
    const supply = s.source?.feed ?? p?.poe ?? 'none';
    const feed = preferredFeed(s, supply);
    if (remote(s)) {
      if (!p && !s.source)
        issue(n.id, 'review', 'unassigned', 'Identify the upstream PoE port or external supply for ' + label + '.');
      if (feed === 'AC' && s.source?.kind !== 'adapter')
        issue(n.id, 'error', 'adapter', 'Specify the AC adapter and confirm local power.');
      if (hw?.budgets?.[feed] == null || (tier(feed) > tier(supply) && !!(p || s.source)))
        issue(n.id, 'error', 'feed', label + ' cannot use ' + feed + ' from this source.');
    }
    if (hw?.ports) {
      const budget = hw.budgets?.[feed] ?? 0;
      if (hw.sku === 'UP-AlarmHub-Kit')
        issue(
          n.id,
          'review',
          'alarm-auxiliary',
          'Check alarm sensor and relay loads together with the PoE outlet against the shared ' +
            budget +
            ' W output limit on ' +
            feed +
            '.',
        );
      const capacity = hw.ports.filter(copper).length;
      const used = hw.ports.filter(
        (a) => copper(a) && s.occupied.has(a.number) && !(a.media === 'combo' && p?.media === 'fiber'),
      ).length;
      const limit = maxConnections(capacity);
      const reserved = Math.ceil((s.knownDraw ?? 0) * allowance * 100 - 1e-6) / 100;
      if (used > limit)
        issue(
          n.id,
          n.existing ? 'review' : 'error',
          'expansion',
          label +
            ' uses ' +
            used +
            ' copper connections. ProTech allows ' +
            limit +
            ' on a new ' +
            capacity +
            '-port switch.',
        );
      if (s.total == null)
        issue(n.id, 'review', 'unknown-load', 'Resolve unknown downstream power before approving ' + label + '.');
      if ((s.knownDraw ?? 0) > budget)
        issue(
          n.id,
          'error',
          'budget',
          label + ' needs at least ' + s.knownDraw + ' W. ' + feed + ' provides ' + budget + ' W downstream.',
        );
      else if (reserved > budget)
        issue(
          n.id,
          'review',
          'reserve',
          label + ' fits electrically. The planning allowance needs ' + reserved + ' W of ' + budget + ' W.',
        );
      const classWatts = round(
        s.children.reduce((w, c) => {
          if (c.source || !c.assignment) return w;
          const mode = preferredFeed(c, c.assignment.poe);
          return w + Math.min(c.assignment.watts, reservation[mode] ?? 0);
        }, 0),
      );
      if (classWatts > budget && s.total != null && reserved <= budget)
        issue(
          n.id,
          'info',
          'class-reservation',
          label +
            ' meets rated load, but full class reservations could use ' +
            classWatts +
            ' W of ' +
            budget +
            ' W. Verify the switch allocation mode.',
        );
      result.switches.push({ id: n.id, used, capacity, limit, watts: s.total, budget, reserved });
    }
    if (!p && s.source?.kind === 'injector' && s.draw != null && (s.source.watts ?? 0) < s.draw)
      issue(n.id, 'error', 'supply', 'The selected injector cannot supply ' + s.draw + ' W.');
    if (!p && !upstream) continue;
    const speed = rate(s, p);
    const trafficMbps = round(Math.max(s.traffic, s.inbound));
    if (!speed) issue(n.id, 'error', 'media', 'Check connector types and shared link speeds.');
    else if (speed < s.required || speed < trafficMbps)
      issue(
        n.id,
        'error',
        'speed',
        label +
          ' link is limited to ' +
          speed +
          ' Mbps. The path needs ' +
          Math.max(s.required, trafficMbps) +
          ' Mbps.',
      );
    if ((upstream?.media === 'fiber' || p?.media === 'fiber') && !n.cableMbps)
      issue(n.id, 'review', 'optics', 'Verify both optics and the fiber path and set the confirmed link limit.');
    if (p?.media === 'fiber' && (s.source?.kind === 'injector' || tier(feed)))
      issue(n.id, 'error', 'fiber-power', 'Fiber does not carry PoE. Confirm a separate power supply.');
    const link = {
      id: n.id,
      parent: n.parent ?? '',
      port: p?.number ?? 0,
      uplink: upstream?.number,
      speed,
      trafficMbps,
      watts: s.source?.kind === 'injector' ? s.draw : cost(s),
      feed,
    };
    links.set(s, link);
    result.links.push(link);
  }
  for (const s of order) {
    if (!s.hw?.speed || !links.has(s)) continue;
    const route = path(s);
    if (s.n.destination && nodes.has(s.n.destination)) {
      const back = path(nodes.get(s.n.destination)!);
      while (route.length && route.at(-1) === back.at(-1)) {
        route.pop();
        back.pop();
      }
      route.push(...back);
    }
    let ceiling = Math.min(s.hw.speed, s.n.speed ?? Infinity);
    let bottleneck: State | undefined;
    for (const hop of route) {
      const link = links.get(hop);
      if (link && link.speed < ceiling) {
        bottleneck = hop;
        ceiling = link.speed;
      }
    }
    if (bottleneck && ceiling)
      issue(
        s.n.id,
        'info',
        'ceiling',
        'Path limited to ' + ceiling + ' Mbps at ' + (bottleneck.n.label || bottleneck.n.sku) + '.',
      );
  }
  result.status = issues.some((i) => i.level === 'error')
    ? 'fail'
    : issues.some((i) => i.level === 'review')
      ? 'review'
      : 'pass';
  return result;
}

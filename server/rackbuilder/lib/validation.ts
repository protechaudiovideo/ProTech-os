export type Equipment = {
  id: string; ru: number | null; width: "full" | "half" | null; depthIn: number | null;
  weightLb: number | null; watts: number | null; btuOverride: number | null;
  poeDrawW: number | null; poeBudgetW: number | null; networkPorts: number | null;
  powerCapacityW: number | null; outletCount: number | null; category: string;
  model: string;
};
export type Placement = {
  id: string; deviceId: string; uBottom: number; side?: "left" | "right";
  powerSourceId?: string; outlet?: number; networkSourceId?: string; networkPort?: number;
};
export type ValidationInput = {
  heightU: number; depthIn: number; powerCapacityW?: number | null;
  heavyThresholdLb?: number; placements: Placement[];
};
export type Finding = { severity: "error" | "warning"; code: string; message: string; placementIds: string[] };

export function validateRack(input: ValidationInput, catalog: Map<string, Equipment>) {
  const findings: Finding[] = [];
  const add = (severity: Finding["severity"], code: string, message: string, ids: string[]) =>
    findings.push({ severity, code, message, placementIds: ids });
  const totals = { knownWatts: 0, knownBtu: 0, knownWeightLb: 0, unknownWatts: 0, unknownWeight: 0 };
  const invalidRack = !Number.isSafeInteger(input.heightU) || input.heightU < 1 ||
    !Number.isFinite(input.depthIn) || input.depthIn <= 0 ||
    (input.powerCapacityW != null && (!Number.isFinite(input.powerCapacityW) || input.powerCapacityW < 0)) ||
    (input.heavyThresholdLb !== undefined && (!Number.isFinite(input.heavyThresholdLb) || input.heavyThresholdLb < 0)) ||
    !Array.isArray(input.placements);
  if (invalidRack) {
    add("error", "invalid_rack", "Rack height must be a positive integer; depth must be positive and other numeric limits finite and nonnegative", []);
    return { valid: false, findings, totals };
  }
  const placed = input.placements.map((p) => ({ p, d: catalog.get(p.deviceId) }));
  const ids = new Set<string>();
  for (const { p, d } of placed) {
    if (ids.has(p.id)) add("error", "duplicate_placement_id", "Placement ids must be unique", [p.id]);
    ids.add(p.id);
    if (!d) {
      totals.unknownWatts++;
      totals.unknownWeight++;
      add("error", "unknown_device", "Device not found in active library; its power, heat, weight, and geometry are unknown", [p.id]);
    }
    if (!Number.isSafeInteger(p.uBottom) || p.uBottom < 1 ||
      (p.outlet !== undefined && (!Number.isSafeInteger(p.outlet) || p.outlet < 1)) ||
      (p.networkPort !== undefined && (!Number.isSafeInteger(p.networkPort) || p.networkPort < 1))) {
      add("error", "invalid_coordinate", "U position, outlet, and port numbers must be positive integers", [p.id]);
      continue;
    }
    if (!d) continue;
    if (d.ru === null || !Number.isFinite(d.ru) || d.ru <= 0 || d.width === null) add("error", "unknown_size", "Device needs a positive RU and known rack width for placement", [p.id]);
    if (p.uBottom < 1 || (d.ru !== null && p.uBottom + d.ru - 1 > input.heightU))
      add("error", "bounds", "Device exceeds rack height", [p.id]);
    if (d.width === "half" && !p.side) add("error", "side_required", "Half-width device requires left or right side", [p.id]);
    if (d.width === "full" && p.side) add("error", "invalid_side", "Full-width device cannot specify a side", [p.id]);
    if (d.depthIn !== null && d.depthIn > input.depthIn) add("error", "depth", "Device exceeds rack depth", [p.id]);
    if (d.watts === null) totals.unknownWatts++;
    else totals.knownWatts += d.watts;
    if (d.btuOverride !== null) totals.knownBtu += d.btuOverride;
    else if (d.watts !== null) totals.knownBtu += d.watts * 3.412141633;
    if (d.weightLb === null) totals.unknownWeight++;
    else {
      totals.knownWeightLb += d.weightLb;
      if (d.weightLb >= (input.heavyThresholdLb ?? 40) && p.uBottom > input.heightU / 2)
        add("warning", "heavy_high", "Heavy device is in upper half of rack; review stability", [p.id]);
    }
  }
  const unknownPower = placed.filter(({ p, d }) => d?.watts === null && Number.isSafeInteger(p.uBottom) && p.uBottom >= 1);
  if (unknownPower.length)
    add("warning", "power_incomplete", "Known power and BTU totals exclude devices with unknown watt draw", unknownPower.map(({ p }) => p.id));
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    const a = placed[i], b = placed[j];
    if (!a.d || !b.d || !Number.isSafeInteger(a.p.uBottom) || !Number.isSafeInteger(b.p.uBottom) ||
      a.d.ru === null || b.d.ru === null || a.d.ru <= 0 || b.d.ru <= 0) continue;
    if (a.p.uBottom < b.p.uBottom + b.d.ru && b.p.uBottom < a.p.uBottom + a.d.ru &&
      (a.d.width === "full" || b.d.width === "full" || !a.p.side || !b.p.side || a.p.side === b.p.side))
      add("error", "overlap", "Devices overlap in the same rack lane", [a.p.id, b.p.id]);
  }
  if (input.powerCapacityW != null && totals.knownWatts > input.powerCapacityW)
    add("error", "rack_power_capacity", "Known device draw exceeds stated rack power capacity", input.placements.map(p => p.id));
  const lookup = new Map(placed.map(({ p, d }) => [p.id, d] as const));
  const assignments = new Map<string, string>();
  const poeTotals = new Map<string, number>();
  const powerTotals = new Map<string, number>();
  for (const { p, d } of placed) {
    if (!Number.isSafeInteger(p.uBottom) || p.uBottom < 1 ||
      (p.outlet !== undefined && (!Number.isSafeInteger(p.outlet) || p.outlet < 1)) ||
      (p.networkPort !== undefined && (!Number.isSafeInteger(p.networkPort) || p.networkPort < 1))) continue;
    if (p.powerSourceId || p.outlet !== undefined) {
      const source = p.powerSourceId ? lookup.get(p.powerSourceId) : undefined;
      if (!source) add("error", "power_source", "Power source placement does not exist", [p.id]);
      else if (p.powerSourceId === p.id) add("error", "power_self_link", "A device cannot power itself", [p.id]);
      else if (source.outletCount === 0 || (source.category.toLowerCase() !== "power" &&
        !(source.outletCount !== null && source.outletCount > 0) &&
        !(source.powerCapacityW !== null && source.powerCapacityW > 0)))
        add("error", "power_source_capability", "Selected source has no known power-distribution capability", [p.id, p.powerSourceId!]);
      else {
        if (source.outletCount === null) add("warning", "outlet_count_unknown", "Power source outlet count is unknown; assignment cannot be checked against capacity", [p.id, p.powerSourceId!]);
        if (p.outlet !== undefined) {
          if (source.outletCount !== null && p.outlet > source.outletCount)
            add("error", "outlet_bounds", "Outlet number exceeds known outlet count", [p.id, p.powerSourceId!]);
          const key = `outlet:${p.powerSourceId}:${p.outlet}`;
          if (assignments.has(key)) add("warning", "duplicate_outlet", "Outlet assigned to multiple devices", [assignments.get(key)!, p.id]);
          else assignments.set(key, p.id);
        }
        if (d?.watts != null && p.powerSourceId) powerTotals.set(p.powerSourceId, (powerTotals.get(p.powerSourceId) ?? 0) + d.watts);
        else if (d?.watts === null) add("warning", "power_assignment_incomplete", "Assigned load has unknown watt draw; source capacity check is incomplete", [p.id, p.powerSourceId!]);
      }
    }
    if (p.networkSourceId || p.networkPort !== undefined) {
      const source = p.networkSourceId ? lookup.get(p.networkSourceId) : undefined;
      if (!source) add("error", "network_source", "Network source placement does not exist", [p.id]);
      else if (p.networkSourceId === p.id) add("error", "network_self_link", "A device cannot connect to itself", [p.id]);
      else if (source.networkPorts === 0 || (source.category.toLowerCase() !== "networking" &&
        !(source.networkPorts !== null && source.networkPorts > 0)))
        add("error", "network_source_capability", "Selected source has no known network-port capability", [p.id, p.networkSourceId!]);
      else {
        if (source.networkPorts === null) add("warning", "port_count_unknown", "Network source port count is unknown; assignment cannot be checked against capacity", [p.id, p.networkSourceId!]);
        if (p.networkPort !== undefined) {
          if (source.networkPorts !== null && p.networkPort > source.networkPorts)
            add("error", "port_bounds", "Port number exceeds known port count", [p.id, p.networkSourceId!]);
          const key = `port:${p.networkSourceId}:${p.networkPort}`;
          if (assignments.has(key)) add("warning", "duplicate_port", "Switch port assigned to multiple devices", [assignments.get(key)!, p.id]);
          else assignments.set(key, p.id);
        }
        if (d?.poeDrawW != null && p.networkSourceId) poeTotals.set(p.networkSourceId, (poeTotals.get(p.networkSourceId) ?? 0) + d.poeDrawW);
        else if (d?.poeDrawW === null) add("warning", "poe_assignment_incomplete", "Assigned device has unknown PoE draw; switch budget check is incomplete", [p.id, p.networkSourceId!]);
      }
    }
  }
  for (const [id, watts] of powerTotals) {
    const limit = lookup.get(id)?.powerCapacityW;
    if (limit != null && watts > limit) add("error", "power_capacity", "Known assigned draw exceeds power device capacity", [id]);
  }
  for (const [id, watts] of poeTotals) {
    const limit = lookup.get(id)?.poeBudgetW;
    if (limit != null && watts > limit) add("error", "poe_capacity", "Known assigned PoE draw exceeds switch budget", [id]);
  }
  for (const { p, d } of placed) {
    if (d?.category.toLowerCase() !== "amplification" || d.ru === null || !Number.isSafeInteger(p.uBottom) || p.uBottom < 1) continue;
    const amplifierTop = p.uBottom + d.ru;
    const above = placed.filter(x => x.d && Number.isSafeInteger(x.p.uBottom) && x.p.uBottom === amplifierTop);
    if (above.length && above.some(x => !/vent/i.test(`${x.d!.category} ${x.d!.model}`)))
      add("warning", "amplifier_no_vent_above", "Amplifier has an occupied U directly above without a vent device", [p.id, ...above.map(x => x.p.id)]);
    else if (!above.length && amplifierTop <= input.heightU)
      add("warning", "amplifier_no_vent_above", "No vent device is placed directly above amplifier; check ventilation needs", [p.id]);
  }
  return { valid: !findings.some(f => f.severity === "error"), findings, totals };
}
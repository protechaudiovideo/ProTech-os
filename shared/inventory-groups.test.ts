import { describe, expect, it } from 'vitest';
import { INVENTORY_GROUPS, inventoryArea, inventoryGroup } from './inventory-groups';

describe('Inventory browsing areas', () => {
  it('separates reserved records before considering their source or folder', () => {
    expect(inventoryArea({ isReserved: true, locationName: 'Warehouse', folderName: 'Selling' })).toBe('projects');
    expect(inventoryArea({ locationSlug: 'projects', folderName: 'Returns' })).toBe('projects');
    expect(inventoryArea({ locationName: ' Projects ', folderName: 'Incoming' })).toBe('projects');
    expect(inventoryArea({ locationName: 'Warehouse', folderName: 'Projects' })).toBe('projects');
  });

  it('routes only exact location or folder labels, preferring current names over stale slugs', () => {
    expect(inventoryArea({ folderSlug: 'incoming-from-locker' })).toBe('incoming');
    expect(inventoryArea({ folderName: ' Incoming   From Locker ' })).toBe('incoming');
    expect(inventoryArea({ folderName: 'Incoming' })).toBe('incoming');
    expect(inventoryArea({ folderName: 'Selling' })).toBe('selling');
    expect(inventoryArea({ locationName: 'Returns' })).toBe('returns');
    expect(inventoryArea({ folderName: 'Selling tools', folderSlug: 'selling' })).toBe('stock');
    expect(inventoryArea({ locationName: 'Van Stock', folderName: 'Van Shelves' })).toBe('stock');
    expect(inventoryArea({})).toBe('stock');
  });
});

describe('Inventory product groups', () => {
  const examples = [
    ['Audio', 'Sonos Amp', 'Speaker pair', 'Dante to analog adapter'],
    ['Video', '4K HDMI Matrix', 'Video projector'],
    ['Networking', '8-port PoE Switch', 'Patch Panel', 'Outdoor access point'],
    ['Lighting', 'LED strip tape', '3-way light switch', 'Smart dimmer'],
    ['Control', 'Touchscreen', 'IR repeater kit'],
    ['Security & access', 'Outdoor PoE camera', 'Door lock', 'Motion sensor'],
    ['Mounts & racks', 'TV wall mount', 'Sonos Amp Rack Mount', 'Ceiling speaker brackets'],
    ['Cables', 'Binary 1.5M HDMI', 'HDMI 7.5 m', '3ft RCA cable', 'RJ45 patch cord'],
    ['Bulk wire', '14/2 speaker wire', 'Direct burial Cat6 cable'],
    ['Connectors', 'HDMI keystone', 'Wire nuts', 'RJ45 couplers'],
    ['Plates & boxes', '2-port keystone wall plate', 'Duplex outlet plate', 'New work junction box'],
    ['Power', 'AA batteries', 'Wi-Fi surge protector', 'Extension cords'],
    ['Install supplies', 'Zip ties', 'Rack screws', 'Cable staples'],
    ['Needs review', 'UniFi', 'Binary', 'Unidentified cable'],
  ] as const;

  it('has stable, distinct jump targets', () => {
    expect(INVENTORY_GROUPS).toEqual(examples.map(([group]) => group));
    expect(new Set(INVENTORY_GROUPS).size).toBe(INVENTORY_GROUPS.length);
  });

  it.each(examples.map(([group, ...names]) => ({ group, names })))('recognizes $group by product type', ({ group, names }) => {
    for (const name of names) {
      expect(inventoryGroup({ name, groupName: 'Devices' }), name).toBe(group);
    }
  });

  it('keeps physical shelf names independent from the product group and leaves source data intact', () => {
    const cable = Object.freeze({ name: 'Binary HDMI cable', groupName: 'Bottom Shelves' });
    expect(inventoryGroup(cable)).toBe('Cables');
    expect(inventoryGroup({ ...cable, groupName: 'MIddle Shelves' })).toBe('Cables');
    expect(inventoryGroup({ name: '1 ft', groupName: 'Patch cables' })).toBe('Cables');
    expect(inventoryGroup({ name: 'Blue', category: 'wire', groupName: 'Devices' })).toBe('Bulk wire');
    expect(inventoryGroup({ name: 'Unidentified spool', category: 'wire' })).toBe('Needs review');
  });

  it('recognizes mixed contents, preserves custom groups and handles miscellaneous parts', () => {
    expect(inventoryGroup({ name: 'AAA Batteries', groupName: 'Networking' })).toBe('Power');
    expect(inventoryGroup({ name: 'Rack screws', groupName: 'Connectors' })).toBe('Install supplies');
    expect(inventoryGroup({ name: 'Spare', groupName: 'Mount supplies' })).toBe('Install supplies');
    expect(inventoryGroup({ name: 'Spare', category: 'consumable' })).toBe('Install supplies');
    expect(inventoryGroup({ name: 'Spare', groupName: 'audio' })).toBe('Audio');
    expect(inventoryGroup({ name: 'Adapter', groupName: 'Top shelves' })).toBe('Needs review');
    expect(inventoryGroup({ name: 'HDMI cable', groupName: '  Weekend repairs  ' })).toBe('Weekend repairs');
  });

  it('uses only confirmed catalog metadata and leaves custom organization in place', () => {
    const product = { name: 'New model', model: 'X-300', category: 'Amplifiers > Multi-channel' };
    const linked = { status: 'linked', product };
    expect(inventoryGroup({ name: 'X-300', catalog: linked })).toBe('Audio');
    expect(inventoryGroup({ name: 'X-300', catalog: linked, groupName: 'Loaners' })).toBe('Loaners');
    expect(inventoryGroup({ name: 'X-300', catalog: { status: 'suggested', product } })).toBe('Needs review');
    expect(inventoryGroup({ name: 'X-300', catalog: { status: 'standalone', product: null } })).toBe('Needs review');
  });
});

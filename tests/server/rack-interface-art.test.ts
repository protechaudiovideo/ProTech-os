import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { interfaceModels } from '@shared/rack-interface-models';
import { interfaceArt } from '../../client/src/pages/rackbuilder/InterfaceArt';

describe('rack and endpoint interfaces', () => {
  it.each([
    ['URC', 'MRX-5 Network System Controller', 'mrx-5', { ethernet: 1, dc: 1, 'ir-out': 4, rs232: 1, usb: 1 }],
    ['Sonifex', 'RB-UL4 Quad Stereo Unbalanced to Balanced Converter (1 RU)', 'rb-ul4', { rca: 8, 'xlr-out': 8, iec: 1, ethernet: 0 }],
    ['Just Add Power', '683615347489', 'mc-tx1', { ethernet: 1, dc: 1, 'hdmi-in': 1, 'hdmi-out': 0 }],
    ['Just Add Power', '683615347472', 'mc-rx1', { ethernet: 1, dc: 0, 'hdmi-in': 0, 'hdmi-out': 1 }],
  ] as const)('maps the catalog alias for %s %s to the correct panel and ports', (manufacturer, model, key, ports) => {
    const device = { manufacturer, model, ru: null };
    const front = renderToStaticMarkup(interfaceArt(device, 'front'));
    const rear = renderToStaticMarkup(interfaceArt(device, 'rear'));
    expect(front).toContain('data-front="' + key + '"');
    expect(rear).toContain('data-rear="' + key + '"');
    expect(front + rear).not.toMatch(/<img |gradient|<filter|shadow/i);
    for (const [port, n] of Object.entries(ports)) expect(rear.split('data-jack="' + port + '"').length - 1).toBe(n);
  });
  it('keeps the compact endpoints and rack chassis separate', () => {
    expect(interfaceModels.filter(d => d.ru).map(d => d.model)).toEqual(['RB-UL4']);
    expect(interfaceArt({ manufacturer: 'Just Add Power', model: 'MC-TX1-RACK', ru: 1 }, 'front')).toBeUndefined();
    expect(interfaceArt({ manufacturer: 'Sonifex', model: 'RB-LU4', ru: 1 }, 'rear')).toBeUndefined();
  });
});

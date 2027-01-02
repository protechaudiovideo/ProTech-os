import { describe, expect, it, vi } from 'vitest';
import { projectSpeakerWires } from '@shared/speaker-wire-evidence';
import { equipmentInRoom, type JobEquipment } from '../../server/rackbuilder/lib/job-link';

// Room splitting is pure. Do not open a database connection for this test.
vi.mock('../../server/rackbuilder/db', () => ({ db: {}, devices: {} }));
vi.mock('../../server/rackbuilder/lib/network-handoff', () => ({ attachNetwork: vi.fn() }));
vi.mock('../../server/rackbuilder/lib/products', () => ({ catalogProducts: vi.fn() }));

describe('speaker wire planning from project materials', () => {
  it('recognizes full stock codes and deduplicates quantities and jacket colors', () => {
    const models = [' nst-162-1000-blk ', 'NST-162-500-WH', 'NST-162-500-BLK', 'SP-144-500-WHT',
      'SP-142-500-WHT', 'SP-142-500-BLK', 'NST-164-500-BLK', 'NST-122-DB-500-WH', 'SP-124-DB-500-WH'];
    expect(projectSpeakerWires(models.map(model => ({ model, brand:'Wirepath', qty:2 }))))
      .toEqual(['16/2', '16/4', '14/2', '14/4', '12/2', '12/4']);
  });

  it('extracts explicit sizes from products and descriptions without exposing source text', () => {
    const rows = [
      { qty:1, name:'Wirepath 16-Gauge 2-Conductor Speaker Wire - 1000 ft. Nest in Box (Black)' },
      { qty:2, name:'Bulk cable', description:'14 AWG, 4 conductor speaker cable. Private notes' },
      { qty:1, name:'Speaker Wire', description:'18/2' },
      { qty:3, name:'Speaker Cable 16x4' },
    ];
    expect(projectSpeakerWires(rows)).toEqual(['16/2', '16/4', '14/4', '18/2']);
  });

  it('ignores unrelated devices, cable accessories, service, zero quantities, returns and similar SKUs', () => {
    const rows = [
      { qty:1, model:'NST-CAT6-1000-BLU', category:'Wire and Cable' },
      { qty:1, name:'Thermostat cable 18/2' },
      { qty:1, name:'Ceiling Speaker', description:'Accepts 14/4 speaker cable' },
      { qty:1, name:'16/2 speaker wire connectors' },
      { qty:1, name:'16/2 speaker wire', kind:'Labor' },
      { qty:1, name:'16/2 speaker wire', group:'RETURNS' },
      { qty:null, model:'SP-144-500-WHT' },
      { qty:0, model:'SP-144-500-WHT' },
      { qty:-1, model:'SP-144-500-WHT' },
      { qty:1, model:'SP-144-500-WHT-KIT' },
      { qty:1, model:'SP-144-500-WHT', brand:'Different Brand' },
    ];
    expect(projectSpeakerWires(rows)).toEqual([]);
    expect(projectSpeakerWires([...rows, { qty:1, model:'NST-164-500-BLK' }])).toEqual(['16/4']);
  });

  it('does not present a sole choice on conflicting, unresolved, or unsupported stock', () => {
    const spool = { qty:1, model:'NST-162-1000-BLK' };
    expect(projectSpeakerWires([{ ...spool, name:'14/4 Speaker Wire' }])).toEqual(['16/2','14/4']);
    expect(projectSpeakerWires([spool, { qty:1, name:'Speaker cable' }])).toEqual([]);
    expect(projectSpeakerWires([spool, { qty:1, name:'10/2 Speaker Wire' }])).toEqual([]);
  });

  it('keeps the project-wide plan on each rack after splitting rooms', () => {
    const rows = [{ qty:1, model:'NST-162-1000-BLK', location:'Storage' }];
    const job: JobEquipment = {
      lines:[], unmatched:0, review:[], endpoints:[], lineCount:1, speakerWires:projectSpeakerWires(rows),
      enclosures:[{ heightU:24, type:'floor', location:'Studio' }, { heightU:24, type:'floor', location:'Office' }],
    };
    for (const location of ['Studio', 'Office']) {
      const result = equipmentInRoom(job, { location });
      expect(result.enclosures).toHaveLength(1);
      expect(result.speakerWires).toEqual(['16/2']);
    }
  });
});

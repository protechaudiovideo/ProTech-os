import { describe, expect, it } from 'vitest';
import { laborMix } from '../../server/proposals/consultations/labor-mix';

const project = { title: 'Media', scope: 'Install speakers', summary: '', lines: [] };
describe('internal equipment and labor comparison', () => {
  it('uses the selling price of labor and equipment only', () => {
    expect(laborMix(5000000, 2500000, { ...project, scope: 'Whole-home AV project' }, 0)).toEqual({
      equipmentRatio: 0.5,
      laborShare: 1 / 3,
      reference: 'whole-home',
    });
  });
  it('keeps a dedicated theater descriptive without suggesting a target', () => {
    expect(laborMix(6000000, 600000, { ...project, scope: 'New construction home theater' }, 6)).toEqual({
      equipmentRatio: 0.1,
      laborShare: 1 / 11,
      reference: null,
    });
  });
  it('keeps new construction, substantial wiring and smaller work free of a whole-home target', () => {
    expect(laborMix(100, 10, { ...project, scope: 'New build wiring' }, 6)?.reference).toBeNull();
    expect(laborMix(100, 10, project, 4)?.reference).toBeNull();
    expect(laborMix(100, 10, project, 1)?.reference).toBeNull();
    expect(laborMix(100, 0, { ...project, scope: 'Equipment only for whole house' }, 6)).toEqual({
      equipmentRatio: 0,
      laborShare: 0,
      reference: null,
    });
    expect(laborMix(0, 4000, project, 5)).toBeUndefined();
    expect(laborMix(800000, 600000, { ...project, title: 'Network retrofit', scope: 'Four floors and cameras' }, 14))
      .toMatchObject({ reference: null, laborShare: 3/7 });
    expect(laborMix(600000, 210000, { ...project, title: 'Whole house audio, video and control' }, 3))
      .toMatchObject({ reference: 'whole-home', laborShare: 21/81 });
  });
});

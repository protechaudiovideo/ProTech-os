// The Proposals client form edits the address as street, city, state and ZIP (Ben, Dec 12) and stores one text.
import { describe, expect, it } from 'vitest';
import { joinAddress, splitAddress } from '@shared/proposals/address';

describe('proposal client address parts', () => {
  it('joins the parts as "Street\\nCity, ST ZIP", leaving empty parts out', () => {
    expect(joinAddress({ street: '12 Lake Rd', city: 'Doylestown', state: 'pa', zip: '18901' })).toBe('12 Lake Rd\nDoylestown, PA 18901');
    expect(joinAddress({ street: '12 Lake Rd', city: '', state: '', zip: '' })).toBe('12 Lake Rd');
    expect(joinAddress({ street: '', city: 'Doylestown', state: 'PA', zip: '' })).toBe('Doylestown, PA');
    expect(joinAddress({ street: ' ', city: '', state: '', zip: '' })).toBe('');
  });

  it('splits stored addresses back into the boxes', () => {
    expect(splitAddress('12 Lake Rd\nDoylestown, PA 18901')).toEqual({ street: '12 Lake Rd', city: 'Doylestown', state: 'PA', zip: '18901' });
    expect(splitAddress('12 Lake Rd, Apt 4, Doylestown, PA 18901-1234')).toEqual({ street: '12 Lake Rd, Apt 4', city: 'Doylestown', state: 'PA', zip: '18901-1234' });
    expect(splitAddress('12 Lake Rd, New Hope, pa')).toEqual({ street: '12 Lake Rd', city: 'New Hope', state: 'PA', zip: '' });
    expect(splitAddress('')).toEqual({ street: '', city: '', state: '', zip: '' });
  });

  it('keeps anything it cannot read whole in Street, so saving again loses nothing', () => {
    const odd = 'Lot 7 behind the barn\nask for Sam';
    expect(splitAddress(odd)).toEqual({ street: odd, city: '', state: '', zip: '' });
    expect(joinAddress(splitAddress(odd))).toBe(odd);
    for (const a of ['12 Lake Rd\nDoylestown, PA 18901', '5 Test Lane']) expect(joinAddress(splitAddress(a))).toBe(a);
  });
});

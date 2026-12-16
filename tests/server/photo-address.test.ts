import { describe, expect, it } from 'vitest';
import { photoAddress } from '../../server/photos/address';

describe('photo details street address', () => {
  const imported = { street_address_1: '5 Pine Road', street_address_2: 'Unit 4', city: 'Fairview', state: 'PA', postal_code: '12345' };

  it('uses the exact job site before the imported project', () => {
    expect(photoAddress({ address1: '  88 Oak Lane ', city: 'Hilltown' }, imported)).toBe('88 Oak Lane\nHilltown');
  });

  it('uses a saved CompanyCam street with locality and unit when the job has no street', () => {
    expect(photoAddress({ address1: ' ', city: 'Other city' }, imported)).toBe('5 Pine Road, Unit 4\nFairview, PA 12345');
    expect(photoAddress(null, { street_address_1: 'Broad Street' })).toBe('Broad Street');
  });

  it('never substitutes coordinates, placeholders or just a city for a street', () => {
    for (const address1 of ['40.123456, -75.54321', '40.22° N, 75.21° W', 'N/A', '', null]) {
      expect(photoAddress({ address1, city: 'Anywhere' }, { city: 'Here' })).toBeNull();
    }
    expect(photoAddress(null, null)).toBeNull();
  });
});

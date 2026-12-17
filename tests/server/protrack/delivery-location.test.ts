import { describe, expect, it } from 'vitest';
import { deliveryLocator, purchaseDeliveryLocation } from '../../../server/protrack/delivery-location';

const locate = deliveryLocator([
  { address: '12 West Elm Street', zip: '19103' },
  { address: '311 Ridge Avenue, Philadelphia, PA 19111' },
  { address: '1800 N American St' },
  { address: '12' },
], '55 Birch Court');

describe('delivery addresses in shipping mail', () => {
  it.each([
    'Shipping Address: 1800 North American Avenue',
    'Ship To: ProTech, 1800 N. AMERICAN ST., Philadelphia PA 19122',
    '<td>Deliver to</td><td>Ben<br>1800&nbsp;North American Street</td>',
    'Shipping to NextFab',
  ])('recognizes the receiving location in %s', body => {
    expect(locate(body)).toBe('NextFab');
  });

  it.each([
    'Shipped to: Customer\n12 W. Elm St. Philadelphia, PA 19103-1234',
    'Delivery address: <div>Customer</div><div>311 Ridge Ave.</div> Philadelphia PA 19111',
    'Billing address: 1800 N American St. Ship-to: Jane 12 West Elm Street',
    'Ship to: 12 West Elm Street. Billing address: 1800 N American St.',
    'Ship to: On-site',
    'Deliver to the job site',
  ])('recognizes a customer destination in %s', body => {
    expect(locate(body)).toBe('On site');
  });

  it.each([
    'Ship to: Ben’s house',
    'Deliver to Ben&#39;s Home',
    'Shipping address: 55 Birch Ct.',
  ])('recognizes an explicit home destination in %s', body => {
    expect(locate(body)).toBe("Ben's house");
  });

  it.each([
    'Ship to Ben, Philadelphia',
    'Ship to: 12 W Elm Road',
    'Ship to: 12 W Elm St. Springfield, CA 90210',
    'Ship to: 112 W Elm St',
    'Billing address: 12 W Elm Street',
    'Ship to: Ben. Bill to: 12 W Elm Street',
    'Shipped to: 55 Birch Court. Shipped to: 12 West Elm St',
    'No shipping address available. Return address: 12 W Elm Street',
  ])('leaves unverified addresses unset in %s', body => {
    expect(locate(body)).toBeUndefined();
  });
});

describe('purchasing delivery locations', () => {
  it('uses the destination category instead of a client name, even for a customer named Ben', () => {
    expect(purchaseDeliveryLocation({ shipToKind: 'site', shipToLabel: "Ben's House", shipToAddress: null })).toBe('On site');
    expect(purchaseDeliveryLocation({ shipToKind: 'primary', shipToLabel: "Ben's House", shipToAddress: null })).toBe("Ben's house");
    expect(purchaseDeliveryLocation({ shipToKind: 'primary', shipToLabel: 'Staples', shipToAddress: null })).toBe('NextFab');
  });

  it('recognizes the receiver address even when tagged as a site', () => {
    expect(purchaseDeliveryLocation({
      shipToKind: 'site', shipToLabel: 'Office',
      shipToAddress: { name: 'Receiver', line1: '1800 N. American Street', city: 'Philadelphia', state: 'PA', postalCode: '19122' },
    })).toBe('NextFab');
  });
});

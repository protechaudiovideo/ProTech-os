import { describe, expect, it } from 'vitest';
import { justCallHref } from '@/lib/justcall';

describe('staff calls open the JustCall dialer with one number', () => {
  it.each([
    ['(215) 555-0123', '+12155550123'], ['1-215-555-0123 ext 37', '+12155550123'],
    ['+44 20 7946 0123', '+442079460123'], ['+1 (215) 555-0123', '+12155550123'],
  ])('prefills %s', (raw, result) => expect(justCallHref(raw)).toBe('justcall://' + result));
  it.each([null, '123', '911', '2155550123;123', '2155550123?dial=1', '#1234', 'tel:2155550123', '+12155550123,+12155550125'])
    ('rejects %s', raw => expect(justCallHref(raw)).toBeUndefined());
});

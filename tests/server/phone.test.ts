// Phone numbers show and are typed as "(215) 555-0142" (Ben, Dec 12).
import { describe, expect, it } from 'vitest';
import { formatPhone, formatPhoneInput } from '@shared/phone';

describe('phone formatting', () => {
  it('shows 10-digit and +1 numbers as (215) 555-0142; leaves others alone', () => {
    for (const raw of ['2155550142', '215-555-0142', '215.555.0142', '+1 215 555 0142', '1-215-555-0142']) expect(formatPhone(raw)).toBe('(215) 555-0142');
    expect(formatPhone('+44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(formatPhone('555-0142')).toBe('555-0142');
    expect(formatPhone(null)).toBe('');
  });

  it('formats as it is typed, and backspacing works', () => {
    const typed = '2155550142'.split('').reduce<string[]>((acc, ch) => [...acc, formatPhoneInput((acc.at(-1) ?? '') + ch)], []);
    expect(typed).toEqual(['(2', '(21', '(215', '(215) 5', '(215) 55', '(215) 555', '(215) 555-0', '(215) 555-01', '(215) 555-014', '(215) 555-0142']);
    expect(formatPhoneInput('(215) 555-')).toBe('(215) 555'); // backspace over the 0
    expect(formatPhoneInput('(215) ')).toBe('(215');
    expect(formatPhoneInput('')).toBe('');
    expect(formatPhoneInput('12155550142')).toBe('(215) 555-0142'); // pasted with the leading 1
  });

  it('leaves international numbers and extensions as typed', () => {
    expect(formatPhoneInput('+44 20 7946')).toBe('+44 20 7946');
    expect(formatPhoneInput('(215) 555-0142 ext 12')).toBe('(215) 555-0142 ext 12');
  });
});

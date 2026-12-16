import { describe, expect, it } from 'vitest';
import { compareNames, letterOffsets, nameLetter } from '@shared/alphabet-index';

describe('directory index', () => {
  it('groups accents and case, sorts numbers naturally and leaves non-letters at the end', () => {
    const names = ['9 West', 'Émile', 'Oak 11', '  abel', 'eclair', 'Oak 2', 'Zoe', '#22'].sort(compareNames);
    expect(names.slice(0, 6)).toEqual(['  abel', 'eclair', 'Émile', 'Oak 2', 'Oak 11', 'Zoe']);
    expect(letterOffsets(names)).toEqual({ A: 0, E: 1, O: 3, Z: 5, '#': 6 });
    expect(nameLetter('   ')).toBe('#');
  });

  it('returns the first global offset across pages and recomputes it after filtering', () => {
    const names = [...Array(51).fill('Alpha'), 'Bronze', 'Bronze', 'Zulu'];
    expect(letterOffsets(names)).toEqual({ A: 0, B: 51, Z: 53 });
    expect(letterOffsets(names.slice(51))).toEqual({ B: 0, Z: 2 });
    expect(letterOffsets([])).toEqual({});
  });
});

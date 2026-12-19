import { describe, expect, it } from 'vitest';
import { toBase64url } from '../../src/protocol/bytes.ts';
import { bitsOf, countDifferences, dotsOf, rowsOf } from '../../src/protocol/dots.ts';

const seal = (change: (bytes: Uint8Array) => void = () => undefined): string => {
  const bytes = new Uint8Array(32);
  bytes[0] = 0b1010_0000;
  change(bytes);
  return toBase64url(bytes);
};

describe('seal as dots', () => {
  it('shows the bits in reading order and the same rows as hex', () => {
    expect(bitsOf(seal())).toHaveLength(256);
    expect(bitsOf(seal()).slice(0, 4)).toEqual([true, false, true, false]);
    expect(rowsOf(seal()).slice(0, 2)).toEqual(['a000', '0000']);
  });

  it('marks exactly the dots that do not fit the recorded seal', () => {
    const changed = seal((bytes) => {
      bytes[0] = 0b0110_0000;
    });
    expect(dotsOf(changed, seal()).slice(0, 4)).toEqual(['lost', 'extra', 'on', 'off']);
    expect(countDifferences(changed, seal())).toBe(2);
    expect(countDifferences(seal(), seal())).toBe(0);
  });
});

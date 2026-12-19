import { fromBase64url, toHex } from './bytes.ts';

/**
 * A seal has 256 bits. Programs compare it as text, people compare it as 16 by 16 dots: the
 * same files always give the same picture, and one changed byte gives a completely different one.
 */
export const DOTS_PER_ROW = 16;

/** The 256 bits of a seal, row by row. */
export function bitsOf(seal: string): boolean[] {
  return [...fromBase64url(seal)].flatMap((byte) =>
    Array.from({ length: 8 }, (_, position) => ((byte >> (7 - position)) & 1) === 1),
  );
}

/** The 16 rows of a seal as four hex digits each, so the dots can be checked by hand. */
export const rowsOf = (seal: string): string[] => toHex(fromBase64url(seal)).match(/.{4}/g)!;

export function countDifferences(a: string, b: string): number {
  const other = bitsOf(b);
  return bitsOf(a).filter((bit, index) => bit !== other[index]).length;
}

/** `extra` and `lost` are the dots that do not fit the recorded seal. */
export type Dot = 'on' | 'off' | 'extra' | 'lost';

export function dotsOf(seal: string, recorded?: string | null): Dot[] {
  const reference = recorded ? bitsOf(recorded) : null;
  return bitsOf(seal).map((bit, index) => {
    if (!reference || reference[index] === bit) return bit ? 'on' : 'off';
    return bit ? 'extra' : 'lost';
  });
}

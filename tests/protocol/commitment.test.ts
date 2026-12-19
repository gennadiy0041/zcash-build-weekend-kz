import { describe, expect, it } from 'vitest';
import { fromBase64url } from '../../src/protocol/bytes.ts';
import { commit, newSalt } from '../../src/protocol/commitment.ts';
import type { RoundManifest } from '../../src/protocol/manifest.ts';
import { makeRound, REQUIREMENTS_CHANGED, testSecret } from '../support/fixtures.ts';

const bitsThatDiffer = (a: string, b: string): number => {
  const other = fromBase64url(b);
  return fromBase64url(a).reduce((total, byte, index) => {
    let difference = byte ^ other[index]!;
    let count = 0;
    while (difference) {
      count += difference & 1;
      difference >>= 1;
    }
    return total + count;
  }, 0);
};

describe('commitment', () => {
  it('matches a fixed value, so old receipts stay verifiable', async () => {
    const { commitment } = await makeRound();
    expect(commitment).toMatchInlineSnapshot(`"2bhi-nSDVqdwwa07EMMEO2QCRbNXZ3rjuyrvXn2RH7M"`);
  });

  it('does not depend on the order of the fields', async () => {
    const { opening, commitment } = await makeRound();
    const reversed = Object.fromEntries(Object.entries(opening.manifest).reverse()) as RoundManifest;
    expect(commit({ manifest: reversed, salt: opening.salt })).toBe(commitment);
  });

  it('changes completely when one character of the requirements changes', async () => {
    const original = await makeRound();
    const changed = await makeRound({ requirements: REQUIREMENTS_CHANGED });
    const [before] = original.opening.manifest.documents;
    const [after] = changed.opening.manifest.documents;
    expect(after!.name).toBe(before!.name);
    expect(after!.size).toBe(before!.size);
    expect(changed.commitment).not.toBe(original.commitment);
    expect(bitsThatDiffer(original.commitment, changed.commitment)).toBeGreaterThan(90);
  });

  it('changes with the deadline, the address and the salt', async () => {
    const { opening, commitment } = await makeRound();
    const { manifest, salt } = opening;
    const variants = [
      commit({ manifest: { ...manifest, deadline: manifest.deadline + 1 }, salt }),
      commit({ manifest: { ...manifest, recordAddress: 'utest1other' }, salt }),
      commit({ manifest, salt: testSecret(3) }),
    ];
    expect(new Set([commitment, ...variants]).size).toBe(4);
  });

  it('refuses a short salt', async () => {
    const { opening } = await makeRound();
    expect(() => commit({ ...opening, salt: 'c2hvcnQ' })).toThrow('32 bytes');
  });

  it('makes a fresh salt every time', () => {
    expect(new Set(Array.from({ length: 50 }, newSalt)).size).toBe(50);
  });
});

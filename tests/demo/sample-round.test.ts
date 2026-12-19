import { describe, expect, it } from 'vitest';
import { readInbox, termsOf } from '../../src/protocol/records.ts';
import { verify } from '../../src/protocol/verify.ts';
import { sample } from '../support/sample-round.ts';

/**
 * The published sample round with its saved evidence. `npm run test:live` repeats the same with
 * records that are read from Zcash at that moment.
 */
const check = async (receipt: string, file: string) =>
  verify({ receipt: sample.receipt(receipt), files: [await sample.file(file)], evidence: sample.evidence });

const NINTH_MEADOW = 'others/ninth-meadow-cooperative';

describe('sample documents', () => {
  it.each(['proposal.pdf', 'requirements.pdf'])(
    '%s: the modified copy has the same size and one different byte',
    (name) => {
      const original = sample.bytes(`original/${name}`);
      const modified = sample.bytes(`modified/${name}`);
      expect(modified.length).toBe(original.length);
      expect(original.filter((byte, index) => byte !== modified[index])).toHaveLength(1);
    },
  );
});

describe('sample round', () => {
  it.each([
    ['the quote as it was sealed', 'quote', 'original/proposal.pdf', 'verified'],
    ['$19,000 instead of $15,000', 'quote', 'modified/proposal.pdf', 'changed'],
    ['the requirements as they were sealed', 'round', 'original/requirements.pdf', 'verified'],
    ['90 days of support instead of 30', 'round', 'modified/requirements.pdf', 'changed'],
    ['the version that a supplier replaced', 'ninth-meadow-first', `${NINTH_MEADOW}/first/proposal.pdf`, 'superseded'],
    ['the version that counts', 'ninth-meadow-final', `${NINTH_MEADOW}/final/proposal.pdf`, 'verified'],
    [
      'a bid that reached Zcash after the deadline',
      'brass-plummet',
      'others/brass-plummet-engineering/proposal.pdf',
      'late',
    ],
  ])('%s', async (_, receipt, file, verdict) => {
    expect((await check(receipt, file)).verdict.code).toBe(verdict);
  });

  it('compares both quotes with one and the same record', async () => {
    const original = await check('quote', 'original/proposal.pdf');
    const modified = await check('quote', 'modified/proposal.pdf');
    expect(modified.evidence.txid).toBe(original.evidence.txid);
    expect(modified.seals.recorded).toBe(original.seals.recorded);
    expect(modified.seals.recomputed).not.toBe(original.seals.recomputed);
  });

  it('has the records of four suppliers and nothing else', () => {
    const round = sample.receipt('round');
    if (round.kind !== 'round') throw new Error('Not a round');
    const inbox = readInbox(sample.evidence, termsOf(round.opening));
    expect([...inbox.bids.values()].map((bids) => bids.map((bid) => bid.standing)).sort()).toEqual([
      ['effective'],
      ['effective'],
      ['late'],
      ['superseded', 'effective'],
    ]);
    expect(inbox).toMatchObject({ ignored: 0, conflictingRounds: [] });
  });
});

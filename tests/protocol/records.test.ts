import { describe, expect, it } from 'vitest';
import { confirmations, readInbox, termsOf } from '../../src/protocol/records.ts';
import { DEADLINE, evidence, makeBid, makeRound, onChain, REQUIREMENTS_CHANGED } from '../support/fixtures.ts';

const round = await makeRound();
const reference = termsOf(round.opening);
const first = await makeBid(round, { salt: 20 });
const second = await makeBid(round, { salt: 21, version: 2 });
const key = first.signing.publicKey;
const standings = (memos: Parameters<typeof evidence>[0]) =>
  readInbox(evidence(memos), reference)
    .bids.get(key)
    ?.map((bid) => [bid.memo === first.memo ? 'first' : 'second', bid.standing]);

describe('round inbox', () => {
  it('counts the newest version before the deadline and marks the earlier one as superseded', () => {
    expect(
      standings([
        onChain(second.memo, { height: 20, blockTime: DEADLINE - 10 }),
        onChain(first.memo, { height: 10, blockTime: DEADLINE - 900 }),
      ]),
    ).toEqual([
      ['first', 'superseded'],
      ['second', 'effective'],
    ]);
  });

  it('lets the signed version decide, not the order in which the records arrive', () => {
    expect(
      standings([
        onChain(second.memo, { height: 10, transactionIndex: 3 }),
        onChain(first.memo, { height: 10, transactionIndex: 7 }),
      ]),
    ).toEqual([
      ['second', 'effective'],
      ['first', 'superseded'],
    ]);
  });

  it('keeps the first of two records with the same version', async () => {
    const again = await makeBid(round, { salt: 22 });
    const records = readInbox(
      evidence([onChain(first.memo, { height: 10 }), onChain(again.memo, { height: 20 })]),
      reference,
    ).bids.get(key)!;
    expect(records.map((bid) => [bid.memo === first.memo, bid.standing])).toEqual([
      [true, 'effective'],
      [false, 'superseded'],
    ]);
  });

  it('keeps the on-time bid when a newer one is late', () => {
    expect(
      standings([
        onChain(first.memo, { height: 10, blockTime: DEADLINE - 900 }),
        onChain(second.memo, { height: 20, blockTime: DEADLINE + 1 }),
      ]),
    ).toEqual([
      ['first', 'effective'],
      ['second', 'late'],
    ]);
  });

  it('accepts a block time equal to the deadline', () => {
    expect(standings([onChain(first.memo, { blockTime: DEADLINE })])).toEqual([['first', 'effective']]);
  });

  it('ignores a replay of an old record, so nobody can bring a replaced bid back', () => {
    expect(
      standings([
        onChain(first.memo, { height: 10 }),
        onChain(second.memo, { height: 20 }),
        onChain(first.memo, { height: 30 }),
      ]),
    ).toEqual([
      ['first', 'superseded'],
      ['second', 'effective'],
    ]);
  });

  it('shows an unmined bid as unconfirmed', () => {
    const pending = { height: null, blockTime: null, transactionIndex: null };
    expect(standings([onChain(first.memo, pending)])).toEqual([['first', 'unconfirmed']]);
  });

  it('keeps suppliers apart', async () => {
    const rival = await makeBid(round, { secret: 12 });
    const inbox = readInbox(evidence([onChain(first.memo), onChain(rival.memo)]), reference);
    expect(inbox.bids.size).toBe(2);
    expect([...inbox.bids.values()].flat().every((bid) => bid.standing === 'effective')).toBe(true);
  });

  it('does not count spam, forged records or bids for another round', async () => {
    const otherRound = await makeRound({ salt: 50 });
    const foreign = await makeBid(otherRound);
    const forged = first.memo.slice(0, -1) + (first.memo.endsWith('A') ? 'B' : 'A');
    const inbox = readInbox(evidence([onChain('hello'), onChain(forged), onChain(foreign.memo)]), reference);
    expect(inbox.bids.size).toBe(0);
    expect(inbox.ignored).toBe(3);
  });

  it('reveals a second version of the requirements', async () => {
    const changed = await makeRound({ requirements: REQUIREMENTS_CHANGED });
    const inbox = readInbox(evidence([onChain(round.memo), onChain(changed.memo, { height: 4_762_050 })]), reference);
    expect(inbox.roundRecord?.record.commitment).toBe(round.commitment);
    expect(inbox.conflictingRounds.map((other) => other.record.commitment)).toEqual([changed.commitment]);
  });

  it('counts the block itself as the first confirmation', () => {
    expect(confirmations(100, 100)).toBe(1);
    expect(confirmations(100, 109)).toBe(10);
    expect(confirmations(null, 109)).toBe(0);
    expect(confirmations(110, 109)).toBe(0);
  });
});

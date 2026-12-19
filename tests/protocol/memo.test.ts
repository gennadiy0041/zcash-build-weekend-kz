import { describe, expect, it } from 'vitest';
import { utf8 } from '../../src/protocol/bytes.ts';
import { supplierKeys } from '../../src/protocol/keys.ts';
import { MEMO_CAPACITY, parseMemo, signRecord } from '../../src/protocol/memo.ts';
import { makeBid, makeRound, testSecret } from '../support/fixtures.ts';

describe('record memo', () => {
  it('round trips both kinds of record', async () => {
    const round = await makeRound();
    const bid = await makeBid(round);
    expect(parseMemo(round.memo)).toEqual({
      ok: true,
      record: {
        kind: 'round',
        deadline: round.opening.manifest.deadline,
        commitment: round.commitment,
        key: round.keys.signing.publicKey,
      },
    });
    expect(parseMemo(bid.memo)).toEqual({
      ok: true,
      record: { kind: 'bid', round: round.commitment, commitment: bid.commitment, key: bid.signing.publicKey },
    });
  });

  it('fits into a Zcash memo', async () => {
    const round = await makeRound();
    const bid = await makeBid(round);
    expect(utf8(bid.memo).length).toBe(224);
    expect(utf8(round.memo).length).toBeLessThan(MEMO_CAPACITY);
  });

  it('is plain ASCII, so every wallet carries it unchanged', async () => {
    const { memo } = await makeBid(await makeRound());
    expect(memo).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  it('detects any edited field', async () => {
    const round = await makeRound();
    const { memo } = await makeBid(round);
    const parts = memo.split('.');
    for (const index of [2, 3, 4, 5]) {
      const edited = [...parts];
      edited[index] = (edited[index]!.startsWith('A') ? 'B' : 'A') + edited[index]!.slice(1);
      expect(parseMemo(edited.join('.'))).toEqual({ ok: false, reason: 'bad-signature' });
    }
    const otherDeadline = round.memo.replace(String(round.opening.manifest.deadline), '1797700001');
    expect(parseMemo(otherDeadline)).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it.each([
    ['empty', ''],
    ['unrelated text', 'Thanks for lunch'],
    ['another version', 'QP2.B.x'],
    ['a trailing space', null],
    ['a line break', null],
  ])('ignores %s', async (label, text) => {
    const { memo } = await makeBid(await makeRound());
    const value = text ?? (label.includes('space') ? `${memo} ` : `${memo}\n`);
    expect(parseMemo(value)).toEqual({ ok: false, reason: 'not-a-record' });
  });

  it('will not sign in the name of another key', async () => {
    const round = await makeRound();
    const stranger = supplierKeys(testSecret(99)).signing;
    expect(() =>
      signRecord(
        { kind: 'bid', round: round.commitment, commitment: round.commitment, key: round.keys.signing.publicKey },
        stranger.secretKey,
      ),
    ).toThrow('does not belong');
  });
});

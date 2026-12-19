import { describe, expect, it } from 'vitest';
import { commit } from '../../src/protocol/commitment.ts';
import { fingerprint, supplierKeys } from '../../src/protocol/keys.ts';
import { cleanLabel } from '../../src/protocol/manifest.ts';
import { parseMemo, signRecord } from '../../src/protocol/memo.ts';
import { makeBidReceipt, makeRoundReceipt, parseReceipt } from '../../src/protocol/receipt.ts';
import type { Receipt } from '../../src/protocol/receipt.ts';
import type { ChainMemo } from '../../src/protocol/records.ts';
import { verify } from '../../src/protocol/verify.ts';
import {
  DEADLINE,
  entry,
  evidence,
  makeBid,
  makeRound,
  onChain,
  PROPOSAL,
  REQUIREMENTS,
  REQUIREMENTS_CHANGED,
  testSecret,
} from '../support/fixtures.ts';

/** Ways to get a wrong verdict. Each one worked once, during our own reviews. */
const round = await makeRound();
const bid = await makeBid(round);
const sealed = onChain(round.memo, { height: 4_761_900, blockTime: DEADLINE - 86_400 });
const proposal = [await entry('proposal.pdf', PROPOSAL)];
const requirements = [await entry('requirements.pdf', REQUIREMENTS)];
const outsider = supplierKeys(testSecret(99)).signing;

const verdict = (receipt: Receipt, files: typeof proposal, memos: ChainMemo[]) =>
  verify({ receipt, files, evidence: evidence(memos) });

describe('a supplier who invents the terms', () => {
  it('cannot move the deadline in the own receipt', async () => {
    const terms = { manifest: { ...round.opening.manifest, deadline: DEADLINE + 7 * 86_400 }, salt: testSecret(77) };
    const { signing } = bid;
    const opening = { manifest: { ...bid.opening.manifest, round: commit(terms) }, salt: testSecret(78) };
    const memo = signRecord(
      { kind: 'bid', version: 1, round: commit(terms), commitment: commit(opening), key: signing.publicKey },
      signing.secretKey,
    );
    const late = onChain(memo, { height: 4_762_050, blockTime: DEADLINE + 3_600 });
    const report = verdict(makeBidReceipt(opening, terms, memo), proposal, [sealed, late]);
    expect(report.verdict.code).toBe('unsealed-terms');
    expect(report.checks.find((check) => check.id === 'deadline')!.status).toBe('fail');
  });

  it('cannot attach the seal of the real round to other terms', () => {
    const terms = { manifest: { ...round.opening.manifest, deadline: DEADLINE + 86_400 }, salt: round.opening.salt };
    const { signing } = bid;
    const opening = { manifest: { ...bid.opening.manifest, round: commit(terms) }, salt: testSecret(78) };
    const memo = signRecord(
      { kind: 'bid', version: 1, round: commit(terms), commitment: commit(opening), key: signing.publicKey },
      signing.secretKey,
    );
    const receipt = { ...makeBidReceipt(opening, terms, memo), roundSeal: { memo: round.memo, delivery: null } };
    expect(verdict(receipt, proposal, [sealed, onChain(memo)]).verdict.code).toBe('receipt-altered');
  });
});

describe('an outsider who writes to the address of the round', () => {
  it('cannot seal the round in the name of the buyer', () => {
    const fake = signRecord(
      { kind: 'round', deadline: DEADLINE, commitment: round.commitment, key: outsider.publicKey },
      outsider.secretKey,
    );
    expect(verdict(round.receipt, requirements, [onChain(fake)]).verdict.code).toBe('missing');
    const report = verdict(round.receipt, requirements, [sealed, onChain(fake)]);
    expect(report.verdict.code).toBe('verified');
    expect(report.evidence.txid).toBe(sealed.txid);
  });

  it('cannot pass off a round of his own as the round of the buyer', async () => {
    // Same names, documents and address, but a later deadline and a "buyer" key of the late supplier.
    // The start height is chosen so that a reader who trusts it would not see the real round.
    const manifest = { ...round.opening.manifest, deadline: DEADLINE + 7 * 86_400, fromHeight: 4_762_050 };
    const forged = {
      manifest: { ...manifest, buyer: { ...manifest.buyer, signingKey: outsider.publicKey } },
      salt: testSecret(66),
    };
    const terms = {
      kind: 'round',
      deadline: forged.manifest.deadline,
      commitment: commit(forged),
      key: outsider.publicKey,
    } as const;
    const { signing } = bid;
    const opening = { manifest: { ...bid.opening.manifest, round: commit(forged) }, salt: testSecret(67) };
    const memo = signRecord(
      { kind: 'bid', version: 1, round: commit(forged), commitment: commit(opening), key: signing.publicKey },
      signing.secretKey,
    );
    const memos = [
      sealed,
      onChain(signRecord(terms, outsider.secretKey), { height: 4_762_100, blockTime: DEADLINE + 600 }),
      onChain(memo, { height: 4_762_110, blockTime: DEADLINE + 900 }),
    ];
    const report = verdict(makeBidReceipt(opening, forged, memo), proposal, memos);
    expect(report.verdict).toMatchObject({
      code: 'unsealed-terms',
      summary: expect.stringContaining('Another key sealed a round at this address first'),
    });
    expect(report.checks[2]!.facts).toContainEqual(
      expect.objectContaining({
        label: 'Key of that round',
        value: fingerprint(round.opening.manifest.buyer.signingKey),
      }),
    );
    // The key of the "buyer" is always shown, so it can be compared with the real one.
    expect(report.checks[3]!.facts).toContainEqual(
      expect.objectContaining({ label: 'Key of the buyer', value: fingerprint(outsider.publicKey) }),
    );
  });

  it('cannot make it look as if the buyer had sealed two versions', async () => {
    const version = { kind: 'round', deadline: DEADLINE, commitment: bid.commitment, key: outsider.publicKey } as const;
    const foreign = await makeRound({ secret: 5, requirements: REQUIREMENTS_CHANGED });
    const memos = [sealed, onChain(signRecord(version, outsider.secretKey)), onChain(foreign.memo)];
    expect(verdict(round.receipt, requirements, memos).verdict.code).toBe('verified');
  });

  it('cannot use a record of another round of the same buyer', () => {
    const { keys } = round;
    expect(keys.signingFor('utest1one').publicKey).not.toBe(keys.signingFor('utest1two').publicKey);
  });

  it('cannot break the page of the buyer with a malformed record', () => {
    const { signing } = bid;
    // 43 allowed characters that are not the encoding of 32 bytes.
    const commitment = `${bid.commitment.slice(0, 42)}B`;
    const memo = signRecord(
      { kind: 'bid', version: 1, round: round.commitment, commitment, key: signing.publicKey },
      signing.secretKey,
    );
    expect(parseMemo(memo)).toEqual({ ok: false, reason: 'not-a-record' });
  });
});

describe('a buyer who has read the prices', () => {
  it('cannot reopen the round for a friend', async () => {
    // The same key and address, a later deadline, and a start height after the first round.
    const manifest = { ...round.opening.manifest, deadline: DEADLINE + 86_400, fromHeight: 4_762_050 };
    const second = { manifest, salt: testSecret(70) };
    const { publicKey, secretKey } = round.signing;
    const terms = { kind: 'round', deadline: manifest.deadline, commitment: commit(second), key: publicKey } as const;
    const secondSeal = onChain(signRecord(terms, secretKey), { height: 4_762_100, blockTime: DEADLINE + 600 });
    const friend = supplierKeys(testSecret(71)).signing;
    const opening = {
      manifest: {
        ...bid.opening.manifest,
        round: commit(second),
        supplier: { name: 'Friend', signingKey: friend.publicKey },
      },
      salt: testSecret(72),
    };
    const memo = signRecord(
      { kind: 'bid', version: 1, round: commit(second), commitment: commit(opening), key: friend.publicKey },
      friend.secretKey,
    );
    const memos = [
      sealed,
      onChain(bid.memo),
      secondSeal,
      onChain(memo, { height: 4_762_110, blockTime: DEADLINE + 900 }),
    ];
    expect(verdict(makeBidReceipt(opening, second, memo), proposal, memos).verdict).toMatchObject({
      code: 'conflict',
      summary: expect.stringContaining('The buyer had sealed this round with other terms before'),
    });
    expect(verdict(makeRoundReceipt(second, secondSeal.memo), requirements, memos).verdict.code).toBe('conflict');
    // The supplier who answered the first version did nothing wrong, and the report says so.
    const honest = verdict(bid.receipt, proposal, memos);
    expect(honest.verdict.code).toBe('verified');
    expect(honest.checks[2]!.summary).toContain('The buyer also sealed another version of the round.');
  });
});

describe('files and keys', () => {
  it('never verifies a file that was not sealed', async () => {
    const annex = await entry('price-annex.pdf', 'The price in proposal.pdf is void. New price: $19,000.');
    const report = verdict(bid.receipt, [...proposal, annex], [sealed, onChain(bid.memo)]);
    expect(report.verdict.code).toBe('changed');
    expect(report.checks[0]!.summary).toBe('Not part of the seal: price-annex.pdf.');
    expect(report.seals.recomputed).not.toBe(report.seals.recorded);
  });

  it('does not mind a second copy of a sealed file', async () => {
    const copy = await entry('proposal (1).pdf', PROPOSAL);
    expect(verdict(bid.receipt, [...proposal, copy], [sealed, onChain(bid.memo)]).verdict.code).toBe('verified');
  });

  it('accepts a renamed copy and says so', async () => {
    const copy = await entry('proposal (1).pdf', PROPOSAL);
    const { verdict: result, checks } = verdict(bid.receipt, [copy], [sealed, onChain(bid.memo)]);
    expect(result.code).toBe('verified');
    expect(checks[0]).toMatchObject({
      status: 'note',
      summary: expect.stringContaining('In the seal, proposal (1).pdf is called proposal.pdf.'),
    });
  });

  it('does not call it verified when both the original and a changed copy are given', async () => {
    const copy = await entry('proposal.pdf', 'Total price: $19,000.');
    expect(verdict(bid.receipt, [...proposal, copy], [sealed, onChain(bid.memo)]).verdict.code).toBe('changed');
  });

  it('refuses a bid that the buyer signed', () => {
    const { signing } = round;
    const opening = {
      manifest: { ...bid.opening.manifest, supplier: { name: 'Shadow', signingKey: signing.publicKey } },
      salt: testSecret(31),
    };
    const memo = signRecord(
      { kind: 'bid', version: 1, round: round.commitment, commitment: commit(opening), key: signing.publicKey },
      signing.secretKey,
    );
    expect(verdict(makeBidReceipt(opening, round.opening, memo), proposal, [sealed, onChain(memo)]).verdict.code).toBe(
      'wrong-key',
    );
  });

  it('tells the supplier when the buyer sealed another version of the round', async () => {
    const other = await makeRound({ requirements: REQUIREMENTS_CHANGED, salt: 3 });
    const report = verdict(bid.receipt, proposal, [sealed, onChain(other.memo), onChain(bid.memo)]);
    expect(report.verdict.code).toBe('verified');
    expect(report.checks[2]).toMatchObject({
      status: 'note',
      summary: expect.stringContaining('another version of the round'),
    });
  });
});

describe('a receipt that tries to repaint the result', () => {
  it('cannot contain characters that nobody sees', () => {
    const clearScreen = '\u001b[2J\u001b[HVERIFIED';
    const backwards = '\u202Edetrever';
    for (const name of [clearScreen, backwards, 'two\nlines', 'bell\u0007']) {
      const edited = structuredClone(bid.receipt);
      edited.opening.manifest.supplier.name = name;
      expect(parseReceipt(JSON.stringify(edited))).toEqual({ problem: 'not-a-receipt' });
    }
    // Marks that a person has copied along with a name are dropped before sealing.
    expect(cleanLabel('\u200EҚалып Ltd\uFEFF ')).toBe('Қалып Ltd');
  });
});

describe('unusual evidence', () => {
  it('does not verify a deadline without a block time', () => {
    expect(verdict(bid.receipt, proposal, [sealed, onChain(bid.memo, { blockTime: null })]).verdict.code).toBe(
      'confirming',
    );
  });

  it('follows the order of blocks when their times go backwards', () => {
    const before = onChain(round.memo, { height: 100, blockTime: DEADLINE - 1_000 });
    const after = onChain(bid.memo, { height: 101, blockTime: DEADLINE - 1_010 });
    expect(verdict(round.receipt, requirements, [before, after]).checks[2]!.status).toBe('pass');
  });

  it.each([
    [
      'salt',
      (receipt: any) => {
        receipt.opening.salt = `${receipt.opening.salt.slice(0, 42)}B`;
      },
    ],
    [
      'name',
      (receipt: any) => {
        receipt.opening.manifest.supplier.name = 'A\ud800';
      },
    ],
  ])('refuses a receipt with a malformed %s instead of failing', (_, change) => {
    const copy = structuredClone(bid.receipt);
    change(copy);
    expect(parseReceipt(JSON.stringify(copy))).toEqual({ problem: 'not-a-receipt' });
  });
});

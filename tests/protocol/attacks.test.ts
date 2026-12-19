import { describe, expect, it } from 'vitest';
import { commit } from '../../src/protocol/commitment.ts';
import { supplierKeys } from '../../src/protocol/keys.ts';
import { parseMemo, signRecord } from '../../src/protocol/memo.ts';
import { makeBidReceipt, parseReceipt } from '../../src/protocol/receipt.ts';
import type { Receipt } from '../../src/protocol/receipt.ts';
import type { ChainMemo } from '../../src/protocol/records.ts';
import { verify } from '../../src/protocol/verify.ts';
import { DEADLINE, entry, evidence, makeBid, makeRound, onChain, PROPOSAL, REQUIREMENTS, REQUIREMENTS_CHANGED, testSecret } from '../support/fixtures.ts';

/** Ways to get a wrong verdict. Each one worked once, during our own review. */
const round = await makeRound();
const bid = await makeBid(round);
const sealed = onChain(round.memo, { height: 4_761_900, blockTime: DEADLINE - 86_400 });
const proposal = [await entry('proposal.pdf', PROPOSAL)];
const requirements = [await entry('requirements.pdf', REQUIREMENTS)];
const outsider = supplierKeys(testSecret(99)).signing;

const verdict = (receipt: Receipt, files: typeof proposal, memos: ChainMemo[]) => verify({ receipt, files, evidence: evidence(memos) });

describe('a supplier who invents the terms', () => {
  it('cannot move the deadline in the own receipt', async () => {
    const terms = { manifest: { ...round.opening.manifest, deadline: DEADLINE + 7 * 86_400 }, salt: testSecret(77) };
    const { signing } = bid;
    const opening = { manifest: { ...bid.opening.manifest, round: commit(terms) }, salt: testSecret(78) };
    const memo = signRecord({ kind: 'bid', round: commit(terms), commitment: commit(opening), key: signing.publicKey }, signing.secretKey);
    const late = onChain(memo, { height: 4_762_050, blockTime: DEADLINE + 3_600 });
    const report = verdict(makeBidReceipt(opening, terms, memo), proposal, [sealed, late]);
    expect(report.verdict.code).toBe('unsealed-terms');
    expect(report.checks.find((check) => check.id === 'deadline')!.status).toBe('fail');
  });

  it('cannot attach the seal of the real round to other terms', () => {
    const terms = { manifest: { ...round.opening.manifest, deadline: DEADLINE + 86_400 }, salt: round.opening.salt };
    const { signing } = bid;
    const opening = { manifest: { ...bid.opening.manifest, round: commit(terms) }, salt: testSecret(78) };
    const memo = signRecord({ kind: 'bid', round: commit(terms), commitment: commit(opening), key: signing.publicKey }, signing.secretKey);
    const receipt = { ...makeBidReceipt(opening, terms, memo), roundSeal: { memo: round.memo, delivery: null } };
    expect(verdict(receipt, proposal, [sealed, onChain(memo)]).verdict.code).toBe('receipt-altered');
  });
});

describe('an outsider who writes to the address of the round', () => {
  it('cannot seal the round in the name of the buyer', () => {
    const fake = signRecord({ kind: 'round', deadline: DEADLINE, commitment: round.commitment, key: outsider.publicKey }, outsider.secretKey);
    const first = onChain(fake, { height: 4_761_800 });
    expect(verdict(round.receipt, requirements, [first]).verdict.code).toBe('missing');
    const report = verdict(round.receipt, requirements, [first, sealed]);
    expect(report.verdict.code).toBe('verified');
    expect(report.evidence.txid).toBe(sealed.txid);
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
    const memo = signRecord({ kind: 'bid', round: round.commitment, commitment, key: signing.publicKey }, signing.secretKey);
    expect(parseMemo(memo)).toEqual({ ok: false, reason: 'not-a-record' });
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

  it('does not call it verified when both the original and a changed copy are given', async () => {
    const copy = await entry('proposal.pdf', 'Total price: $19,000.');
    expect(verdict(bid.receipt, [...proposal, copy], [sealed, onChain(bid.memo)]).verdict.code).toBe('changed');
  });

  it('refuses a bid that the buyer signed', () => {
    const { signing } = round;
    const opening = { manifest: { ...bid.opening.manifest, supplier: { name: 'Shadow', signingKey: signing.publicKey } }, salt: testSecret(31) };
    const memo = signRecord({ kind: 'bid', round: round.commitment, commitment: commit(opening), key: signing.publicKey }, signing.secretKey);
    expect(verdict(makeBidReceipt(opening, round.opening, memo), proposal, [sealed, onChain(memo)]).verdict.code).toBe('wrong-key');
  });

  it('tells the supplier when the buyer sealed another version of the round', async () => {
    const other = await makeRound({ requirements: REQUIREMENTS_CHANGED, salt: 3 });
    const report = verdict(bid.receipt, proposal, [sealed, onChain(other.memo), onChain(bid.memo)]);
    expect(report.verdict.code).toBe('verified');
    expect(report.checks[2]).toMatchObject({ status: 'note', summary: expect.stringContaining('another version of the round') });
  });
});

describe('unusual evidence', () => {
  it('does not verify a deadline without a block time', () => {
    expect(verdict(bid.receipt, proposal, [sealed, onChain(bid.memo, { blockTime: null })]).verdict.code).toBe('confirming');
  });

  it('follows the order of blocks when their times go backwards', () => {
    const before = onChain(round.memo, { height: 100, blockTime: DEADLINE - 1_000 });
    const after = onChain(bid.memo, { height: 101, blockTime: DEADLINE - 1_010 });
    expect(verdict(round.receipt, requirements, [before, after]).checks[2]!.status).toBe('pass');
  });

  it.each([
    ['salt', (receipt: any) => { receipt.opening.salt = `${receipt.opening.salt.slice(0, 42)}B`; }],
    ['name', (receipt: any) => { receipt.opening.manifest.supplier.name = 'A\ud800'; }],
  ])('refuses a receipt with a malformed %s instead of failing', (_, change) => {
    const copy = structuredClone(bid.receipt);
    change(copy);
    expect(parseReceipt(JSON.stringify(copy))).toEqual({ problem: 'not-a-receipt' });
  });
});

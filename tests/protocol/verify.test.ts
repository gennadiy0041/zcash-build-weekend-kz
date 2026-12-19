import { describe, expect, it } from 'vitest';
import { fingerprint, parseFingerprint } from '../../src/protocol/keys.ts';
import type { Receipt } from '../../src/protocol/receipt.ts';
import { parseReceipt } from '../../src/protocol/receipt.ts';
import { duration, utcTime, verify } from '../../src/protocol/verify.ts';
import type { CheckId, Report, VerifyInput } from '../../src/protocol/verify.ts';
import {
  DEADLINE,
  entry,
  evidence,
  makeBid,
  makeRound,
  onChain,
  PROPOSAL,
  PROPOSAL_CHANGED,
  REQUIREMENTS,
  REQUIREMENTS_CHANGED,
  testSecret,
} from '../support/fixtures.ts';

const round = await makeRound();
const bid = await makeBid(round);
const sealed = onChain(round.memo, { height: 4_761_900, blockTime: DEADLINE - 86_400 });
const chain = evidence([sealed, onChain(bid.memo, { height: 4_762_000, blockTime: DEADLINE - 3_600 })]);

const check = (report: Report, id: CheckId) => report.checks.find((candidate) => candidate.id === id)!;
const statuses = (report: Report) => Object.fromEntries(report.checks.map(({ id, status }) => [id, status]));
const run = (input: Partial<VerifyInput> & Pick<VerifyInput, 'receipt'>) =>
  verify({ files: [], evidence: chain, ...input });

describe('two attempts to change a deal', () => {
  it('verifies the original $15,000 proposal', async () => {
    const report = run({ receipt: bid.receipt, files: [await entry('proposal.pdf', PROPOSAL)] });
    expect(report.verdict.code).toBe('verified');
    expect(statuses(report)).toEqual({ integrity: 'pass', inclusion: 'pass', deadline: 'pass', identity: 'note' });
    expect(report.seals).toEqual({ recorded: bid.commitment, recomputed: bid.commitment });
  });

  it('catches the $19,000 version, which has the same name and size', async () => {
    const modified = await entry('proposal.pdf', PROPOSAL_CHANGED);
    const report = run({ receipt: bid.receipt, files: [modified] });
    expect(modified.size).toBe(bid.opening.manifest.documents[0]!.size);
    expect(report.verdict.code).toBe('changed');
    const states = check(report, 'integrity').facts.map((fact) => [fact.label, fact.state]);
    expect(states).toContainEqual(['File name', 'match']);
    expect(states).toContainEqual(['File size', 'match']);
    expect(states).toContainEqual(['Fingerprint of this file', 'differ']);
    // The same record on Zcash stays valid. Only the file is wrong.
    expect(check(report, 'inclusion').status).toBe('pass');
    expect(report.seals.recorded).toBe(bid.commitment);
    expect(report.seals.recomputed).not.toBe(bid.commitment);
  });

  it('verifies the original requirements with 30 days of support', async () => {
    const report = run({ receipt: round.receipt, files: [await entry('requirements.pdf', REQUIREMENTS)] });
    expect(report.verdict.code).toBe('verified');
  });

  it('catches the version with 90 days of support', async () => {
    const report = run({ receipt: round.receipt, files: [await entry('requirements.pdf', REQUIREMENTS_CHANGED)] });
    expect(report.verdict.code).toBe('changed');
  });
});

describe('records on the chain', () => {
  const files = () => entry('proposal.pdf', PROPOSAL).then((file) => [file]);

  it('reports a missing record', async () => {
    const report = run({ receipt: bid.receipt, files: await files(), evidence: evidence([onChain(round.memo)]) });
    expect(report.verdict.code).toBe('missing');
    expect(statuses(report)).toMatchObject({ integrity: 'pass', inclusion: 'fail', deadline: 'unknown' });
    // Nothing on the chain backs the receipt, so no sentence may say that anything was sealed.
    expect(check(report, 'integrity').summary).toBe('The file is byte for byte the one named in the receipt.');
    expect(check(report, 'deadline').summary).toContain('There is no record');
    expect(check(report, 'identity').facts[0]).toMatchObject({ label: 'Signing key', from: 'receipt' });
  });

  it('waits for confirmations', async () => {
    const recent = evidence([sealed, onChain(bid.memo, { height: 4_762_000 })], 4_762_003);
    const report = run({ receipt: bid.receipt, files: await files(), evidence: recent });
    expect(report.verdict.code).toBe('confirming');
    expect(check(report, 'inclusion').summary).toContain('4 of 10 confirmations');
  });

  it('waits for an unmined transaction', async () => {
    const unmined = evidence([sealed, onChain(bid.memo, { height: null, blockTime: null, transactionIndex: null })]);
    const report = run({ receipt: bid.receipt, files: await files(), evidence: unmined });
    expect(report.verdict.code).toBe('confirming');
    expect(check(report, 'deadline').status).toBe('pending');
  });

  it('rejects a bid that was mined after the deadline', async () => {
    const late = evidence([sealed, onChain(bid.memo, { blockTime: DEADLINE + 61 })]);
    const report = run({ receipt: bid.receipt, files: await files(), evidence: late });
    expect(report.verdict.code).toBe('late');
    expect(check(report, 'deadline').summary).toContain('1 min 1 s after the deadline');
    expect(check(report, 'deadline').summary).toContain('This is close');
    expect(check(report, 'integrity').status).toBe('pass');
  });

  it('explains that a newer bid replaced this one', async () => {
    const newer = await makeBid(round, { salt: 12, version: 2 });
    const both = evidence([
      onChain(round.memo, { height: 5, blockTime: DEADLINE - 1_200 }),
      onChain(bid.memo, { height: 10, blockTime: DEADLINE - 900 }),
      onChain(newer.memo, { height: 20, blockTime: DEADLINE - 600 }),
    ]);
    const report = run({ receipt: bid.receipt, files: await files(), evidence: both });
    expect(report.verdict.code).toBe('superseded');
    expect(report.subject.history.map(({ standing, current }) => [standing, current])).toEqual([
      ['superseded', true],
      ['effective', false],
    ]);
    expect(run({ receipt: newer.receipt, files: await files(), evidence: both }).verdict.code).toBe('verified');
  });

  it('points out conflicting versions of the requirements', async () => {
    const changed = await makeRound({ requirements: REQUIREMENTS_CHANGED });
    const both = evidence([onChain(round.memo, { height: 10 }), onChain(changed.memo, { height: 20 })]);
    const requirements = [await entry('requirements.pdf', REQUIREMENTS)];
    expect(run({ receipt: round.receipt, files: requirements, evidence: both }).verdict.code).toBe('conflict');
  });

  it('notes requirements that were sealed after the first bid', async () => {
    const reversed = evidence([
      onChain(bid.memo, { height: 10, blockTime: DEADLINE - 900 }),
      onChain(round.memo, { height: 20, blockTime: DEADLINE - 600 }),
    ]);
    const report = run({ receipt: round.receipt, evidence: reversed });
    expect(check(report, 'deadline')).toMatchObject({ status: 'note' });
  });
});

describe('limits of what was read', () => {
  it('does not accuse anybody when a delivery proof is damaged', async () => {
    const delivery = { txid: 'ab'.repeat(32), pool: 'ironwood', actionIndex: 0, esk: '01'.repeat(32) } as const;
    const receipt = { ...bid.receipt, delivery };
    const files = [await entry('proposal.pdf', PROPOSAL)];
    // Without a viewing key: the proof is all there is, and it does not open.
    const nothing = { ...evidence([]), scope: 'record' as const };
    const alone = run({ receipt, files, evidence: nothing, transaction: new Uint8Array(100) });
    expect(alone.verdict.code).toBe('unproven');
    expect(check(alone, 'inclusion').summary).toContain('The delivery proof does not open the record');
    // With the viewing key the record itself was found, so it stays in its block.
    const read = run({ receipt, files, transaction: new Uint8Array(100) });
    expect(read.verdict.code).toBe('verified');
    expect(check(read, 'inclusion')).toMatchObject({
      status: 'note',
      summary: expect.stringContaining('does not open it'),
    });
  });

  it('waits until the record of the buyer is settled too', async () => {
    const files = [await entry('proposal.pdf', PROPOSAL)];
    const young = [onChain(round.memo, { height: null, blockTime: null }), onChain(bid.memo, { height: 4_762_000 })];
    expect(run({ receipt: bid.receipt, files, evidence: evidence(young) }).verdict.code).toBe('confirming');
  });

  it('mentions requirements that were sealed only after the bid', () => {
    const reversed = evidence([onChain(bid.memo, { height: 10 }), onChain(round.memo, { height: 20 })]);
    expect(check(run({ receipt: bid.receipt, evidence: reversed }), 'deadline')).toMatchObject({
      status: 'note',
      summary: expect.stringContaining('only after this bid'),
    });
  });
});

describe('identity', () => {
  it('fails when the key never accepted an invitation', async () => {
    const files = [await entry('proposal.pdf', PROPOSAL)];
    expect(run({ receipt: bid.receipt, files, signer: 'not-invited' }).verdict.code).toBe('wrong-key');
    expect(run({ receipt: bid.receipt, files, signer: 'invited' }).verdict.code).toBe('verified');
  });

  it('says where the answer comes from', () => {
    const identityOf = (receipt: Receipt, signer?: 'invited' | 'not-invited') =>
      check(run({ receipt, ...(signer ? { signer } : {}) }), 'identity');
    expect(identityOf(bid.receipt, 'invited')).toMatchObject({
      from: 'server',
      summary: expect.stringContaining('accepted the invitation'),
    });
    expect(identityOf(bid.receipt)).toMatchObject({
      from: 'device',
      summary: expect.stringContaining('supplier key in the receipt'),
    });
    // A buyer never accepts an invitation.
    expect(identityOf(round.receipt, 'invited')).toMatchObject({
      from: 'device',
      summary: expect.stringContaining('buyer key in the receipt'),
    });
    expect(identityOf(round.receipt, 'not-invited')).toMatchObject({
      from: 'server',
      status: 'fail',
      summary: 'This round was opened with another key.',
    });
  });

  it('compares the key of the buyer with one from another source', async () => {
    const files = [await entry('proposal.pdf', PROPOSAL)];
    const expected = fingerprint(round.signing.publicKey);
    const compare = (buyerFingerprint: string) =>
      run({
        receipt: bid.receipt,
        files,
        evidence: evidence([onChain(round.memo), onChain(bid.memo)]),
        buyerFingerprint,
      });
    expect(compare(expected).verdict.code).toBe('verified');
    expect(check(compare(expected), 'identity').summary).toContain('is the one that you entered');
    expect(compare('07B4 A30C DBD5 91E4').verdict).toMatchObject({
      code: 'wrong-key',
      summary: expect.stringContaining('another buyer key than the one that you entered'),
    });
    expect(parseFingerprint(` ${expected.toLowerCase().replaceAll(' ', '-')} `)).toBe(expected);
    expect(parseFingerprint('07B4 A30C')).toBeNull();
  });

  it('never claims that a legal identity was verified', () => {
    const { facts, summary } = check(run({ receipt: bid.receipt }), 'identity');
    expect(summary).toContain('Nobody has verified the names');
    expect(facts).toContainEqual({ label: 'Legal identity', value: 'Not verified by Qalyp', from: 'server' });
  });
});

describe('receipts', () => {
  const edited = (change: (receipt: Record<string, any>) => void): Receipt => {
    const copy = structuredClone(bid.receipt) as Record<string, any>;
    change(copy);
    return parseReceipt(JSON.stringify(copy)) as Receipt;
  };
  const verdictOf = (receipt: Receipt) => {
    const { code, summary } = run({ receipt }).verdict;
    return [code, summary];
  };

  it('survives being saved and opened again', () => {
    expect(parseReceipt(JSON.stringify(bid.receipt))).toEqual(bid.receipt);
  });

  it('asks for files when none were given', () => {
    const report = run({ receipt: bid.receipt });
    expect(report.verdict.code).toBe('incomplete');
    expect(report.seals.recomputed).toBeNull();
  });

  it.each([
    [
      'fingerprint',
      (r: any) => {
        r.opening.manifest.documents[0].sha256 = 'a'.repeat(64);
      },
      'were edited',
    ],
    [
      'supplier name',
      (r: any) => {
        r.opening.manifest.supplier.name = 'Someone Else';
      },
      'were edited',
    ],
    [
      'salt',
      (r: any) => {
        r.opening.salt = testSecret(1);
      },
      'were edited',
    ],
    [
      'deadline',
      (r: any) => {
        r.round.manifest.deadline += 3600;
      },
      'different version of the round',
    ],
    [
      'requirements',
      (r: any) => {
        r.round.manifest.documents[0].size += 1;
      },
      'different version of the round',
    ],
    [
      'memo',
      (r: any) => {
        r.memo = r.memo.slice(0, -2) + 'AA';
      },
      'signature is broken',
    ],
  ])('detects an edited %s', (_label, change, reason) => {
    const [code, summary] = verdictOf(edited(change));
    expect(code).toBe('receipt-altered');
    expect(summary).toContain(reason);
  });

  it('does not accept a bid copied into the name of another supplier', async () => {
    const thief = await makeBid(round, { secret: 66 });
    const stolen = { ...thief.receipt, opening: bid.receipt.opening };
    expect(run({ receipt: stolen }).verdict.code).toBe('receipt-altered');
  });

  it('explains files that are not receipts', () => {
    expect(parseReceipt('{')).toEqual({ problem: 'unreadable' });
    expect(parseReceipt('{"format":"something-else"}')).toEqual({ problem: 'not-a-receipt' });
    expect(parseReceipt('[]')).toEqual({ problem: 'not-a-receipt' });
  });
});

describe('several documents', () => {
  it('pairs files by name and by contents', async () => {
    const { compareDocuments } = await import('../../src/protocol/verify.ts');
    const price = await entry('price.pdf', '$15,000');
    const plan = await entry('plan.pdf', 'twelve weeks');
    const renamed = { ...plan, name: 'plan (1).pdf' };
    const changedPrice = await entry('price.pdf', '$19,000');
    const result = (files: Parameters<typeof compareDocuments>[1]) =>
      compareDocuments([price, plan], files).map((item) => item.status);
    expect(result([plan, price])).toEqual(['match', 'match']);
    expect(result([price, renamed])).toEqual(['match', 'renamed']);
    expect(result([plan, changedPrice])).toEqual(['changed', 'match']);
    expect(result([price])).toEqual(['match', 'missing']);
    expect(result([{ ...changedPrice, name: 'final.pdf' }, plan])).toEqual(['changed', 'match']);
    expect(result([])).toEqual(['missing', 'missing']);
    // The contents of both are sealed, but not under these names.
    expect(
      result([
        { ...price, name: 'plan.pdf' },
        { ...plan, name: 'price.pdf' },
      ]),
    ).toEqual(['changed', 'changed']);
    expect(result([price, { ...price, name: 'plan.pdf' }])).toEqual(['match', 'changed']);
  });
});

describe('time formatting', () => {
  it('shows the two largest units', () => {
    expect(duration(0)).toBe('0 s');
    expect(duration(59)).toBe('59 s');
    expect(duration(3_600)).toBe('1 h');
    expect(duration(86_400 + 7_260)).toBe('1 day 2 h');
    expect(duration(190_000)).toBe('2 days 4 h');
  });
  it('writes UTC', () => {
    expect(utcTime(1_797_670_395)).toBe('19 Dec 2026, 08:53:15 UTC');
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import type { LightClient } from '@zcashlabs/zcash.js';
import type { RoundReceipt } from '../../src/protocol/receipt.ts';
import { FIRST_BLOCK } from '../../src/protocol/records.ts';
import type { Evidence } from '../../src/protocol/records.ts';
import { evidenceFromProofs, proofsOf, verify } from '../../src/protocol/verify.ts';
import type { PublicTransaction } from '../../src/protocol/verify.ts';
import { readRound } from '../../src/server/chain/audit.ts';
import { readTransaction } from '../../src/server/chain/reader.ts';
import { assertExpectedChain, connect } from '../../src/server/chain/wallets.ts';
import { loadConfig } from '../../src/server/config.ts';
import { sample } from '../support/sample-round.ts';

/** Reads the published sample round from Zcash testnet. Needs the network and spends nothing. */
let light: LightClient;
let evidence: Evidence;

beforeAll(async () => {
  const config = loadConfig();
  light = await connect(config.lightwalletdUrl, config.network);
  await assertExpectedChain(light);
  const { auditKey, opening } = sample.receipt('round') as RoundReceipt;
  const { recordAddress } = opening.manifest;
  evidence = await readRound(light, auditKey!, { recordAddress, fromHeight: FIRST_BLOCK }, sample.index.lastBlock);
}, 120_000);

describe('Zcash testnet, read now', () => {
  it('has exactly the records that were saved', () => {
    const byTxid = (records: Evidence['memos']) => [...records].sort((a, b) => a.txid.localeCompare(b.txid));
    expect(evidence.source).toBe('live');
    expect(byTxid(evidence.memos)).toEqual(byTxid(sample.evidence.memos));
  });

  it('confirms the original quote and refuses the modified one', async () => {
    const receipt = sample.receipt('quote');
    const original = verify({ receipt, files: [await sample.file('original/proposal.pdf')], evidence });
    const modified = verify({ receipt, files: [await sample.file('modified/proposal.pdf')], evidence });
    expect([original.verdict.code, modified.verdict.code]).toEqual(['verified', 'changed']);
  });

  it('confirms the quote with two delivery proofs and without any viewing key', async () => {
    const receipt = { ...sample.receipt('quote'), auditKey: null };
    const transactions = new Map<string, PublicTransaction>();
    for (const { txid } of proofsOf(receipt)) transactions.set(txid, (await readTransaction(light, txid))!);
    const { height: tipHeight } = await light.getTip();
    const report = verify({
      receipt,
      files: [await sample.file('original/proposal.pdf')],
      evidence: evidenceFromProofs(receipt, transactions, tipHeight),
      transaction: transactions.get(receipt.delivery!.txid)!.raw,
    });
    expect(transactions.size).toBe(2);
    // Without the inbox of the round nobody can say whether this supplier sealed a newer version.
    expect(report.verdict.code).toBe('on-time');
    expect(report.checks[1]!.facts).toContainEqual(
      expect.objectContaining({ label: 'Delivery proof', state: 'match' }),
    );
  });
});

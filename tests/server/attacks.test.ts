import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Buyer, PROPOSAL_CONTEXT } from '../../src/client/buyer.ts';
import type { LocalFile } from '../../src/client/files.ts';
import { Supplier } from '../../src/client/supplier.ts';
import { verifyOnline } from '../../src/client/verifier.ts';
import { commit, newSalt } from '../../src/protocol/commitment.ts';
import { pack, sealToBuyer } from '../../src/protocol/envelope.ts';
import { newSecret, supplierKeys } from '../../src/protocol/keys.ts';
import { signRecord } from '../../src/protocol/memo.ts';
import type { BidReceipt, Receipt } from '../../src/protocol/receipt.ts';
import { ShieldedChain } from '../support/shielded-chain.ts';
import { startServer, textFile } from '../support/test-server.ts';
import type { TestServer } from '../support/test-server.ts';

/**
 * Attacks on a running server by its own users, with real note encryption and delivery proofs.
 * Each one gave a wrong result once, during our own review.
 */
const LATE_PRICE = 'Total price: $19,000. Written after the deadline.';

let chain: ShieldedChain;
let server: TestServer;
let buyer: Buyer;

beforeEach(async () => {
  chain = new ShieldedChain();
  server = await startServer({ chain, billing: false });
  buyer = new Buyer(server.api, newSecret(), 'https://proof.example');
});
afterEach(() => server.stop());

async function settle(blocks = 1): Promise<void> {
  await server.tick();
  chain.pass(25 * blocks);
  await server.tick();
}

async function openRound(title = 'Security review', options: { minutes?: number; method?: 'relay' | 'wallet' } = {}): Promise<string> {
  const id = await buyer.createRound({
    title,
    buyerName: 'Openwissel Foundation',
    deadline: chain.time + (options.minutes ?? 60) * 60,
    files: [await textFile('requirements.pdf', `Requirements of ${title}`)],
    method: options.method ?? 'relay',
  });
  await settle();
  return id;
}

async function invite(round: string, name = 'Pewter Latch Security'): Promise<{ supplier: Supplier; invitation: string }> {
  const { id, link } = await buyer.invite(round, name);
  const supplier = new Supplier(server.api, link.split('#')[1]!, newSecret());
  await supplier.accept();
  return { supplier, invitation: id };
}

async function bid(supplier: Supplier, text: string, options: { automatic?: boolean; method?: 'relay' | 'wallet' } = {}) {
  const { opening } = await supplier.open();
  const files = [await textFile('proposal.pdf', text)];
  const receipt = supplier.prepareBid({ name: 'Pewter Latch Security', files, round: opening });
  await supplier.sealBid(receipt, files, { method: options.method ?? 'relay', automatic: options.automatic ?? true });
  return { receipt, files };
}

async function close(minutes = 61): Promise<void> {
  chain.pass(minutes * 60 + 600);
  await server.tick();
}

const check = (receipt: Receipt, files: readonly LocalFile[]) =>
  verifyOnline(server.api, receipt, files.map((file) => file.entry));

async function released(round: string): Promise<string> {
  const { suppliers } = await buyer.round(round);
  return suppliers.flatMap((supplier) => supplier.proposals).find((proposal) => proposal.released)!.commitment;
}

/** Uploads any package in place of the sealed bid, as a dishonest supplier can with an own client. */
async function deliver(supplier: Supplier, sealed: BidReceipt, header: BidReceipt, files: LocalFile[]): Promise<void> {
  const content = pack({ header, files: files.map(({ entry, bytes }) => ({ name: entry.name, bytes })) });
  const { sealingKey } = sealed.round.manifest.buyer;
  await server.api.putProposal(supplier.token, commit(sealed.opening), await sealToBuyer(sealingKey, content, PROPOSAL_CONTEXT));
}

describe('a dishonest supplier', () => {
  it('cannot verify a late bid with a receipt that names an invented deadline', async () => {
    const { supplier } = await invite(await openRound());
    await close();
    const { opening } = await supplier.open();
    const terms = { manifest: { ...opening.manifest, deadline: opening.manifest.deadline + 7 * 86_400 }, salt: newSalt() };
    const files = [await textFile('proposal.pdf', LATE_PRICE)];
    const receipt = supplier.prepareBid({ name: 'Late supplier', files, round: terms });
    const txid = chain.broadcast([{ to: opening.manifest.recordAddress, amount: 10_000n, memo: receipt.memo }]);
    await settle(12);
    const report = await check({ ...receipt, delivery: chain.proofOfSender(txid) }, files);
    expect(report.verdict.code).toBe('unsealed-terms');
  });

  it('cannot deliver another offer in place of the sealed one', async () => {
    const first = await openRound('Tender one');
    const second = await openRound('Tender two', { minutes: 600 });
    const one = await invite(first);
    const two = await invite(second);
    const sealed = await bid(one.supplier, 'Total price: $15,000.', { automatic: false });
    await settle();
    await close();
    // A real, later bid of the same supplier for another round of the same buyer.
    const later = await bid(two.supplier, LATE_PRICE);
    await settle(12);
    await deliver(one.supplier, sealed.receipt, later.receipt, later.files);
    await expect(buyer.openProposal(first, await released(first))).rejects.toThrow('does not belong to the sealed bid');
  });

  it('cannot add a file after closing', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt, files } = await bid(supplier, 'Total price: see annex.', { automatic: false });
    await settle(12);
    await close();
    const annex = await textFile('price-annex.pdf', LATE_PRICE);
    await expect(supplier.openBid(receipt, [...files, annex])).rejects.toThrow('price-annex.pdf is not part of your sealed bid');
    await deliver(supplier, receipt, receipt, [...files, annex]);
    const opened = await buyer.openProposal(round, await released(round));
    expect((await check(opened.receipt, opened.files)).verdict.code).toBe('changed');
  });

  it('cannot accuse the buyer with a record from another round', async () => {
    const first = await openRound('Tender one');
    const second = await openRound('Tender two');
    const { supplier } = await invite(first);
    const { recordAddress } = await buyer.round(second);
    const { memo } = (await supplier.detail()).roundSeal;
    chain.broadcast([{ to: recordAddress, amount: 10_000n, memo }]);
    await settle(12);
    expect((await check((await buyer.round(second)).receipt, await buyer.requirements(second))).verdict.code).toBe('verified');
  });

  it('cannot seal the round before the buyer does', async () => {
    const round = await openRound('Security review', { method: 'wallet' });
    const { supplier } = await invite(round);
    const { opening } = await supplier.open();
    const { signing } = supplierKeys(newSecret());
    const fake = signRecord({ kind: 'round', deadline: opening.manifest.deadline, commitment: commit(opening), key: signing.publicKey }, signing.secretKey);
    chain.broadcast([{ to: opening.manifest.recordAddress, amount: 10_000n, memo: fake }]);
    await settle(12);
    const waiting = await buyer.round(round);
    const files = await buyer.requirements(round);
    expect((await check(waiting.receipt, files)).verdict.code).toBe('missing');
    chain.broadcast([{ to: waiting.seal.payment!.address, amount: 10_000n, memo: waiting.seal.memo }]);
    await settle(12);
    expect((await check((await buyer.round(round)).receipt, files)).verdict.code).toBe('verified');
  });
});

describe('a dishonest buyer', () => {
  it('does not receive the signed record of a version that was never sent', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt } = await bid(supplier, 'Total price: $9,000. A zero is missing.', { method: 'wallet' });
    await settle();
    const seen = server.traffic.length;
    expect((await buyer.round(round)).suppliers[0]!.seals).toEqual([{ progress: 'waiting' }]);
    const answers = server.traffic.slice(seen).map(({ response }) => new TextDecoder().decode(response));
    expect(answers.join()).not.toContain(receipt.memo);
  });

  it('cannot keep a removed supplier in the list of invited keys', async () => {
    const round = await openRound();
    const { supplier, invitation } = await invite(round);
    const { opening } = await supplier.open();
    const files = [await textFile('proposal.pdf', 'Total price: $15,000.')];
    const receipt = supplier.prepareBid({ name: 'Removed supplier', files, round: opening });
    await buyer.revoke(round, invitation);
    chain.broadcast([{ to: opening.manifest.recordAddress, amount: 10_000n, memo: receipt.memo }]);
    await settle(12);
    expect((await check(receipt, files)).verdict.code).toBe('wrong-key');
  });
});

describe('copies of a record', () => {
  it('do not hurt a bid, no matter who sent them', async () => {
    // The position of a copy used to decide by chance which one the proof opened, so try several times.
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt, files } = await bid(supplier, 'Total price: $15,000.');
    await settle(12);
    const { recordAddress } = await buyer.round(round);
    const { txid: first } = (await check(receipt, files)).evidence;
    for (let copy = 0; copy < 4; copy += 1) {
      const txid = chain.broadcast([{ to: recordAddress, amount: 10_000n, memo: receipt.memo }]);
      await settle();
      expect(await check(receipt, files)).toMatchObject({ verdict: { code: 'verified' }, evidence: { txid: first } });
      // A proof of the later copy opens the same record, and the first position still counts.
      const other = { ...receipt, delivery: chain.proofOfSender(txid) };
      expect(await check(other, files)).toMatchObject({ verdict: { code: 'verified' }, evidence: { txid: first } });
    }
  });
});

describe('a receipt on a server that does not know the round', () => {
  it('verifies with two delivery proofs and without any viewing key', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt, files } = await bid(supplier, 'Total price: $15,000.');
    await settle(12);
    const { roundSeal, seals } = await supplier.detail();
    const complete: BidReceipt = {
      ...receipt,
      delivery: seals[0]!.delivery,
      roundSeal: { memo: roundSeal.memo, delivery: roundSeal.delivery },
    };
    const other = await startServer({ chain, billing: false });
    const report = await verifyOnline(other.api, complete, files.map((file) => file.entry));
    expect(report).toMatchObject({ verdict: { code: 'verified' }, evidence: { scope: 'record' } });
    const incomplete = await verifyOnline(other.api, { ...complete, roundSeal: null }, files.map((file) => file.entry));
    expect(incomplete.verdict.code).toBe('unsealed-terms');
    other.stop();
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Buyer, PROPOSAL_CONTEXT } from '../../src/client/buyer.ts';
import type { LocalFile } from '../../src/client/files.ts';
import { Supplier } from '../../src/client/supplier.ts';
import { verifyOnline } from '../../src/client/verifier.ts';
import { commit, newSalt } from '../../src/protocol/commitment.ts';
import { pack, sealToBuyer } from '../../src/protocol/envelope.ts';
import { newSecret, supplierKeys, workspaceKeys } from '../../src/protocol/keys.ts';
import { parseMemo, signRecord } from '../../src/protocol/memo.ts';
import { makeRoundReceipt } from '../../src/protocol/receipt.ts';
import type { BidReceipt, Receipt } from '../../src/protocol/receipt.ts';
import { ShieldedChain } from '../support/shielded-chain.ts';
import { otherAddress, startServer, textFile } from '../support/test-server.ts';
import type { FakePayer, TestServer } from '../support/test-server.ts';

/**
 * Attacks on a running server by its own users, with real note encryption and delivery proofs.
 * Each one gave a wrong result once, during our own reviews.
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

async function openRound(
  title = 'Security review',
  options: { minutes?: number; method?: 'relay' | 'wallet' } = {},
): Promise<string> {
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

async function invite(
  round: string,
  name = 'Pewter Latch Security',
): Promise<{ supplier: Supplier; invitation: string }> {
  const { id, link } = await buyer.invite(round, name);
  const supplier = new Supplier(server.api, link.split('#')[1]!, newSecret());
  await supplier.accept();
  return { supplier, invitation: id };
}

async function bid(
  supplier: Supplier,
  text: string,
  options: { automatic?: boolean; method?: 'relay' | 'wallet' } = {},
) {
  const { opening, detail } = await supplier.open();
  const files = [await textFile('proposal.pdf', text)];
  const receipt = supplier.prepareBid({
    name: 'Pewter Latch Security',
    files,
    round: opening,
    version: supplier.nextVersion(detail),
  });
  await supplier.sealBid(receipt, files, { method: options.method ?? 'relay', automatic: options.automatic ?? true });
  return { receipt, files };
}

async function close(minutes = 61): Promise<void> {
  chain.pass(minutes * 60 + 600);
  await server.tick();
}

const check = (receipt: Receipt, files: readonly LocalFile[]) =>
  verifyOnline(
    server.api,
    receipt,
    files.map((file) => file.entry),
  );

async function released(round: string): Promise<string> {
  const { suppliers } = await buyer.round(round);
  return suppliers.flatMap((supplier) => supplier.proposals).find((proposal) => proposal.released)!.commitment;
}

/** Uploads any package in place of the sealed bid, as a dishonest supplier can with an own client. */
async function deliver(supplier: Supplier, sealed: BidReceipt, header: BidReceipt, files: LocalFile[]): Promise<void> {
  const content = pack({ header, files: files.map(({ entry, bytes }) => ({ name: entry.name, bytes })) });
  const { sealingKey } = sealed.round.manifest.buyer;
  await server.api.putProposal(
    supplier.token,
    commit(sealed.opening),
    await sealToBuyer(sealingKey, content, PROPOSAL_CONTEXT),
  );
}

describe('a dishonest supplier', () => {
  it('cannot verify a late bid with a receipt that names an invented deadline', async () => {
    const { supplier } = await invite(await openRound());
    await close();
    const { opening } = await supplier.open();
    const terms = {
      manifest: { ...opening.manifest, deadline: opening.manifest.deadline + 7 * 86_400 },
      salt: newSalt(),
    };
    const files = [await textFile('proposal.pdf', LATE_PRICE)];
    const receipt = supplier.prepareBid({ name: 'Late supplier', files, round: terms, version: 1 });
    const txid = chain.broadcast([{ to: opening.manifest.recordAddress, amount: 10_000n, memo: receipt.memo }]);
    await settle(12);
    const report = await check({ ...receipt, delivery: chain.proofOfSender(txid) }, files);
    expect(report.verdict.code).toBe('unsealed-terms');
  });

  it('cannot verify a late bid with an invented round at the address of the real one', async () => {
    const { supplier } = await invite(await openRound());
    await close();
    const { opening } = await supplier.open();
    const fake = supplierKeys(newSecret()).signing;
    const manifest = {
      ...opening.manifest,
      deadline: opening.manifest.deadline + 7 * 86_400,
      fromHeight: chain.height,
      buyer: { ...opening.manifest.buyer, signingKey: fake.publicKey },
    };
    const terms = { manifest, salt: newSalt() };
    const files = [await textFile('proposal.pdf', LATE_PRICE)];
    const late = supplier.prepareBid({ name: 'Late supplier', files, round: terms, version: 1 });
    const record = {
      kind: 'round',
      deadline: manifest.deadline,
      commitment: commit(terms),
      key: fake.publicKey,
    } as const;
    const memo = signRecord(record, fake.secretKey);
    const sealed = chain.broadcast([{ to: manifest.recordAddress, amount: 10_000n, memo }]);
    await settle();
    const txid = chain.broadcast([{ to: manifest.recordAddress, amount: 10_000n, memo: late.memo }]);
    await settle(12);
    const receipt = {
      ...late,
      delivery: chain.proofOfSender(txid),
      roundSeal: { memo, delivery: chain.proofOfSender(sealed) },
    };
    expect((await check(receipt, files)).verdict).toMatchObject({
      code: 'unsealed-terms',
      summary: expect.stringContaining('Another key'),
    });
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
    await expect(supplier.openBid(receipt, [...files, annex])).rejects.toThrow(
      'price-annex.pdf is not part of your sealed bid',
    );
    await deliver(supplier, receipt, receipt, [...files, annex]);
    const opened = await buyer.openProposal(round, await released(round));
    expect((await check(opened.receipt, opened.files)).verdict.code).toBe('changed');
  });

  it('cannot let two sealed prices change places after closing', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { opening, detail } = await supplier.open();
    const files = [await textFile('lot-1.pdf', 'Price: $10,000'), await textFile('lot-2.pdf', 'Price: $50,000')];
    const version = supplier.nextVersion(detail);
    const receipt = supplier.prepareBid({ name: 'Pewter Latch Security', files, round: opening, version });
    await supplier.sealBid(receipt, files, { method: 'relay', automatic: false });
    await settle(12);
    await close();
    const [first, second] = files as [LocalFile, LocalFile];
    const swapped = [
      { ...first, entry: { ...first.entry, name: 'lot-2.pdf' } },
      { ...second, entry: { ...second.entry, name: 'lot-1.pdf' } },
    ];
    expect((await check(receipt, swapped)).verdict.code).toBe('changed');
    await expect(supplier.openBid(receipt, swapped)).rejects.toThrow('not the file you sealed');
    // With an own client the supplier can send them anyway. The buyer still gets the sealed names.
    await deliver(supplier, receipt, receipt, swapped);
    const opened = await buyer.openProposal(round, await released(round));
    expect(opened.files.map(({ entry }) => entry)).toEqual(files.map(({ entry }) => entry));
  });

  it('cannot accuse the buyer with a record from another round', async () => {
    const first = await openRound('Tender one');
    const second = await openRound('Tender two');
    const { supplier } = await invite(first);
    const { recordAddress } = await buyer.round(second);
    const { memo } = (await supplier.detail()).roundSeal;
    chain.broadcast([{ to: recordAddress, amount: 10_000n, memo }]);
    await settle(12);
    expect((await check((await buyer.round(second)).receipt, await buyer.requirements(second))).verdict.code).toBe(
      'verified',
    );
  });

  it('learns nothing about the round before the buyer has sealed it', async () => {
    const round = await openRound('Security review', { method: 'wallet' });
    const { link } = await buyer.invite(round, 'Early supplier');
    const supplier = new Supplier(server.api, link.split('#')[1]!, newSecret());
    const seen = server.traffic.length;
    await expect(supplier.open()).rejects.toMatchObject({ code: 'not-sealed-yet' });
    await expect(server.api.invitationPackage(supplier.token)).rejects.toMatchObject({ code: 'not-sealed-yet' });
    await expect(supplier.accept()).rejects.toMatchObject({ code: 'not-sealed-yet' });
    const { seal } = await buyer.round(round);
    const answers = server.traffic
      .slice(seen, -1)
      .map(({ response }) => new TextDecoder().decode(response))
      .join();
    expect(answers).not.toContain(seal.payment!.address);
    chain.broadcast([{ to: seal.payment!.address, amount: 10_000n, memo: seal.memo }]);
    await settle();
    expect((await supplier.open()).genuine).toBe(true);
  });

  it('cannot take back a proposal that the buyer can already read', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt, files } = await bid(supplier, 'Total price: $15,000.');
    await settle(12);
    await close();
    // The same request again is harmless, for example after a lost answer. The first delivery stays.
    await deliver(supplier, receipt, receipt, []);
    expect((await buyer.openProposal(round, await released(round))).files[0]!.entry).toEqual(files[0]!.entry);
  });

  it('cannot hide a bid that counts behind a wrong delivery proof', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const { receipt, files } = await bid(supplier, 'Total price: $15,000.', { automatic: false });
    await settle(12);
    await close();
    const elsewhere = {
      txid: chain.transactions[0]!.txid,
      pool: 'ironwood',
      actionIndex: 0,
      esk: '01'.repeat(32),
    } as const;
    await deliver(supplier, receipt, { ...receipt, delivery: elsewhere }, files);
    const opened = await buyer.openProposal(round, await released(round));
    expect((await check(opened.receipt, opened.files)).verdict.code).toBe('verified');
  });
});

describe('a dishonest buyer', () => {
  it('cannot seal new terms at the same address after reading the prices', async () => {
    const secret = newSecret();
    buyer = new Buyer(server.api, secret, 'https://proof.example');
    const round = await openRound();
    const { supplier } = await invite(round);
    await bid(supplier, 'Total price: $15,000.');
    await settle(12);
    await close();
    const { receipt, recordAddress } = await buyer.round(round);
    const { publicKey, secretKey } = workspaceKeys(secret).signingFor(recordAddress);
    const deadline = chain.time + 3600;
    const second = { manifest: { ...receipt.opening.manifest, deadline, fromHeight: chain.height }, salt: newSalt() };
    const memo = signRecord({ kind: 'round', deadline, commitment: commit(second), key: publicKey }, secretKey);
    const txid = chain.broadcast([{ to: recordAddress, amount: 10_000n, memo }]);
    await settle(12);
    const reopened = { ...makeRoundReceipt(second, memo), delivery: chain.proofOfSender(txid) };
    expect((await check(reopened, await buyer.requirements(round))).verdict.code).toBe('conflict');
  });

  it('learns nothing from the invitation link, although the buyer wrote it', async () => {
    const round = await openRound();
    const { id, link } = await buyer.invite(round, 'Pewter Latch Security');
    const secret = link.split('#')[1]!;
    const supplier = new Supplier(server.api, secret, newSecret());
    await supplier.accept();
    const { receipt } = await bid(supplier, 'Total price: $9,000.', { method: 'wallet' });
    await settle();
    const buyerWithLink = new Supplier(server.api, secret, newSecret());
    const seen = server.traffic.length;
    expect(await buyerWithLink.detail()).toMatchObject({
      id,
      supplierKey: supplier.signingKey,
      seals: [],
      proposals: [],
    });
    const answers = server.traffic.slice(seen).map(({ response }) => new TextDecoder().decode(response));
    expect(answers.join()).not.toContain(receipt.memo);
    await expect(deliver(buyerWithLink, receipt, receipt, [])).rejects.toMatchObject({ code: 'not-owner' });
    await expect(buyerWithLink.accept()).rejects.toMatchObject({ code: 'already-accepted' });
  });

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

  it('sees a record only when it is in a block, and cannot tell from the public status that one was sent', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const before = await server.api.status();
    const { receipt } = await bid(supplier, 'Total price: $15,000.');
    await server.tick();
    expect((await supplier.detail()).seals[0]!.progress).toBe('sent');
    expect((await supplier.detail()).evidence.memos.map(({ memo }) => memo)).toContain(receipt.memo);
    expect(JSON.stringify(await buyer.round(round))).not.toContain(receipt.memo);
    expect((await server.api.status()).relay).toEqual(before.relay);
    await settle();
    expect((await buyer.round(round)).evidence.memos.map(({ memo }) => memo)).toContain(receipt.memo);
  });

  it('cannot keep a removed supplier in the list of invited keys', async () => {
    const round = await openRound();
    const { supplier, invitation } = await invite(round);
    const { opening } = await supplier.open();
    const files = [await textFile('proposal.pdf', 'Total price: $15,000.')];
    const receipt = supplier.prepareBid({ name: 'Removed supplier', files, round: opening, version: 1 });
    await buyer.revoke(round, invitation);
    chain.broadcast([{ to: opening.manifest.recordAddress, amount: 10_000n, memo: receipt.memo }]);
    await settle(12);
    expect((await check(receipt, files)).verdict.code).toBe('wrong-key');
  });
});

describe('a record at another address of the round account', () => {
  it('does not count, because no delivery proof could show it', async () => {
    const round = await openRound('Security review', { method: 'wallet' });
    const { seal, recordAddress } = await buyer.round(round);
    const { viewingKey } = await server.api.auditKey(buyer.token, round);
    chain.broadcast([{ to: await otherAddress(viewingKey), amount: 10_000n, memo: seal.memo }]);
    await settle(12);
    expect((await buyer.round(round)).seal.progress).toBe('waiting');
    chain.broadcast([{ to: recordAddress, amount: 10_000n, memo: seal.memo }]);
    await settle(12);
    expect((await buyer.round(round)).seal.progress).toBe('recorded');
  });
});

describe('a supplier without the browser that sealed the bid', () => {
  it('can still open it with the link, the receipt and the sealed files', async () => {
    const round = await openRound();
    const { link } = await buyer.invite(round, 'Pewter Latch Security');
    const secret = link.split('#')[1]!;
    const supplier = new Supplier(server.api, secret, newSecret());
    await supplier.accept();
    const { receipt, files } = await bid(supplier, 'Total price: $15,000.', { automatic: false });
    await settle(12);
    const elsewhere = new Supplier(server.api, secret, newSecret());
    await expect(elsewhere.openBid(receipt, files)).rejects.toMatchObject({ code: 'not-owner' });
    await close();
    // The link alone is not enough: the buyer has it too and could deliver something unreadable.
    const guessed = { ...receipt, opening: { ...receipt.opening, salt: newSalt() } };
    await expect(elsewhere.openBid(guessed, files)).rejects.toMatchObject({ code: 'not-owner' });
    await elsewhere.openBid(receipt, files);
    expect((await buyer.openProposal(round, await released(round))).files[0]!.entry).toEqual(files[0]!.entry);
  });
});

describe('two versions of a bid', () => {
  it('keep their order when the older one reaches the chain last', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    const older = await bid(supplier, 'Total price: $1,500. A zero is missing.', { method: 'wallet' });
    const newer = await bid(supplier, 'Total price: $15,000.');
    await settle();
    // Anybody who has the record of the older version can still pay for it.
    const { recordAddress } = await buyer.round(round);
    chain.broadcast([{ to: recordAddress, amount: 10_000n, memo: older.receipt.memo }]);
    await settle(12);
    await close();
    expect(await released(round)).toBe(commit(newer.receipt.opening));
    expect((await check(older.receipt, older.files)).verdict.code).toBe('superseded');
    expect((await check(newer.receipt, newer.files)).verdict.code).toBe('verified');
  });

  it('keep the older one when the newer one is never paid for', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    (server.payer as FakePayer).broken = new Error('connection lost');
    const older = await bid(supplier, 'Total price: $15,000.');
    await settle();
    await bid(supplier, 'Total price: $14,000.', { method: 'wallet' });
    (server.payer as FakePayer).broken = null;
    for (let turn = 0; turn < 12; turn += 1) await settle();
    await close();
    expect(await released(round)).toBe(commit(older.receipt.opening));
    expect((await check(older.receipt, older.files)).verdict.code).toBe('verified');
  });

  it('are not both paid for when the network fails at first', async () => {
    const round = await openRound();
    const { supplier } = await invite(round);
    (server.payer as FakePayer).broken = new Error('connection lost');
    await bid(supplier, 'Total price: $1,500. A zero is missing.');
    await settle();
    const newer = await bid(supplier, 'Total price: $15,000.');
    (server.payer as FakePayer).broken = null;
    for (let turn = 0; turn < 40; turn += 1) await settle();
    const { seals, evidence } = await supplier.detail();
    expect(seals.map((seal) => [seal.progress, seal.problem, seal.payment])).toEqual([
      ['failed', 'Replaced by a newer version before it was sent.', null],
      ['recorded', null, null],
    ]);
    expect(evidence.memos.filter(({ memo }) => parseMemo(memo).ok)).toHaveLength(2);
    await close();
    expect(await released(round)).toBe(commit(newer.receipt.opening));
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
    const report = await verifyOnline(
      other.api,
      complete,
      files.map((file) => file.entry),
    );
    // Good, but not "verified": a delivery proof cannot show that there is no newer version.
    expect(report).toMatchObject({ verdict: { code: 'on-time' }, evidence: { scope: 'record' } });
    const incomplete = await verifyOnline(
      other.api,
      { ...complete, roundSeal: null },
      files.map((file) => file.entry),
    );
    expect(incomplete.verdict.code).toBe('unsealed-terms');
    other.stop();
  });
});

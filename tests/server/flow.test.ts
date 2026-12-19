import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Buyer } from '../../src/client/buyer.ts';
import { Supplier } from '../../src/client/supplier.ts';
import { verifyOnline } from '../../src/client/verifier.ts';
import { utf8 } from '../../src/protocol/bytes.ts';
import { commit } from '../../src/protocol/commitment.ts';
import type { ChainReader } from '../../src/server/chain/reader.ts';
import { testSecret } from '../support/fixtures.ts';
import { FakeChain, FakePayer, memoryLedger, startServer, textFile } from '../support/test-server.ts';
import type { TestServer } from '../support/test-server.ts';

const ORIGIN = 'https://proof.example';
const TITLE = 'Security review of the libfarthing payments library';
const SUPPLIER = 'Pewter Latch Security';
const QUOTE = 'Total price: $15,000. Support: 30 days.';

const secretOf = (link: string): string => link.split('#')[1]!;
const requirements = () => textFile('requirements.pdf', 'The supplier provides 30 days of support.');
const proposal = (text = QUOTE) => textFile('proposal.pdf', text);

let directory: string;
let database: string;
let chain: FakeChain;
let server: TestServer;
let buyer: Buyer;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'qalyp-flow-'));
  database = join(directory, 'qalyp.db');
  chain = new FakeChain();
  server = await startServer({ chain, database });
  buyer = new Buyer(server.api, testSecret(1), ORIGIN);
});
afterEach(async () => {
  server.stop();
  await rm(directory, { recursive: true, force: true });
});

async function openRound(minutes = 60): Promise<string> {
  const id = await buyer.createRound({
    title: TITLE,
    buyerName: 'Openwissel Foundation',
    deadline: chain.time + minutes * 60,
    files: [await requirements()],
    method: 'relay',
  });
  await settle();
  return id;
}

/** The relay sends, a block is mined and the server reads it. */
async function settle(): Promise<void> {
  await server.tick();
  chain.pass(25);
  await server.tick();
}

async function join_(roundId: string, name = SUPPLIER, own = 50): Promise<Supplier> {
  const { link } = await buyer.invite(roundId, name);
  const supplier = new Supplier(server.api, secretOf(link), testSecret(own));
  await supplier.accept();
  return supplier;
}

async function bid(supplier: Supplier, text = QUOTE, automatic = true) {
  const { opening, detail } = await supplier.open();
  const files = [await proposal(text)];
  const receipt = supplier.prepareBid({ name: SUPPLIER, files, round: opening, version: supplier.nextVersion(detail) });
  await supplier.sealBid(receipt, files, { method: 'relay', automatic });
  return { receipt, files };
}

/** Moves past the deadline until the chain itself rules out on-time blocks. */
async function close(minutes = 61): Promise<void> {
  chain.pass(minutes * 60 + 600);
  await server.tick();
}

describe('a complete round', () => {
  it('goes from sealed requirements to a verified proposal', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const invited = await supplier.open();
    expect(invited.genuine).toBe(true);
    expect(invited.requirements.map((file) => file.entry.name)).toEqual(['requirements.pdf']);
    expect(invited.detail.roundSeal.progress).toBe('recorded');
    expect(invited.detail.auditKey).toBeNull();

    const { receipt } = await bid(supplier);
    await settle();
    const open = await buyer.round(id);
    expect(open.phase).toBe('open');
    expect(open.sealedSuppliers).toBe(1);
    expect(open.suppliers[0]).toMatchObject({ name: SUPPLIER, proposals: [{ released: false }] });

    await close();
    const closed = await buyer.round(id);
    expect(closed).toMatchObject({ phase: 'closed', settled: true });
    const { commitment, released } = closed.suppliers[0]!.proposals[0]!;
    expect(released).toBe(true);

    const opened = await buyer.openProposal(id, commitment);
    expect(opened.receipt).toEqual(receipt);
    const good = await verifyOnline(
      server.api,
      opened.receipt,
      opened.files.map((file) => file.entry),
    );
    expect(good.verdict.code).toBe('verified');
    expect(good.checks.map((check) => check.status)).toEqual(['pass', 'pass', 'pass', 'note']);

    const changed = await proposal(QUOTE.replace('$15,000', '$19,000'));
    expect(changed.entry.size).toBe(opened.files[0]!.entry.size);
    const bad = await verifyOnline(server.api, opened.receipt, [changed.entry]);
    expect(bad.verdict.code).toBe('changed');

    const terms = await verifyOnline(server.api, closed.receipt, [(await requirements()).entry]);
    expect(terms.verdict.code).toBe('verified');
    const otherTerms = await textFile('requirements.pdf', 'The supplier provides 90 days of support.');
    expect((await verifyOnline(server.api, closed.receipt, [otherTerms.entry])).verdict.code).toBe('changed');
  });

  it('gives the same answers after a restart, even when the cache is gone', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const { receipt, files } = await bid(supplier);
    await settle();
    await close();
    const before = await verifyOnline(
      server.api,
      receipt,
      files.map((file) => file.entry),
    );

    server.stop();
    server = await startServer({ chain, database });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    const after = await verifyOnline(
      server.api,
      receipt,
      files.map((file) => file.entry),
    );
    expect(after.verdict).toEqual(before.verdict);
    expect(after.evidence.txid).toBe(before.evidence.txid);
    expect(after.evidence.blockTime).toBe(before.evidence.blockTime);
    const round = await buyer.round(id);
    expect(round.terms.title).toBe(TITLE);
    expect(round.suppliers[0]!.proposals[0]!.released).toBe(true);
  });

  it.each([
    [
      'the round cannot be watched at first',
      (reader: ChainReader): ChainReader => {
        let failures = 1;
        const watch: ChainReader['watch'] = async (account) => {
          if (account.key.startsWith('round:') && failures-- > 0) throw new Error('connection reset');
          return reader.watch(account);
        };
        return { ...reader, watch };
      },
    ],
    [
      'the light wallet server is hours behind at first',
      (reader: ChainReader): ChainReader => {
        let reads = 2;
        const behind = (height: number) => reads > 0 && height >= 4_762_010;
        const refresh: ChainReader['refresh'] = async () => {
          const clock = await reader.refresh();
          return behind(clock.height)
            ? { ...clock, height: 4_762_005, settledTime: clock.settledTime - 86_400 }
            : clock;
        };
        const received: ChainReader['received'] = async (key) => {
          const payments = await reader.received(key);
          return reads-- > 0 ? [] : payments;
        };
        return { ...reader, refresh, received };
      },
    ],
  ])('keeps the proposals of a closed round after a restart when %s', async (_, disturb) => {
    const id = await openRound();
    const supplier = await join_(id);
    const { receipt, files } = await bid(supplier);
    await settle();
    await close();
    server.stop();
    const reader = chain.reader.bind(chain);
    chain.reader = () => disturb(reader());
    server = await startServer({ chain, database });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    // Nothing false is said meanwhile: the round is marked as not read, and no check gets an answer.
    expect(await buyer.round(id)).toMatchObject({ phase: 'closed', read: false, settled: false });
    await expect(
      verifyOnline(
        server.api,
        receipt,
        files.map((file) => file.entry),
      ),
    ).rejects.toMatchObject({ code: 'chain-behind' });
    for (let turn = 0; turn < 4; turn += 1) await server.tick();
    const round = await buyer.round(id);
    expect(round).toMatchObject({ read: true, settled: true });
    expect(
      (await buyer.openProposal(id, round.suppliers[0]!.proposals.find((proposal) => proposal.released)!.commitment))
        .files,
    ).toHaveLength(1);
  });

  it('lists rounds for their owner only', async () => {
    await openRound();
    expect((await buyer.rounds()).map((round) => round.terms.title)).toEqual([TITLE]);
    expect(await new Buyer(server.api, testSecret(2), ORIGIN).rounds()).toEqual([]);
  });
});

describe('revised, late and missing bids', () => {
  it('releases the latest on-time version and deletes the replaced one', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const first = await bid(supplier, 'Total price: $16,500.');
    await settle();
    const second = await bid(supplier);
    await settle();
    await close();

    const round = await buyer.round(id);
    const [entry] = round.suppliers;
    expect(entry!.seals).toHaveLength(2);
    expect(entry!.proposals.map((item) => [item.commitment, item.released])).toEqual([
      [commit(second.receipt.opening), true],
    ]);
    const old = await verifyOnline(
      server.api,
      first.receipt,
      first.files.map((file) => file.entry),
    );
    expect(old.verdict.code).toBe('superseded');
    await expect(buyer.openProposal(id, commit(first.receipt.opening))).rejects.toMatchObject({ status: 404 });
  });

  it('does not count a record that is mined after the deadline', async () => {
    const id = await openRound(10);
    const supplier = await join_(id);
    const { receipt, files } = await bid(supplier);
    await server.tick();
    // Broadcast in time, but the next block comes too late.
    chain.time += 11 * 60;
    chain.mine();
    chain.pass(600);
    await server.tick();

    const round = await buyer.round(id);
    expect(round).toMatchObject({ phase: 'closed', sealedSuppliers: 0 });
    expect(round.suppliers[0]!.proposals.some((item) => item.released)).toBe(false);
    const report = await verifyOnline(
      server.api,
      receipt,
      files.map((file) => file.entry),
    );
    expect(report.verdict.code).toBe('late');
    // A late proposal is never shown to the buyer, so its ciphertext is already gone.
    await expect(buyer.openProposal(id, commit(receipt.opening))).rejects.toMatchObject({ status: 404 });
  });

  it('waits for the chain to close a round, not for its own clock', async () => {
    const id = await openRound(10);
    chain.time += 10 * 60;
    await server.tick();
    expect((await buyer.round(id)).phase).toBe('closing');
    // Now no later block can be on time. But this one could still be replaced.
    chain.pass(25 * 7);
    await server.tick();
    expect((await buyer.round(id)).phase).toBe('closing');
    chain.pass(25 * 9);
    await server.tick();
    expect(await buyer.round(id)).toMatchObject({ phase: 'closed', settled: true });
  });

  it('lets a supplier keep the file and open the bid after closing', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const { receipt, files } = await bid(supplier, QUOTE, false);
    await settle();
    expect((await buyer.round(id)).suppliers[0]!.proposals).toEqual([]);
    await close();
    await expect(
      supplier.openBid(receipt, [await proposal('Total price: $19,000. Support: 30 days.')]),
    ).rejects.toThrow('not the file you sealed');
    await supplier.openBid(receipt, files);
    const opened = await buyer.openProposal(id, commit(receipt.opening));
    expect(opened.files[0]!.entry).toEqual(files[0]!.entry);
  });
});

describe('who can see and do what', () => {
  it('keeps proposals locked until the round has closed', async () => {
    const id = await openRound(10);
    const supplier = await join_(id);
    const { receipt } = await bid(supplier);
    await settle();
    const commitment = commit(receipt.opening);
    await expect(buyer.openProposal(id, commitment)).rejects.toMatchObject({ code: 'round-open' });
    chain.time += 10 * 60;
    await server.tick();
    expect((await buyer.round(id)).phase).toBe('closing');
    await expect(buyer.openProposal(id, commitment)).rejects.toMatchObject({ code: 'round-open' });
  });

  it('hides suppliers from each other until the audit key is released', async () => {
    const id = await openRound();
    const one = await join_(id, 'One', 50);
    const two = await join_(id, 'Two', 51);
    await bid(one);
    await settle();
    const seen = await two.detail();
    expect(seen.evidence.memos).toHaveLength(1);
    expect(seen.evidence.memos[0]!.memo.startsWith('QP1.R.')).toBe(true);
    expect(seen.auditKey).toBeNull();
    await close();
    expect((await two.detail()).auditKey).toMatch(/^uviewtest1/);
  });

  it('refuses other workspaces, unknown invitations and missing keys', async () => {
    const id = await openRound();
    const stranger = new Buyer(server.api, testSecret(2), ORIGIN);
    await expect(stranger.round(id)).rejects.toMatchObject({ status: 404 });
    await expect(server.api.auditKey(stranger.token, id)).rejects.toMatchObject({ status: 404 });
    await expect(stranger.invite(id, 'Nobody')).rejects.toMatchObject({ status: 404 });
    await expect(new Supplier(server.api, testSecret(9), testSecret(10)).detail()).rejects.toMatchObject({
      code: 'unknown-invitation',
    });
    await expect(server.api.invitation(testSecret(9))).rejects.toMatchObject({ status: 401 });
    const response = await server.app.request('/api/rounds');
    expect(response.status).toBe(401);
  });

  it('ties an invitation to the first browser that accepts it', async () => {
    const id = await openRound();
    const { link } = await buyer.invite(id, SUPPLIER);
    const supplier = new Supplier(server.api, secretOf(link), testSecret(50));
    await supplier.accept();
    await supplier.accept();
    const thief = new Supplier(server.api, secretOf(link), testSecret(51));
    await expect(thief.accept()).rejects.toMatchObject({ code: 'already-accepted' });
    // Someone with the link, the buyer included, cannot seal in the supplier's name.
    await expect(bid(thief)).rejects.toMatchObject({ code: 'not-owner' });
  });

  it('takes back an unused invitation but not one with a sealed bid', async () => {
    const id = await openRound();
    const { id: unused, link } = await buyer.invite(id, 'Unused');
    await buyer.revoke(id, unused);
    await expect(new Supplier(server.api, secretOf(link), testSecret(60)).detail()).rejects.toMatchObject({
      status: 404,
    });
    const supplier = await join_(id);
    await bid(supplier);
    const sealed = (await buyer.round(id)).suppliers.find((entry) => entry.name === SUPPLIER)!;
    await expect(buyer.revoke(id, sealed.id)).rejects.toMatchObject({ code: 'already-sealed' });
  });

  it('answers evidence requests for known records only', async () => {
    const id = await openRound();
    const { receipt } = await bid(await join_(id));
    await settle();
    expect((await server.api.evidence(receipt.memo, 'utest1unknown')).signer).toBe('invited');
    await expect(server.api.evidence('hello', 'utest1unknown')).rejects.toMatchObject({ status: 422 });
    await expect(server.api.evidence(`${receipt.memo.slice(0, -4)}AAAA`, 'utest1unknown')).rejects.toMatchObject({
      status: 422,
    });
  });

  it('accepts no bids or invitations after the deadline', async () => {
    const id = await openRound(10);
    const supplier = await join_(id);
    chain.time += 10 * 60 + 1;
    await expect(bid(supplier)).rejects.toMatchObject({ code: 'round-closing' });
    await expect(bid(supplier, QUOTE, false)).rejects.toMatchObject({ code: 'round-closed' });
    await expect(buyer.invite(id, 'Too late')).rejects.toMatchObject({ code: 'round-closed' });
  });
});

describe('privacy', () => {
  it('never shows the server or the chain a readable word of the deal', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const { receipt } = await bid(supplier);
    await settle();
    await close();
    const round = await buyer.round(id);
    await buyer.openProposal(id, round.suppliers[0]!.proposals[0]!.commitment);
    await buyer.requirements(id);

    const canaries = [
      TITLE,
      'Openwissel',
      SUPPLIER,
      '$15,000',
      '30 days',
      'requirements.pdf',
      'proposal.pdf',
      receipt.opening.salt,
      receipt.round.salt,
      receipt.opening.manifest.documents[0]!.sha256,
      receipt.round.manifest.documents[0]!.sha256,
      testSecret(1),
      testSecret(50),
      secretOf(round.suppliers[0]!.link),
    ];
    const contains = (haystack: Uint8Array, needle: string) =>
      Buffer.from(haystack).includes(Buffer.from(utf8(needle)));

    const stored = Buffer.concat([
      await readFile(database),
      await readFile(`${database}-wal`).catch(() => Buffer.alloc(0)),
    ]);
    expect(stored.length).toBeGreaterThan(1_000);
    for (const canary of canaries) {
      expect(contains(stored, canary), `database contains ${canary}`).toBe(false);
      for (const exchange of server.traffic) {
        const where = `${exchange.method} ${exchange.path}`;
        expect(contains(exchange.request, canary), `${where} request`).toBe(false);
        expect(contains(exchange.response, canary), `${where} response`).toBe(false);
        expect(exchange.path.includes(canary) || exchange.headers.includes(canary), where).toBe(false);
      }
      for (const transaction of chain.transactions) {
        for (const output of transaction.outputs) expect(output.memo).not.toContain(canary);
      }
    }
    // The check itself works: the access token is in the traffic, and only its hash is stored.
    expect(server.traffic.some((exchange) => exchange.headers.includes(buyer.token))).toBe(true);
    expect(contains(stored, buyer.token)).toBe(false);
  });

  it('sends headers that keep secrets out of other sites', async () => {
    const response = await server.app.request('/api/status');
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('limits', () => {
  it('never gives an address to a second round, not even when the database is lost', async () => {
    const ledger = memoryLedger();
    server.stop();
    server = await startServer({ chain, ledger });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    const first = (await buyer.round(await openRound())).recordAddress;
    server.stop();
    server = await startServer({ chain, ledger });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    expect((await buyer.round(await openRound())).recordAddress).not.toBe(first);
  });

  it('keeps no ciphertext of versions and invitations that were given up', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const count = () => server.store.proposalsOfRound(id).length;
    const prepared = async (text: string) => {
      const { opening, detail } = await supplier.open();
      const files = [await proposal(text)];
      const receipt = supplier.prepareBid({
        name: SUPPLIER,
        files,
        round: opening,
        version: supplier.nextVersion(detail),
      });
      await supplier.sealBid(receipt, files, { method: 'wallet', automatic: true });
    };
    for (const text of ['one', 'two', 'three']) await prepared(text);
    expect(count()).toBe(1);
    // An upload without a seal, from a supplier whose invitation is then taken back.
    const { link, id: invitation } = await buyer.invite(id, 'Undecided');
    const undecided = new Supplier(server.api, secretOf(link), testSecret(60));
    await undecided.accept();
    await server.api.putProposal(undecided.token, testSecret(61), new Uint8Array(64));
    expect(count()).toBe(2);
    await buyer.revoke(id, invitation);
    expect(count()).toBe(1);
  });

  it('cannot be blocked with abandoned drafts', async () => {
    // The test registry has five round accounts. Drafts that nobody seals must not use them up for good.
    const visitors = Array.from({ length: 5 }, (_, index) => new Buyer(server.api, testSecret(100 + index), ORIGIN));
    for (const visitor of visitors) await server.api.draftRound(visitor.token);
    await expect(server.api.draftRound(buyer.token)).rejects.toMatchObject({ code: 'no-accounts' });
    server.store.deleteDrafts(Date.now() + 1, 4);
    await expect(server.api.draftRound(buyer.token)).resolves.toMatchObject({
      recordAddress: expect.stringMatching(/^utest1/),
    });
  });

  it('asks a busy client to wait', async () => {
    const requests = Array.from({ length: 13 }, () =>
      server.api.draftRound(buyer.token).catch((error: unknown) => error),
    );
    expect(await Promise.all(requests)).toContainEqual(expect.objectContaining({ code: 'too-many-requests' }));
  });
});

describe('relay', () => {
  it('queues records while funds are being prepared and sends each one once', async () => {
    const payer = server.payer as FakePayer;
    const id = await openRound();
    const supplier = await join_(id);
    payer.notes = 0;
    server.relay.status.state = 'refilling';
    const { receipt } = await bid(supplier);
    await server.tick();
    expect((await supplier.detail()).seals[0]!.progress).toBe('queued');
    payer.notes = 3;
    await server.tick();
    await server.tick();
    await settle();
    const copies = chain.transactions.filter((transaction) => transaction.outputs[0]!.memo === receipt.memo);
    expect(copies).toHaveLength(1);
    expect((await supplier.detail()).seals[0]).toMatchObject({ progress: 'recorded', confirmations: 1 });
  });

  it('keeps trying after a network error, with longer and longer pauses', async () => {
    const payer = server.payer as FakePayer;
    const supplier = await join_(await openRound(180));
    payer.broken = new Error('connection lost');
    await bid(supplier);
    for (let minute = 0; minute < 40; minute += 1) {
      await server.tick();
      chain.pass(60);
    }
    expect((await supplier.detail()).seals[0]).toMatchObject({
      progress: 'queued',
      problem: expect.stringContaining('keep trying'),
    });
    // Nobody has to wait for the relay: the same record can be paid from any wallet.
    expect((await supplier.detail()).seals[0]!.payment!.uri).toMatch(/^zcash:utest1/);
    payer.broken = null;
    chain.pass(300);
    await settle();
    expect((await supplier.detail()).seals[0]).toMatchObject({ progress: 'recorded', problem: null, payment: null });
  });

  it('offers the payment link when a record waits too long', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    // All coins are in change that is not in a block yet.
    (server.payer as FakePayer).balance = async () => ({ spendable: 0n, pending: 800_000n, total: 800_000n });
    await bid(supplier);
    await settle();
    expect((await supplier.detail()).seals[0]).toMatchObject({ progress: 'queued', problem: null, payment: null });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2 * 60_000);
    const [seal] = (await supplier.detail()).seals;
    vi.restoreAllMocks();
    expect(seal).toMatchObject({
      progress: 'queued',
      problem: expect.stringContaining('has not sent this record yet'),
    });
    expect(seal!.payment!.uri).toMatch(/^zcash:utest1/);
  });

  it.each([
    [
      'the wallet is empty',
      (wallet: FakePayer) => {
        wallet.notes = 0;
      },
    ],
    [
      'the network is gone',
      (wallet: FakePayer) => {
        wallet.sync = async () => {
          throw new Error('offline');
        };
      },
    ],
  ])('tells the supplier that a record missed the deadline when %s', async (_, disturb) => {
    const id = await openRound();
    const supplier = await join_(id);
    disturb(server.payer as FakePayer);
    await bid(supplier);
    await close();
    expect((await supplier.detail()).seals[0]).toMatchObject({
      progress: 'failed',
      problem: expect.stringContaining('deadline passed'),
    });
  });

  it('gives up when the deadline has passed', async () => {
    const payer = server.payer as FakePayer;
    const supplier = await join_(await openRound(30));
    payer.broken = new Error('connection lost');
    await bid(supplier);
    await server.tick();
    chain.pass(31 * 60);
    payer.broken = null;
    await server.tick();
    expect(payer.sent).toBe(1);
    expect((await supplier.detail()).seals[0]).toMatchObject({
      progress: 'failed',
      problem: expect.stringContaining('deadline'),
    });
  });

  it('watches a round again when the network failed at the moment of sealing', async () => {
    const reader = chain.reader;
    let failures = 1;
    chain.reader = () => {
      const inner = reader.call(chain);
      const watch: typeof inner.watch = async (account) => {
        if (account.key.startsWith('round:') && failures > 0) {
          failures -= 1;
          throw new Error('connection lost');
        }
        return inner.watch(account);
      };
      return { ...inner, watch };
    };
    server.stop();
    server = await startServer({ chain });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    const id = await openRound();
    await settle();
    expect(failures).toBe(0);
    expect((await buyer.round(id)).seal.progress).toBe('recorded');
  });

  it('continues an interrupted record after a restart without a second verdict', async () => {
    const id = await openRound();
    const supplier = await join_(id);
    const { receipt, files } = await bid(supplier);
    await server.tick();
    server.store.updateSeal(receipt.memo, { state: 'sending' });
    server.stop();
    server = await startServer({ chain, database });
    chain.pass(25);
    await server.tick();
    await settle();
    const report = await verifyOnline(
      server.api,
      receipt,
      files.map((file) => file.entry),
    );
    expect(report.subject.history).toHaveLength(1);
    expect(report.evidence.height).not.toBeNull();
  });

  it('stops paying for others when the daily limit is reached', async () => {
    server.stop();
    server = await startServer({ chain, database, dailyRecords: 1 });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    const id = await openRound();
    const supplier = await join_(id);
    await expect(bid(supplier)).rejects.toMatchObject({ code: 'relay-unavailable' });
    expect((await server.api.status()).relay).toEqual({ available: false });
  });

  it('offers payment from an own wallet when the relay is off', async () => {
    server.stop();
    server = await startServer({ chain, database, payer: null });
    buyer = new Buyer(server.api, testSecret(1), ORIGIN);
    const input = {
      title: TITLE,
      buyerName: 'Openwissel Foundation',
      deadline: chain.time + 3_600,
      files: [await requirements()],
    };
    await expect(buyer.createRound({ ...input, method: 'relay' })).rejects.toMatchObject({ code: 'relay-unavailable' });
    const id = await buyer.createRound({ ...input, method: 'wallet' });
    const waiting = await buyer.round(id);
    expect(waiting.seal).toMatchObject({ progress: 'waiting', payment: { zatoshis: 10_000 } });
    expect(waiting.seal.payment!.uri).toMatch(/^zcash:utest1[a-z0-9]+\?amount=0\.0001&memo=[A-Za-z0-9_-]+$/);
    // Any Zcash wallet can now pay that link.
    chain.broadcast([{ to: waiting.seal.payment!.address, amount: 10_000n, memo: waiting.seal.memo }]);
    chain.pass(25);
    await server.tick();
    expect((await buyer.round(id)).seal).toMatchObject({ progress: 'recorded', payment: null });
  });
});

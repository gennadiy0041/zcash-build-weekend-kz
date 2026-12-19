import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Api } from '../src/client/api.ts';
import { Buyer } from '../src/client/buyer.ts';
import { readFile } from '../src/client/files.ts';
import type { LocalFile } from '../src/client/files.ts';
import { Supplier } from '../src/client/supplier.ts';
import { newSecret } from '../src/protocol/keys.ts';
import type { BidReceipt } from '../src/protocol/receipt.ts';
import { SETTLED_CONFIRMATIONS } from '../src/protocol/records.ts';
import { readRound } from '../src/server/chain/audit.ts';
import { SpendingWallet } from '../src/server/chain/spending-wallet.ts';
import { connect } from '../src/server/chain/wallets.ts';
import { loadConfig } from '../src/server/config.ts';
import { Keystore } from '../src/server/keystore.ts';

/**
 * Records the public sample round of the demonstration. It plays the buyer and five suppliers
 * through the same client code as the web application, against a running server and the real
 * Zcash testnet, and saves their receipts to `demo/round`. Nothing in that folder is written by
 * hand, and no record is simulated.
 *
 *   npm run wallet -- customer create      a wallet that pays for the round and for the late bid
 *   npx tsx demo/record-round.ts
 *
 * It takes about 35 minutes, because the late bid has to wait until the round is over. After an
 * interruption, `--finish` sends the late bid if it is still missing and saves the receipts.
 */
const TITLE = 'Security review and maintenance of the libfarthing payments library';
const BUYER = 'Openwissel Foundation';
const OPEN_MINUTES = 22;
const LATE_BY_MINUTES = 6;
const REQUIREMENTS = 'documents/original/requirements.pdf';

type Plan = { minute: number; file: string; receipt: string; method: 'relay' | 'wallet' };

/** Who does what, in minutes after the requirements were sealed. */
const SUPPLIERS: { name: string; plans: Plan[] }[] = [
  {
    name: 'Pewter Latch Security',
    plans: [{ minute: 2, file: 'documents/original/proposal.pdf', receipt: 'quote-receipt.json', method: 'relay' }],
  },
  {
    name: 'Ninth Meadow Cooperative',
    plans: [
      {
        minute: 4,
        file: 'documents/others/ninth-meadow-cooperative/first/proposal.pdf',
        receipt: 'ninth-meadow-first-receipt.json',
        method: 'relay',
      },
      {
        minute: 12,
        file: 'documents/others/ninth-meadow-cooperative/final/proposal.pdf',
        receipt: 'ninth-meadow-final-receipt.json',
        method: 'relay',
      },
    ],
  },
  {
    name: 'Stilling Well Labs',
    plans: [
      {
        minute: 8,
        file: 'documents/others/stilling-well-labs/proposal.pdf',
        receipt: 'stilling-well-receipt.json',
        method: 'relay',
      },
    ],
  },
  {
    name: 'Brass Plummet Engineering',
    // Signed before the deadline, but paid from an own wallet after it.
    plans: [
      {
        minute: 15,
        file: 'documents/others/brass-plummet-engineering/proposal.pdf',
        receipt: 'brass-plummet-receipt.json',
        method: 'wallet',
      },
    ],
  },
  { name: 'Linseed Row Audits', plans: [] },
];

/** Everything that is needed to continue later. It contains secrets, so it stays in the data directory. */
type State = {
  id: string;
  buyer: string;
  suppliers: { name: string; invitation: string; own: string; bids: { plan: Plan; receipt: BidReceipt }[] }[];
};

const folder = import.meta.dirname;
const config = loadConfig();
const keystore = new Keystore(config.dataDir);
const statePath = join(config.dataDir, 'demo-state.json');
const api = new Api(`http://127.0.0.1:${config.port}`);
const started = Date.now();
const say = (text: string) => console.log(`${((Date.now() - started) / 60_000).toFixed(1).padStart(5)} min  ${text}`);
const saveState = (state: State) => writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });

const sample = (path: string): Promise<LocalFile> =>
  readFile({ name: basename(path), arrayBuffer: async () => new Uint8Array(readFileSync(join(folder, path))).buffer });

/** Repeats a question until there is an answer. A short interruption of the network is not a no. */
async function until<T>(ask: () => Promise<T | null | false>, everySeconds = 5): Promise<T> {
  let reported = '';
  for (;;) {
    const answer = await ask().catch((error: unknown) => {
      const problem = String(error);
      if (problem !== reported) say(`trying again after: ${problem}`);
      reported = problem;
      return null;
    });
    if (answer) return answer;
    await sleep(everySeconds * 1000);
  }
}

async function payFromOwnWallet(payment: { address: string; zatoshis: number }, memo?: string): Promise<string> {
  const wallet = await SpendingWallet.open(
    await connect(config.lightwalletdUrl, config.network),
    await keystore.readWallet('customer'),
  );
  const output = { to: payment.address, amount: BigInt(payment.zatoshis), ...(memo ? { memo } : {}) };
  const idempotencyKey = createHash('sha256')
    .update(`${payment.address}/${memo ?? ''}`)
    .digest('hex');
  try {
    return await until(async () => {
      await wallet.sync();
      const { spendable } = await wallet.balance();
      return spendable > output.amount + 10_000n && wallet.send([output], idempotencyKey);
    }, 20);
  } finally {
    await wallet.close();
  }
}

/** Five suppliers are more than the free round allows, so this round is paid for like any other. */
async function payForRound(buyer: Buyer): Promise<string> {
  const order = await api.createOrder(buyer.token, 'round');
  say(`paying ${order.zatoshis} zatoshis for the round, transaction ${await payFromOwnWallet(order)}`);
  await until(async () => (await api.order(buyer.token, order.id)).status === 'paid');
  return order.id;
}

async function record(): Promise<State> {
  await until(async () => {
    const { chain, relay } = await api.status();
    return chain.state === 'ready' && relay.available;
  });

  const secret = newSecret();
  const buyer = new Buyer(api, secret, config.publicUrl);
  const orderId = (await api.status()).billing.enabled ? await payForRound(buyer) : null;

  const deadline = Math.ceil(Date.now() / 60_000 + OPEN_MINUTES) * 60;
  const files = [await sample(REQUIREMENTS)];
  const id = await buyer.createRound({ title: TITLE, buyerName: BUYER, deadline, files, method: 'relay', orderId });
  const state: State = { id, buyer: secret, suppliers: [] };
  for (const { name } of SUPPLIERS) {
    const { link } = await buyer.invite(id, name);
    state.suppliers.push({ name, invitation: link.split('#')[1]!, own: newSecret(), bids: [] });
  }
  saveState(state);
  await until(async () => (await buyer.round(id)).seal.progress === 'recorded');
  const sealedAt = Date.now();
  say(`requirements are in a block, deadline ${new Date(deadline * 1000).toISOString()}`);

  const participants = state.suppliers.map((own) => ({ own, supplier: new Supplier(api, own.invitation, own.own) }));
  for (const { supplier } of participants) await supplier.accept();
  const schedule = participants
    .flatMap(({ own, supplier }, index) => SUPPLIERS[index]!.plans.map((plan) => ({ own, supplier, plan })))
    .sort((a, b) => a.plan.minute - b.plan.minute);
  for (const { own, supplier, plan } of schedule) {
    await sleep(Math.max(0, sealedAt + plan.minute * 60_000 - Date.now()));
    const { opening, genuine } = await supplier.open();
    if (!genuine) throw new Error('The requirements do not match their seal');
    const proposal = [await sample(plan.file)];
    const version = supplier.nextVersion(await supplier.detail());
    const receipt = supplier.prepareBid({ name: own.name, files: proposal, round: opening, version });
    own.bids.push({ plan, receipt });
    saveState(state);
    await supplier.sealBid(receipt, proposal, { method: plan.method, automatic: plan.method === 'relay' });
    say(`${own.name} sealed a bid (${plan.method})`);
  }
  return state;
}

/** Pays for the records that a supplier sends from an own wallet, some time after the deadline. */
async function sendLateRecords(state: State): Promise<void> {
  for (const { name, invitation, own, bids } of state.suppliers) {
    for (const { receipt } of bids.filter(({ plan }) => plan.method === 'wallet')) {
      await sleep(Math.max(0, (receipt.round.manifest.deadline + LATE_BY_MINUTES * 60) * 1000 - Date.now()));
      const { seals } = await new Supplier(api, invitation, own).detail();
      const payment = seals.find((seal) => seal.memo === receipt.memo)?.payment;
      if (payment) say(`${name} sends the late record, transaction ${await payFromOwnWallet(payment, receipt.memo)}`);
    }
  }
}

/** Waits until every record is settled and the round is closed, then writes the public files. */
async function finish(state: State): Promise<void> {
  const target = join(folder, 'round');
  mkdirSync(target, { recursive: true });
  const save = (name: string, value: unknown) =>
    writeFileSync(join(target, name), `${JSON.stringify(value, null, 2)}\n`);

  let lastRecord = 0;
  for (const { invitation, own, bids } of state.suppliers) {
    const supplier = new Supplier(api, invitation, own);
    for (const { plan, receipt } of bids) {
      const { seal, roundSeal, auditKey } = await until(async () => {
        const { seals, roundSeal, auditKey } = await supplier.detail();
        const seal = seals.find((candidate) => candidate.memo === receipt.memo);
        const settled = seal && seal.confirmations >= SETTLED_CONFIRMATIONS && seal.delivery && auditKey;
        return settled ? { seal, roundSeal, auditKey } : null;
      }, 15);
      lastRecord = Math.max(lastRecord, seal.height!);
      save(plan.receipt, {
        ...receipt,
        roundSeal: { memo: roundSeal.memo, delivery: roundSeal.delivery },
        delivery: seal.delivery,
        auditKey,
      });
      say(`${plan.receipt} saved, block ${seal.height}`);
    }
  }
  const buyer = new Buyer(api, state.buyer, config.publicUrl);
  const round = await until(async () => {
    const detail = await buyer.round(state.id);
    return detail.settled && detail;
  }, 15);
  const receipt = await buyer.completeReceipt(round);
  save('round-receipt.json', receipt);

  const lastBlock = lastRecord + SETTLED_CONFIRMATIONS;
  const evidence = await until(async () => {
    const light = await connect(config.lightwalletdUrl, config.network);
    return readRound(light, receipt.auditKey!, receipt.opening.manifest, lastBlock);
  }, 15);
  save('evidence.json', { ...evidence, source: 'snapshot' });
  save('index.json', {
    format: 'qalyp-proof-demo/1',
    lastBlock,
    round: { receipt: 'round-receipt.json', files: [REQUIREMENTS] },
    suppliers: state.suppliers.map(({ name, bids }) => ({
      name,
      bids: bids.map(({ plan }) => ({ receipt: plan.receipt, files: [plan.file] })),
    })),
  });
  say(`finished, the chain closed the round at block ${round.closedHeight}`);
}

const unfinished = process.argv.includes('--finish');
const state = unfinished ? (JSON.parse(readFileSync(statePath, 'utf8')) as State) : await record();
await sendLateRecords(state);
await finish(state);
process.exit(0);

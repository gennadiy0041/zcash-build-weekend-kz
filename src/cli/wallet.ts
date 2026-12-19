import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { formatZec, parseZec } from '@zcashlabs/zcash.js';
import { parsePaymentUri } from '../protocol/zip321.ts';
import { SpendingWallet } from '../server/chain/spending-wallet.ts';
import { connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';
import { Keystore } from '../server/keystore.ts';
import { explainErrors } from './explain-errors.ts';

const USAGE = `Testnet wallet

  npm run wallet -- <name> create              create a wallet, for example "customer"
  npm run wallet -- <name> status              address, balance and spendable notes
  npm run wallet -- <name> send <address> <taz> [memo]
  npm run wallet -- <name> pay "<link>"        pay a link that starts with zcash:
  npm run wallet -- <name> split <notes> <taz> split funds so several payments can run in a row

The server pays for sponsored records from the wallet named "relay".`;

explainErrors();
const [name, command, ...args] = process.argv.slice(2);
if (!name || !command || !['create', 'status', 'send', 'pay', 'split'].includes(command)) {
  console.log(USAGE);
  process.exit(name ? 2 : 0);
}

const config = loadConfig();
const keystore = new Keystore(config.dataDir);
if (command !== 'create' && !keystore.hasWallet(name)) {
  throw new Error(`There is no wallet called ${name}. Create it with: npm run wallet -- ${name} create`);
}
const light = await connect(config.lightwalletdUrl, config.network);

if (command === 'create') {
  const { height } = await light.getTip();
  await keystore.createWallet(name, {
    network: config.network,
    phrase: generateMnemonic(wordlist, 256),
    birthday: Math.max(0, height - 20),
    createdAt: new Date().toISOString(),
  });
}

const wallet = await SpendingWallet.open(light, await keystore.readWallet(name));
try {
  await wallet.sync();
  if (command === 'create' || command === 'status') {
    const balance = await wallet.balance();
    console.log(`Address     ${await wallet.address()}`);
    console.log(`Spendable   ${formatZec(balance.spendable)} TAZ in ${await wallet.spendableNotes()} notes`);
    console.log(`Pending     ${formatZec(balance.pending)} TAZ`);
  } else if (command === 'send' || command === 'pay') {
    const [to, taz, memo] = args;
    if (!to || (command === 'send' && !taz)) throw new Error(USAGE);
    const payment =
      command === 'pay' ? parsePaymentUri(to) : { address: to, amount: parseZec(taz!), ...(memo ? { memo } : {}) };
    const { address, ...rest } = payment;
    const started = Date.now();
    const txid = await wallet.send([{ to: address, ...rest }], randomUUID());
    console.log(`Broadcast   ${txid}`);
    console.log(`Proved and sent ${formatZec(payment.amount)} TAZ in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } else if (command === 'split') {
    const [notes, amount] = args;
    const count = Number(notes);
    if (!Number.isInteger(count) || count < 2 || count > 12 || !amount) throw new Error(USAGE);
    const to = await wallet.address();
    const txid = await wallet.send(
      Array.from({ length: count }, () => ({ to, amount: parseZec(amount) })),
      randomUUID(),
    );
    console.log(`Broadcast   ${txid}`);
  }
  await sleep(0);
} finally {
  await wallet.close();
}
process.exit(0);

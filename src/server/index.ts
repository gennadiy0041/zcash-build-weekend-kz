import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { assistantOff, OverpayAssistant, Reviews } from './assistant.ts';
import { Billing } from './billing.ts';
import { readRound } from './chain/audit.ts';
import { ZcashReader } from './chain/reader.ts';
import type { ChainReader } from './chain/reader.ts';
import { SpendingWallet } from './chain/spending-wallet.ts';
import { assertExpectedChain, connect } from './chain/wallets.ts';
import { loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { Demo } from './demo.ts';
import { Keystore } from './keystore.ts';
import { lazily } from './lazily.ts';
import { consoleLogger as log } from './logger.ts';
import { BILLING_ACCOUNT, Monitor } from './monitor.ts';
import { ExchangeRates } from './rates.ts';
import { Relay } from './relay.ts';
import type { Payer } from './relay.ts';
import { Rounds } from './rounds.ts';
import { Store } from './store.ts';

const config = readConfig();
const keystore = new Keystore(config.dataDir);

if (!keystore.hasRegistry()) {
  console.error('This installation has no viewing keys yet. Run:\n\n  npm run setup\n');
  process.exit(1);
}

const registry = await keystore.readRegistry();
const store = new Store(join(config.dataDir, 'qalyp.db'));
// Nothing here waits for the network. While it is down, the pages and the saved sample round work,
// and everything else follows as soon as the light wallet server answers.
const light = await connect(config.lightwalletdUrl, config.network);
const reader = lazily<ChainReader>(async () => {
  await assertExpectedChain(light);
  return ZcashReader.open(light);
});
const monitor = new Monitor({ reader, store, log });
const billing = new Billing({ enabled: config.billing, store, monitor, rates: new ExchangeRates({ log }), log });
const payer = keystore.hasWallet('relay')
  ? lazily<Payer>(async () => SpendingWallet.open(light, await keystore.readWallet('relay')))
  : null;
const relay = new Relay({ payer, dailyRecords: config.relayDailyRecords, store, monitor, log });
const rounds = new Rounds({ store, monitor, relay, reader, registry, ledger: keystore.openLedger(), billing });
const assistant = config.overpay ? new OverpayAssistant(config.overpay) : assistantOff;
const reviews = new Reviews({
  store,
  assistant,
  log,
  ...(config.overpay ? { perDay: config.overpay.dailyReviews } : {}),
});

if (config.billing) {
  monitor.follow({ key: BILLING_ACCOUNT, viewingKey: registry.billing, fromHeight: registry.birthday });
}
rounds.resume();
monitor.onRead(() => billing.onRead());
monitor.onRead(() => rounds.onRead());
monitor.onRead(() => void relay.work());
monitor.start();
reviews.forgetOld();
setInterval(() => reviews.forgetOld(), 10 * 60 * 1000).unref();

const repository = resolve(import.meta.dirname, '../..');
const samples = join(repository, 'demo');
const demo = openDemo();
void demo?.refresh();

const built = join(repository, 'dist/web');
const webRoot = existsSync(join(built, 'index.html')) ? relative(process.cwd(), built) : null;
const samplesRoot = demo ? relative(process.cwd(), samples) : null;
const app = createApp({
  store,
  monitor,
  relay,
  rounds,
  billing,
  reviews,
  assistant,
  reader,
  demo,
  log,
  webRoot,
  samplesRoot,
  clientAddressHeader: config.clientAddressHeader,
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
  log.info(`Qalyp Proof is ready at ${config.publicUrl}`);
  if (!webRoot) log.info('The web application is not built. Use "npm start", or "npm run dev" for development.');
  if (!config.overpay) log.info('OVERPAY_TOKEN is not set, so the requirements review is switched off.');
  if (keystore.hasRegistrySeed()) {
    log.warn(
      `Move ${keystore.registrySeedPath} to a place that is not connected to this server. It can spend, and nothing here needs it`,
    );
  }
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${config.port} is in use. Stop the other program, or set PORT to another number.`);
  process.exit(1);
});

/** A wrong setting gets an explanation, and not a stack trace. */
function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

/** The sample round is an extra. Damaged files in its folder must not stop the server. */
function openDemo(): Demo | null {
  try {
    return Demo.open(samples, { read: (...round) => readRound(light, ...round), log });
  } catch (error) {
    log.warn('The sample round in demo/round cannot be read, so the demonstration is switched off', error);
    return null;
  }
}

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close();
  await monitor.stop();
  await relay.stop();
  await reader.close();
  store.close();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

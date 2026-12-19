import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { assistantOff, OverpayAssistant, Reviews } from './assistant.ts';
import { Billing } from './billing.ts';
import { readRound } from './chain/audit.ts';
import { ZcashReader } from './chain/reader.ts';
import { SpendingWallet } from './chain/spending-wallet.ts';
import { assertExpectedChain, connect } from './chain/wallets.ts';
import { loadConfig } from './config.ts';
import { Demo } from './demo.ts';
import { Keystore } from './keystore.ts';
import { consoleLogger as log } from './logger.ts';
import { BILLING_ACCOUNT, Monitor } from './monitor.ts';
import { ExchangeRates } from './rates.ts';
import { Relay } from './relay.ts';
import { Rounds } from './rounds.ts';
import { Store } from './store.ts';

const config = loadConfig();
const keystore = new Keystore(config.dataDir);

if (!keystore.hasRegistry()) {
  console.error('This installation has no viewing keys yet. Run:\n\n  npm run setup\n');
  process.exit(1);
}

const registry = await keystore.readRegistry();
const light = await connect(config.lightwalletdUrl, config.network);
await assertExpectedChain(light);

const store = new Store(join(config.dataDir, 'qalyp.db'));
const reader = await ZcashReader.open(light);
const monitor = new Monitor({ reader, store, log });
const billing = new Billing({ enabled: config.billing, store, monitor, rates: new ExchangeRates({ log }), log });
const payer = keystore.hasWallet('relay')
  ? await SpendingWallet.open(light, await keystore.readWallet('relay'))
  : null;
const relay = new Relay({ payer, dailyRecords: config.relayDailyRecords, store, monitor, log });
const rounds = new Rounds({ store, monitor, relay, reader, registry, billing, log });
const assistant = config.overpay ? new OverpayAssistant(config.overpay) : assistantOff;
const reviews = new Reviews({ store, assistant, log });

if (config.billing) {
  await monitor.watch({ key: BILLING_ACCOUNT, viewingKey: registry.billing, fromHeight: registry.birthday });
}
await rounds.resume();
monitor.onRead(() => billing.onRead());
monitor.onRead(() => rounds.onRead());
monitor.onRead(() => void relay.work());
monitor.start();

const repository = resolve(import.meta.dirname, '../..');
const samples = join(repository, 'demo');
const demo = Demo.open(samples, { read: (auditKey, lastBlock) => readRound(light, auditKey, lastBlock), log });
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
  trustProxy: config.trustProxy,
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
  log.info(`Qalyp Proof is ready at ${config.publicUrl}`);
  if (!webRoot) log.info('The web application is not built. Use "npm start", or "npm run dev" for development.');
  if (!config.overpay) log.info('OVERPAY_TOKEN is not set, so the requirements review is switched off.');
});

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

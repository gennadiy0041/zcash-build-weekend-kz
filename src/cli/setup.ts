import { parseArgs } from 'node:util';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { SpendingWallet } from '../server/chain/spending-wallet.ts';
import { connect, deriveViewingKeys } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';
import { Keystore } from '../server/keystore.ts';
import type { SeedFile } from '../server/keystore.ts';
import { explainErrors } from './explain-errors.ts';

/**
 * Creates the keys of an installation. Existing ones are never replaced.
 *
 *   npm run setup                     keys for 128 rounds, and the relay wallet
 *   npm run setup -- --rounds 512     more rounds later. Needs the registry seed again
 */
explainErrors();
const { values } = parseArgs({ options: { rounds: { type: 'string' } } });

const config = loadConfig();
const keystore = new Keystore(config.dataDir);
const light = await connect(config.lightwalletdUrl, config.network);
console.log(`Data directory  ${config.dataDir}`);

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

/** A new wallet starts at the current block. A few blocks of margin survive a short reorganisation. */
async function newSeed(): Promise<SeedFile> {
  const tip = await light.getTip().catch(() => null);
  if (!tip) stop(`New keys need a connection to Zcash testnet, and ${config.lightwalletdUrl} does not answer.`);
  const { height } = tip;
  const phrase = generateMnemonic(wordlist, 256);
  return { network: config.network, phrase, birthday: Math.max(0, height - 20), createdAt: new Date().toISOString() };
}

const BILLING_ACCOUNT = 0;
const existing = keystore.hasRegistry() ? await keystore.readRegistry() : null;
const last = Math.max(0, ...(existing?.rounds.map(({ index }) => index) ?? []));
const wanted = values.rounds === undefined ? last || 128 : Number(values.rounds);
if (!Number.isInteger(wanted) || wanted < 1 || wanted > 10_000) stop('--rounds must be a number from 1 to 10000.');
if (existing && last >= wanted) {
  console.log(`Registry        exists, with keys for ${last} rounds`);
} else if (existing && !keystore.hasRegistrySeed()) {
  stop(`More rounds need the seed of the registry. Put it back first: ${keystore.registrySeedPath}`);
} else {
  // The spending seed stays in its own file. The server gets viewing keys only.
  if (!keystore.hasRegistrySeed()) await keystore.createRegistrySeed(await newSeed());
  const seed = await keystore.readRegistrySeed();
  const indices = [BILLING_ACCOUNT, ...Array.from({ length: wanted - last }, (_, position) => last + 1 + position)];
  console.log(`Registry        deriving ${indices.length} viewing keys offline ...`);
  const [billing, ...keys] = await deriveViewingKeys(light.network, seed.phrase, indices);
  if (existing && existing.billing !== billing) stop('This seed does not belong to the registry.');
  await keystore.writeRegistry({
    network: config.network,
    birthday: seed.birthday,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    billing: billing!,
    rounds: [...(existing?.rounds ?? []), ...keys.map((ufvk, position) => ({ index: last + 1 + position, ufvk }))],
  });
  console.log(`Registry        has keys for ${wanted} rounds. The server holds viewing keys only.`);
}

if (!keystore.hasWallet('relay')) await keystore.createWallet('relay', await newSeed());
try {
  const relay = await SpendingWallet.open(light, await keystore.readWallet('relay'));
  await relay.sync();
  const { total } = await relay.balance();
  console.log(`Relay wallet    ${Number(total) / 1e8} TAZ`);
  console.log(`Relay address   ${await relay.address()}\n`);
  if (total === 0n) {
    console.log('Fund the relay with free test coins to enable sponsored records:');
    console.log('  https://faucet.testnet.valargroup.dev\n');
  }
  await relay.close();
} catch {
  // Keys exist, so a server can start. It reads the balance itself when the network is back.
  console.log('Relay wallet    exists, but Zcash testnet cannot be reached right now\n');
}
if (keystore.hasRegistrySeed()) {
  console.log('The registry spending seed is not needed by the server. Move it offline:');
  console.log(`  ${keystore.registrySeedPath}`);
}
process.exit(0);

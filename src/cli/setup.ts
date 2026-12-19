import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { SpendingWallet } from '../server/chain/spending-wallet.ts';
import { connect, deriveViewingKeys } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';
import { Keystore } from '../server/keystore.ts';

/** Accounts derived in advance. Each round uses one, so each round has its own viewing key. */
const ROUND_ACCOUNTS = 128;
const BILLING_ACCOUNT = 0;

const config = loadConfig();
const keystore = new Keystore(config.dataDir);
const light = await connect(config.lightwalletdUrl, config.network);
const tip = await light.getTip();
// A few blocks of margin, so a short reorganisation cannot move a record before the birthday.
const birthday = Math.max(0, tip.height - 20);
const createdAt = new Date().toISOString();
const newSeed = () => ({
  network: config.network,
  phrase: generateMnemonic(wordlist, 256),
  birthday,
  createdAt,
});

console.log(`Data directory  ${config.dataDir}`);
console.log(`Zcash testnet   block ${tip.height} via ${config.lightwalletdUrl}\n`);

if (keystore.hasRegistry()) {
  const { rounds } = await keystore.readRegistry();
  console.log(`Registry        exists, ${rounds.length} round accounts`);
} else {
  if (!keystore.hasRegistrySeed()) await keystore.createRegistrySeed(newSeed());
  const seed = await keystore.readRegistrySeed();
  const indices = Array.from({ length: ROUND_ACCOUNTS + 1 }, (_, index) => index);
  console.log(`Registry        deriving ${indices.length} viewing keys offline ...`);
  const keys = await deriveViewingKeys(light.network, seed.phrase, indices);
  await keystore.writeRegistry({
    network: config.network,
    birthday: seed.birthday,
    createdAt,
    billing: keys[BILLING_ACCOUNT]!,
    rounds: indices.slice(1).map((index) => ({ index, ufvk: keys[index]! })),
  });
  console.log(`Registry        created. The server holds viewing keys only.`);
}

if (!keystore.hasWallet('relay')) await keystore.createWallet('relay', newSeed());
const relay = await SpendingWallet.open(light, await keystore.readWallet('relay'));
try {
  await relay.sync();
  const { total } = await relay.balance();
  console.log(`Relay wallet    ${Number(total) / 1e8} TAZ`);
  console.log(`Relay address   ${await relay.address()}\n`);
  if (total === 0n) {
    console.log('Fund the relay with free test coins to enable sponsored records:');
    console.log('  https://faucet.testnet.valargroup.dev\n');
  }
} finally {
  await relay.close();
}
if (keystore.hasRegistrySeed()) {
  console.log('The registry spending seed is not needed by the server. Move it offline:');
  console.log(`  ${keystore.registrySeedPath}`);
}
process.exit(0);

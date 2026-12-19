import {
  accountFromViewingKey,
  accountIndex,
  addresses,
  createLightClient,
  createWalletClient,
  defineNetwork,
  diversifierIndex,
  resolveBirthday,
  viewing,
} from '@zcashlabs/zcash.js';
import type {
  AccountDescriptor,
  Birthday,
  LightClient,
  Network,
  TransactionPolicy,
  WalletClient,
} from '@zcashlabs/zcash.js';
import { lightwalletdTransport } from './lightwalletd-compat.ts';

export type ZcashNetwork = 'testnet' | 'mainnet';

/** Confirmations before a note may be spent or a record is treated as settled. */
const CONFIRMATIONS = { trusted: 3, untrusted: 3, allowZeroConfirmationShielding: false } as const;

const OBSERVATION = { pollIntervalMs: 5_000, maxBufferedUpdates: 16 } as const;

/** Ironwood notes only: every input, output and change note stays shielded. */
const SHIELDED_ONLY: TransactionPolicy = {
  spendPools: ['ironwood'],
  transparent: 'disallow',
  changePool: 'ironwood',
  feeRule: 'zip317-standard',
  confirmations: CONFIRMATIONS,
  // The default of librustzcash wallets (ZIP 203), so the relay does not stand out.
  expiry: { kind: 'offset', blocks: 120 },
  lockExpiryBlocks: 20,
  shieldingThreshold: 10_000n,
  freshness: { mode: 'require-synced', maxLagBlocks: 2 },
};

/** An address that can only receive in the Ironwood pool. */
export const SHIELDED_ADDRESS = {
  format: 'unified',
  transparent: 'omit',
  sapling: 'omit',
  ironwood: 'require',
} as const;

export async function connect(url: string, network: ZcashNetwork): Promise<LightClient> {
  const definition = await defineNetwork(network);
  return createLightClient({ network: definition, transport: lightwalletdTransport(url) });
}

/**
 * A block every correct testnet server agrees on: the activation of network upgrade NU8. Some
 * servers followed another branch around that upgrade, and records there would be worthless.
 */
const CHECKPOINT = {
  height: 4_726_000,
  hash: '0000192b58c1243a6fc53a41732593296ceee18de4923a0c354697acbad04b6d',
};

class WrongTestnetBranch extends Error {
  override readonly name = 'WrongTestnetBranch';

  constructor() {
    super('This server follows a different testnet branch. Set LIGHTWALLETD_URL to another server.');
  }
}

export async function assertExpectedChain(light: LightClient): Promise<void> {
  for await (const block of light.streamCompactBlocks({
    fromHeight: CHECKPOINT.height,
    toHeight: CHECKPOINT.height,
  })) {
    if (block.point.hash === CHECKPOINT.hash) return;
  }
  throw new WrongTestnetBranch();
}

/** A wallet that can scan and decrypt, and has no route to create or broadcast a transaction. */
export function openWatchOnlyWallet(light: LightClient): Promise<WalletClient> {
  return createWalletClient({
    network: light.network,
    light,
    storage: { kind: 'memory' },
    confirmations: CONFIRMATIONS,
    observation: OBSERVATION,
    recovery: { mode: 'offline' },
  });
}

/** A wallet that can pay. Used only by the relay and by the command line test wallet. */
export function openSpendingWallet(light: LightClient): Promise<WalletClient> {
  return createWalletClient({
    network: light.network,
    light,
    broadcaster: light,
    storage: { kind: 'memory' },
    confirmations: CONFIRMATIONS,
    transactionPolicy: SHIELDED_ONLY,
    observation: OBSERVATION,
    recovery: { mode: 'offline' },
  });
}

/** Address number 0 of an account. Anyone with the viewing key derives the same address. */
export async function firstAddress(account: AccountDescriptor): Promise<string> {
  const { address } = await addresses.derive({
    account,
    index: diversifierIndex(0n),
    request: SHIELDED_ADDRESS,
  });
  return address;
}

/** The record address that belongs to a viewing key. */
export async function addressOfViewingKey(network: Network, ufvk: string): Promise<string> {
  const account = await accountFromViewingKey({
    network,
    format: 'ufvk',
    encoded: ufvk,
    enabledPools: ['ironwood'],
  });
  try {
    return await firstAddress(account);
  } finally {
    await account.viewing.dispose();
  }
}

export function birthdayAt(light: LightClient, firstScanHeight: number): Promise<Birthday> {
  return resolveBirthday({ light, firstScanHeight });
}

/**
 * Derives the unified full viewing keys of ZIP 32 accounts from a recovery phrase.
 * Runs offline in memory. A viewing key can read an account's records and can never spend.
 */
export async function deriveViewingKeys(
  network: Network,
  phrase: string,
  indices: readonly number[],
): Promise<string[]> {
  const wallet = await createWalletClient({
    network,
    storage: { kind: 'memory' },
    confirmations: CONFIRMATIONS,
    observation: OBSERVATION,
    recovery: { mode: 'offline' },
  });
  const mnemonic = new TextEncoder().encode(phrase);
  const keys: string[] = [];
  try {
    for (const index of indices) {
      const { signer } = await wallet.accounts.import({
        mnemonic,
        accountIndex: accountIndex(index),
        birthday: 'fullScan',
      });
      try {
        const account = await signer.getAccount({
          network,
          selector: { kind: 'derived', accountIndex: accountIndex(index) },
        });
        try {
          keys.push(
            await viewing.export({
              account,
              format: 'ufvk',
              acknowledge: 'discloses-viewing-authority',
            }),
          );
        } finally {
          await account.viewing.dispose();
        }
      } finally {
        await signer.dispose();
      }
    }
    return keys;
  } finally {
    mnemonic.fill(0);
    await wallet.close();
  }
}

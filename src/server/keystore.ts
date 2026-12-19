import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/**
 * Key files of one installation.
 *
 *   offline/registry-seed.json   spending authority of every round address. Not needed by the
 *                                server: move it to offline storage after setup.
 *   registry.json                viewing keys only. The server reads records with it.
 *   used-accounts.json           numbers of the accounts of all published rounds.
 *   wallets/<name>.json          small hot wallets: `relay` pays for sponsored records.
 */
const seedFile = z.object({
  network: z.literal('testnet'),
  phrase: z.string().min(1),
  birthday: z.number().int().nonnegative(),
  createdAt: z.string(),
});
const registryFile = z.object({
  network: z.literal('testnet'),
  birthday: z.number().int().nonnegative(),
  createdAt: z.string(),
  billing: z.string().startsWith('uviewtest1'),
  rounds: z.array(z.object({ index: z.number().int().positive(), ufvk: z.string().startsWith('uviewtest1') })),
});

/**
 * Remembers the accounts of all published rounds. An address must never serve two rounds, because
 * the holders of the old audit key would watch the new one. It is a file of its own, so that the
 * loss of the database changes nothing.
 */
export interface AccountLedger {
  isUsed(index: number): boolean;
  markUsed(index: number): void;
}

export type SeedFile = z.infer<typeof seedFile>;
export type Registry = z.infer<typeof registryFile>;

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(await readFile(path, 'utf8')));
}

async function writePrivate(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  await rename(temporary, path);
}

export class Keystore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  get registryPath(): string {
    return join(this.directory, 'registry.json');
  }

  get registrySeedPath(): string {
    return join(this.directory, 'offline', 'registry-seed.json');
  }

  walletPath(name: string): string {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) throw new Error(`Invalid wallet name: ${name}`);
    return join(this.directory, 'wallets', `${name}.json`);
  }

  openLedger(): AccountLedger {
    const path = join(this.directory, 'used-accounts.json');
    const used = new Set(
      existsSync(path) ? z.array(z.number().int()).parse(JSON.parse(readFileSync(path, 'utf8'))) : [],
    );
    return {
      isUsed: (index) => used.has(index),
      markUsed: (index) => {
        used.add(index);
        writeFileSync(`${path}.tmp`, JSON.stringify([...used]), { mode: 0o600 });
        renameSync(`${path}.tmp`, path);
      },
    };
  }

  hasRegistry(): boolean {
    return existsSync(this.registryPath);
  }

  hasRegistrySeed(): boolean {
    return existsSync(this.registrySeedPath);
  }

  hasWallet(name: string): boolean {
    return existsSync(this.walletPath(name));
  }

  readRegistry(): Promise<Registry> {
    return readJson(this.registryPath, registryFile);
  }

  readRegistrySeed(): Promise<SeedFile> {
    return readJson(this.registrySeedPath, seedFile);
  }

  readWallet(name: string): Promise<SeedFile> {
    return readJson(this.walletPath(name), seedFile);
  }

  async writeRegistry(registry: Registry): Promise<void> {
    await writePrivate(this.registryPath, registryFile.parse(registry));
  }

  async createRegistrySeed(seed: SeedFile): Promise<void> {
    if (this.hasRegistrySeed()) throw new Error('The registry seed already exists');
    await writePrivate(this.registrySeedPath, seedFile.parse(seed));
  }

  async createWallet(name: string, seed: SeedFile): Promise<void> {
    if (this.hasWallet(name)) throw new Error(`Wallet "${name}" already exists`);
    await writePrivate(this.walletPath(name), seedFile.parse(seed));
  }
}

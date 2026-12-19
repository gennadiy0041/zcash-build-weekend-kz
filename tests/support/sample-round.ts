import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sha256Hex } from '../../src/protocol/bytes.ts';
import type { DocumentEntry } from '../../src/protocol/manifest.ts';
import { parseReceipt } from '../../src/protocol/receipt.ts';
import type { Receipt } from '../../src/protocol/receipt.ts';
import type { Evidence } from '../../src/protocol/records.ts';

/** The round that was recorded on Zcash testnet and is published in `demo/round`. */
const folder = join(import.meta.dirname, '../../demo');
const json = (path: string): unknown => JSON.parse(readFileSync(join(folder, path), 'utf8'));

export const sample = {
  index: json('round/index.json') as { lastBlock: number },
  evidence: json('round/evidence.json') as Evidence,
  receipt(name: string): Receipt {
    const parsed = parseReceipt(readFileSync(join(folder, 'round', `${name}-receipt.json`), 'utf8'));
    if ('problem' in parsed) throw new Error(`${name}: ${parsed.problem}`);
    return parsed;
  },
  bytes: (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(join(folder, 'documents', path))),
  async file(path: string): Promise<DocumentEntry> {
    const bytes = sample.bytes(path);
    return { name: basename(path), size: bytes.length, sha256: await sha256Hex(bytes) };
  },
};

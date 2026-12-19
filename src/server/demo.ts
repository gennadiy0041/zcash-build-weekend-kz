import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { parseMemo } from '../protocol/memo.ts';
import { parseReceipt } from '../protocol/receipt.ts';
import type { RoundManifest } from '../protocol/manifest.ts';
import type { BidReceipt, Receipt, RoundReceipt } from '../protocol/receipt.ts';
import { FIRST_BLOCK, readInbox, termsOf } from '../protocol/records.ts';
import type { Evidence } from '../protocol/records.ts';
import type { DemoRound, EvidenceResponse } from '../shared/api.ts';
import type { Logger } from './logger.ts';

/**
 * The public sample round in the folder `demo/`. Its records are real testnet transactions. The
 * organisations are invented, so its receipts and its read-only key are published on purpose.
 */
const indexSchema = z.strictObject({
  format: z.literal('qalyp-proof-demo/1'),
  /** Everything that matters happened up to this block. */
  lastBlock: z.number().int().positive(),
  round: z.strictObject({ receipt: z.string(), files: z.array(z.string()) }),
  suppliers: z.array(
    z.strictObject({
      name: z.string(),
      bids: z.array(z.strictObject({ receipt: z.string(), files: z.array(z.string()) })),
    }),
  ),
});

const snapshotSchema = z.strictObject({
  network: z.literal('testnet'),
  source: z.literal('snapshot'),
  scope: z.literal('inbox'),
  observedAt: z.string(),
  tipHeight: z.number().int().positive(),
  memos: z.array(
    z.strictObject({
      txid: z.string(),
      outputIndex: z.number().int(),
      height: z.number().int(),
      transactionIndex: z.number().int().nullable(),
      blockTime: z.number().int(),
      memo: z.string(),
    }),
  ),
});

type ReadRound = (auditKey: string, round: RoundManifest, lastBlock: number) => Promise<Evidence>;

export class Demo {
  readonly #round: DemoRound;
  readonly #lastBlock: number;
  readonly #read: ReadRound;
  readonly #log: Logger;
  #evidence: Evidence;
  #reading: Promise<void> | null = null;

  private constructor(round: DemoRound, lastBlock: number, read: ReadRound, log: Logger) {
    this.#round = round;
    this.#lastBlock = lastBlock;
    this.#evidence = round.evidence;
    this.#read = read;
    this.#log = log;
  }

  /** Returns `null` when the folder has no recorded round. */
  static open(folder: string, dependencies: { read: ReadRound; log: Logger }): Demo | null {
    const path = join(folder, 'round', 'index.json');
    if (!existsSync(path)) return null;
    const index = indexSchema.parse(readJson(path));
    const receipt = <K extends Receipt['kind']>(file: string, kind: K) => {
      const parsed = parseReceipt(readFileSync(join(folder, 'round', file), 'utf8'));
      if ('problem' in parsed || parsed.kind !== kind) throw new Error(`demo/round/${file} is not a ${kind} receipt`);
      return parsed as Extract<Receipt, { kind: K }>;
    };
    const round: DemoRound = {
      round: { receipt: receipt(index.round.receipt, 'round') satisfies RoundReceipt, files: index.round.files },
      suppliers: index.suppliers.map(({ name, bids }) => ({
        name,
        bids: bids.map((bid) => ({ receipt: receipt(bid.receipt, 'bid') satisfies BidReceipt, files: bid.files })),
      })),
      evidence: snapshotSchema.parse(readJson(join(folder, 'round', 'evidence.json'))),
    };
    return new Demo(round, index.lastBlock, dependencies.read, dependencies.log);
  }

  /** What the page shows. The saved evidence is used, and labelled, until Zcash has answered. */
  view(): DemoRound {
    if (this.#evidence.source === 'snapshot') void this.refresh();
    return { ...this.#round, evidence: this.#evidence };
  }

  /** Reads the round again with its public audit key. */
  refresh(): Promise<void> {
    const { auditKey, opening } = this.#round.round.receipt;
    if (!auditKey) return Promise.resolve();
    this.#reading ??= this.#read(auditKey, { ...opening.manifest, fromHeight: FIRST_BLOCK }, this.#lastBlock)
      .then((evidence) => {
        this.#evidence = evidence;
      })
      .catch((error: unknown) => this.#log.warn('The sample round cannot be read from Zcash right now', error))
      .finally(() => {
        this.#reading = null;
      });
    return this.#reading;
  }

  /** Evidence for a record of the sample round or at its address, or `null` when neither is the case. */
  evidenceFor(memo: string, recordAddress: string): EvidenceResponse | null {
    const parsed = parseMemo(memo);
    const own = parseMemo(this.#round.round.receipt.memo);
    if (!parsed.ok || !own.ok) return null;
    const { record } = parsed;
    const { manifest } = this.#round.round.receipt.opening;
    const named = (record.kind === 'round' ? record.commitment : record.round) === own.record.commitment;
    if (!named && recordAddress !== manifest.recordAddress) return null;
    const { roundRecord } = readInbox(this.#evidence, termsOf(this.#round.round.receipt.opening));
    const keys = new Set([
      manifest.buyer.signingKey,
      ...this.#round.suppliers.flatMap(({ bids }) =>
        bids.map((bid) => bid.receipt.opening.manifest.supplier.signingKey),
      ),
    ]);
    return {
      evidence: this.#evidence,
      signer: keys.has(record.key) ? 'invited' : 'not-invited',
      delivery: null,
      phase: 'closed',
      settled: roundRecord !== null,
    };
  }
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

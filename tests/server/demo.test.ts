import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIRST_BLOCK } from '../../src/protocol/records.ts';
import type { Evidence } from '../../src/protocol/records.ts';
import { Demo } from '../../src/server/demo.ts';
import { silentLogger as log } from '../../src/server/logger.ts';
import { evidence, makeBid, makeRound, onChain } from '../support/fixtures.ts';

const round = await makeRound();
const bid = await makeBid(round);
const other = await makeRound({ secret: 7, salt: 8 });
const auditKey = 'uviewtest1sample';
const recorded = evidence([onChain(round.memo), onChain(bid.memo)]);

describe('sample round', () => {
  let folder: string;

  const write = (name: string, value: unknown) => writeFile(join(folder, 'round', name), JSON.stringify(value));

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'qalyp-demo-'));
    await mkdir(join(folder, 'round'));
    await write('round-receipt.json', { ...round.receipt, auditKey });
    await write('quote-receipt.json', bid.receipt);
    await write('evidence.json', { ...recorded, source: 'snapshot' });
    await write('index.json', {
      format: 'qalyp-proof-demo/1',
      lastBlock: 4_762_010,
      round: { receipt: 'round-receipt.json', files: ['documents/original/requirements.pdf'] },
      suppliers: [
        { name: 'On time', bids: [{ receipt: 'quote-receipt.json', files: ['documents/original/proposal.pdf'] }] },
        { name: 'Never answered', bids: [] },
      ],
    });
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('is missing when nothing was recorded', () => {
    expect(Demo.open(join(folder, 'nowhere'), { read: () => Promise.reject(new Error()), log })).toBeNull();
  });

  it('shows saved evidence, labelled as such, until Zcash has been read', async () => {
    const asked: unknown[] = [];
    const read = async (...question: unknown[]): Promise<Evidence> => {
      asked.push(question);
      return recorded;
    };
    const demo = Demo.open(folder, { read, log })!;
    expect(demo.view().evidence.source).toBe('snapshot');
    await demo.refresh();
    expect(demo.view().evidence.source).toBe('live');
    expect(asked[0]).toEqual([auditKey, { ...round.opening.manifest, fromHeight: FIRST_BLOCK }, 4_762_010]);
  });

  it('keeps the saved evidence when the network does not answer', async () => {
    const demo = Demo.open(folder, { read: () => Promise.reject(new Error('offline')), log })!;
    await demo.refresh();
    expect(demo.view().evidence.source).toBe('snapshot');
  });

  it('answers for records of its own round only', async () => {
    const demo = Demo.open(folder, { read: async () => recorded, log })!;
    const address = round.opening.manifest.recordAddress;
    expect(demo.evidenceFor(bid.memo, address)).toMatchObject({ signer: 'invited', phase: 'closed' });
    const stranger = await makeBid(round, { secret: 99 });
    expect(demo.evidenceFor(stranger.memo, address)).toMatchObject({ signer: 'not-invited' });
    expect(demo.evidenceFor(other.memo, 'utest1elsewhere')).toBeNull();
    expect(demo.evidenceFor('not a record', address)).toBeNull();
    // An invented round that names this address is answered with what really arrived there.
    expect(demo.evidenceFor(other.memo, address)).toMatchObject({ evidence: { scope: 'inbox' }, phase: 'closed' });
  });

  it('refuses a damaged receipt at the start instead of showing it', async () => {
    await write('quote-receipt.json', { ...bid.receipt, kind: 'round' });
    expect(() => Demo.open(folder, { read: async () => recorded, log })).toThrow('quote-receipt.json');
  });
});

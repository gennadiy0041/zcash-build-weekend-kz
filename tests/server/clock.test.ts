import type { LightClient } from '@zcashlabs/zcash.js';
import { describe, expect, it } from 'vitest';
import { closingHeight, medianTime, readClock } from '../../src/server/chain/clock.ts';
import { writeVarint } from '../../src/server/chain/protobuf.ts';

const START = 1_797_690_000;
const TIME_TAG = 5 * 8;

/** A light client that knows the times of its blocks only. It counts the blocks that it hands out. */
function chainOf(times: readonly number[]) {
  const read = { blocks: 0 };
  const light = {
    getTip: async () => ({ height: times.length }),
    async *streamCompactBlocks({ fromHeight, toHeight }: { fromHeight: number; toHeight: number }) {
      for (let height = fromHeight; height <= toHeight; height += 1) {
        read.blocks += 1;
        yield { encoded: Uint8Array.from([...writeVarint(TIME_TAG), ...writeVarint(times[height - 1]!)]) };
      }
    },
  };
  return { light: light as unknown as LightClient, read };
}

describe('the clock of the chain', () => {
  it('is the median of 11 blocks with at least 10 confirmations', async () => {
    const { light } = chainOf(Array.from({ length: 40 }, (_, index) => START + index * 25));
    // Block 31 has 10 confirmations. The median of the blocks 21 to 31 is the time of block 26.
    expect(await readClock(light)).toEqual({ height: 40, blockTime: START + 39 * 25, settledTime: START + 25 * 25 });
  });

  it('finds the block that closed a round without reading all of them', async () => {
    // Some blocks carry a time that is earlier than the one before, as consensus allows.
    const times = Array.from({ length: 30_000 }, (_, index) => START + index * 25 - (index % 7 === 0 ? 60 : 0));
    const { light, read } = chainOf(times);
    const deadline = START + 700 * 25 + 3;
    const closed = (await closingHeight(light, deadline, 600))!;
    const medianAt = (height: number) => medianTime(times.slice(height - 11, height));
    expect(medianAt(closed)).toBeGreaterThanOrEqual(deadline);
    expect(medianAt(closed - 1)).toBeLessThan(deadline);
    expect(read.blocks).toBeLessThan(200);
  });

  it('keeps a round open until its closing block has 10 confirmations', async () => {
    const times = Array.from({ length: 40 }, (_, index) => START + index * 25);
    const deadline = START + 25 * 25;
    expect(await closingHeight(chainOf(times.slice(0, 39)).light, deadline, 5)).toBeNull();
    expect(await closingHeight(chainOf(times).light, deadline, 5)).toBe(31);
  });
});

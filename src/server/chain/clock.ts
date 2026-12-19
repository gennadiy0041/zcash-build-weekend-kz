import type { ChainPoint, LightClient } from '@zcashlabs/zcash.js';
import { SETTLED_CONFIRMATIONS } from '../../protocol/records.ts';
import { readFields } from './protobuf.ts';

/**
 * The deadline clock.
 *
 * Consensus requires the time of every block to be later than the median time of the 11 blocks
 * before it (protocol specification, section 7.6). So once that median has reached a deadline, no
 * later block can contain an on-time record: the chain itself has closed the round.
 *
 * Blocks at the tip can still be replaced, and prices are released when a round closes. So the
 * closing block must first have as many confirmations as a settled record.
 */
export const MEDIAN_SPAN = 11;
export const CLOSING_DEPTH = SETTLED_CONFIRMATIONS - 1;

/** `CompactBlock.time` in compact_formats.proto. */
const TIME_FIELD = 5;

export function blockTime(compactBlock: Uint8Array): number {
  for (const field of readFields(compactBlock)) {
    if (field.number === TIME_FIELD && typeof field.value === 'number') return field.value;
  }
  throw new Error('The compact block has no time');
}

export function medianTime(times: readonly number[]): number {
  if (times.length === 0) throw new Error('No block times');
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

export type ChainClock = {
  height: number;
  /** Time in the header of the newest block. */
  blockTime: number;
  /**
   * Rounds with a deadline up to this moment are closed: the median time of 11 blocks, of which
   * the newest one has 10 confirmations.
   */
  settledTime: number;
};

/** Height and hash of a block, which together name it on one chain. */
export async function readPoint(light: LightClient, height: number): Promise<ChainPoint> {
  for await (const block of light.streamCompactBlocks({ fromHeight: height, toHeight: height })) return block.point;
  throw new Error(`Block ${height} is not available`);
}

export async function readBlockTime(light: LightClient, height: number): Promise<number> {
  for await (const block of light.streamCompactBlocks({ fromHeight: height, toHeight: height })) {
    return blockTime(block.encoded);
  }
  throw new Error(`Block ${height} is not available`);
}

/** Times of the blocks up to this one, oldest first. */
async function timesUpTo(light: LightClient, height: number, count: number): Promise<number[]> {
  const times: number[] = [];
  const range = { fromHeight: Math.max(1, height - count + 1), toHeight: height };
  for await (const block of light.streamCompactBlocks(range)) times.push(blockTime(block.encoded));
  return times;
}

export async function readClock(light: LightClient): Promise<ChainClock> {
  const { height } = await light.getTip();
  return clockOf(height, await timesUpTo(light, height, MEDIAN_SPAN + CLOSING_DEPTH));
}

/** `times` are those of the newest 20 blocks. */
export const clockOf = (height: number, times: readonly number[]): ChainClock => ({
  height,
  blockTime: times.at(-1)!,
  settledTime: medianTime(times.slice(0, MEDIAN_SPAN)),
});

/**
 * The block that closed a round, or `null` while the round is open. The median time never goes back
 * from one block to the next, so a binary search finds it with a few small requests.
 */
export async function closingHeight(light: LightClient, deadline: number, fromHeight: number): Promise<number | null> {
  const now = await readClock(light);
  if (now.settledTime < deadline) return null;
  let open = fromHeight - 1;
  let closed = now.height - CLOSING_DEPTH;
  while (closed - open > 1) {
    const middle = Math.floor((open + closed) / 2);
    if (medianTime(await timesUpTo(light, middle, MEDIAN_SPAN)) >= deadline) closed = middle;
    else open = middle;
  }
  return closed;
}

import type { ChainPoint, LightClient } from '@zcashlabs/zcash.js';
import { readFields } from './protobuf.ts';

/**
 * The deadline clock.
 *
 * Consensus requires the time of every block to be later than the median time of the 11 blocks
 * before it (protocol specification, section 7.6). So once that median has reached a deadline, no
 * later block can contain an on-time record: the chain itself has closed the round.
 */
export const MEDIAN_SPAN = 11;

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
  /** Median time of the newest 11 blocks. Every later block must be later than this. */
  medianTime: number;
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

export async function readClock(light: LightClient): Promise<ChainClock> {
  return clockAt(light, (await light.getTip()).height);
}

/** The clock as it was when this block was the newest one. */
async function clockAt(light: LightClient, height: number): Promise<ChainClock> {
  const times: number[] = [];
  const range = { fromHeight: Math.max(1, height - MEDIAN_SPAN + 1), toHeight: height };
  for await (const block of light.streamCompactBlocks(range)) times.push(blockTime(block.encoded));
  return { height, blockTime: times.at(-1)!, medianTime: medianTime(times) };
}

/**
 * The block that closed a round, or `null` while it is open. The median time never goes back from
 * one block to the next, so a binary search finds it with a few small requests.
 */
export async function closingHeight(light: LightClient, deadline: number, fromHeight: number): Promise<number | null> {
  const now = await readClock(light);
  if (now.medianTime < deadline) return null;
  let open = fromHeight - 1;
  let closed = now.height;
  while (closed - open > 1) {
    const middle = Math.floor((open + closed) / 2);
    if ((await clockAt(light, middle)).medianTime >= deadline) closed = middle;
    else open = middle;
  }
  return closed;
}

import { useState } from 'react';
import { z } from 'zod';
import { utcTime } from '../../protocol/verify.ts';
import { Mark, Spinner } from './basics.tsx';

const ENDPOINT = 'https://api.testnet.zecblock.com/v1/blocks';

const blockSchema = z.object({
  data: z.object({
    timestamp: z.coerce.number().int(),
    firstSeenAt: z.string().nullish(),
    transactions: z.array(z.object({ txid: z.string() })),
  }),
});

/** `agrees` is `null` when there was no answer. */
type Answer = { agrees: boolean | null; text: string };

/**
 * Compares the block with an independent explorer, straight from this browser. It asks for the
 * whole block by height, so the explorer does not learn which transaction matters.
 */
export function SecondSource({ height, blockTime, txid }: { height: number; blockTime: number; txid: string }) {
  const [state, setState] = useState<'idle' | 'asking' | Answer>('idle');

  const ask = async () => {
    setState('asking');
    setState(await compare(height, blockTime, txid));
  };

  const answer = typeof state === 'object' ? state : null;
  return (
    <>
      {(!answer || answer.agrees === null) && (
        <button type="button" className="button button--quiet" disabled={state === 'asking'} onClick={() => void ask()}>
          {state === 'asking' && <Spinner label="Asking ZecBlock" />}
          {answer ? 'Ask again' : 'Ask a second source'}
        </button>
      )}
      {answer && (
        <p className="second-source" role="status">
          <Mark status={answer.agrees === null ? 'unknown' : answer.agrees ? 'pass' : 'fail'} />
          {answer.text}
        </p>
      )}
    </>
  );
}

async function compare(height: number, blockTime: number, txid: string): Promise<Answer> {
  let block: z.infer<typeof blockSchema>['data'];
  try {
    const response = await fetch(`${ENDPOINT}/${height}`, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error('No answer');
    block = blockSchema.parse(await response.json()).data;
  } catch {
    return { agrees: null, text: 'ZecBlock did not answer, so there is no second opinion.' };
  }
  const name = `block ${height.toLocaleString('en-US')}`;
  if (!block.transactions.some((transaction) => transaction.txid === txid)) {
    return { agrees: false, text: `ZecBlock does not show this transaction in ${name}.` };
  }
  if (block.timestamp !== blockTime) {
    return { agrees: false, text: `ZecBlock reports another time for ${name}: ${utcTime(block.timestamp)}.` };
  }
  const seen = block.firstSeenAt ? ` It first saw the block at ${block.firstSeenAt.slice(11, 19)} UTC.` : '';
  return { agrees: true, text: `ZecBlock agrees: the transaction is in ${name}, with the same time.${seen}` };
}

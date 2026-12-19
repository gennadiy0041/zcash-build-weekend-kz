import { describe, expect, it } from 'vitest';
import { Monitor } from '../../src/server/monitor.ts';
import { Store } from '../../src/server/store.ts';
import { addressOfViewingKey } from '../../src/server/chain/wallets.ts';
import { FakeChain, network, registry } from '../support/test-server.ts';

const [first, second] = registry.rounds.map(({ ufvk }) => ufvk) as [string, string];

/** Two watched rounds with one payment each. The first one can be made unreadable. */
async function watchTwoRounds() {
  const chain = new FakeChain();
  for (const key of [first, second]) {
    chain.broadcast([{ to: await addressOfViewingKey(network, key), amount: 10_000n, memo: 'record' }]);
  }
  chain.mine();
  const reader = chain.reader();
  const trouble = { active: false, warnings: 0 };
  const store = new Store(':memory:');
  const monitor = new Monitor({
    store,
    log: { info: () => undefined, warn: () => void (trouble.warnings += 1) },
    reader: {
      ...reader,
      received: async (key) => {
        if (key === 'first' && trouble.active) throw new Error('A transaction that nobody can read');
        return reader.received(key);
      },
    },
  });
  monitor.follow({ key: 'first', viewingKey: first, fromHeight: 1 });
  monitor.follow({ key: 'second', viewingKey: second, fromHeight: 1 });
  return { chain, monitor, store, trouble };
}

describe('reading several rounds', () => {
  it('goes on with the others when one of them cannot be read', async () => {
    const { monitor, store, trouble } = await watchTwoRounds();
    trouble.active = true;
    await monitor.refresh();
    expect(monitor.state).toBe('ready');
    expect([monitor.hasRead('first'), monitor.hasRead('second')]).toEqual([false, true]);
    expect(store.payments('second')).toHaveLength(1);

    trouble.active = false;
    await monitor.refresh();
    expect(monitor.hasRead('first')).toBe(true);
    expect(store.payments('first')).toHaveLength(1);
  });

  it('never takes an old state of a round for the current one', async () => {
    const { monitor, store, trouble } = await watchTwoRounds();
    await monitor.refresh();
    expect(monitor.hasRead('first')).toBe(true);

    trouble.active = true;
    for (let turn = 0; turn < 3; turn += 1) await monitor.refresh();
    // What is known stays, but nobody may conclude from it that nothing else has arrived.
    expect(store.payments('first')).toHaveLength(1);
    expect(monitor.hasRead('first')).toBe(false);
    expect(trouble.warnings).toBe(1);
  });
});

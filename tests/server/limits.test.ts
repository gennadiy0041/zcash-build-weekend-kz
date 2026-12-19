import { describe, expect, it } from 'vitest';
import { FakeChain, startServer } from '../support/test-server.ts';

const PLACE = '/api/transactions/not-a-transaction/place';
/** More than the limit of one minute. */
const MANY = 70;

async function statuses(header: string | undefined, sent: Record<string, string>, count = MANY): Promise<Set<number>> {
  const server = await startServer({
    chain: new FakeChain(),
    ...(header === undefined ? {} : { clientAddressHeader: header }),
  });
  const seen = new Set<number>();
  for (let index = 0; index < count; index += 1) seen.add((await server.app.request(PLACE, { headers: sent })).status);
  if (header) {
    const other = await server.app.request(PLACE, { headers: { [header]: '198.51.100.9' } });
    expect(other.status).not.toBe(429);
  }
  server.stop();
  return seen;
}

describe('limits for each visitor', () => {
  it('use the address that the configured header reports', async () => {
    expect(await statuses('X-Real-IP', { 'X-Real-IP': '203.0.113.7' })).toContain(429);
  });

  it('take the last entry of a list, because the visitor could write the others', async () => {
    const forged = { 'X-Forwarded-For': '1.1.1.1, 203.0.113.7' };
    expect(await statuses('X-Forwarded-For', forged)).toContain(429);
  });

  it('ignore such headers when none is configured', async () => {
    expect(await statuses(undefined, { 'X-Real-IP': '203.0.113.7' })).toContain(429);
  });
});

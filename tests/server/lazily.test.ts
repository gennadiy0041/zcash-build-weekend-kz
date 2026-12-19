import { describe, expect, it } from 'vitest';
import { lazily } from '../../src/server/lazily.ts';

class Connection {
  closed = false;
  async read(text: string): Promise<string> {
    return `read ${text}`;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

describe('a connection that is opened when it is needed', () => {
  it('tries again after a failure and then keeps the connection', async () => {
    let attempts = 0;
    const connection = lazily(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('offline');
      return new Connection();
    });
    expect(attempts).toBe(0);
    await expect(connection.read('a')).rejects.toThrow('offline');
    expect(await connection.read('b')).toBe('read b');
    expect(await Promise.all([connection.read('c'), connection.read('d')])).toEqual(['read c', 'read d']);
    expect(attempts).toBe(2);
  });

  it('opens nothing only to close it, and is not a promise itself', async () => {
    let opened: Connection | null = null;
    const connection = lazily(async () => (opened = new Connection()));
    expect(await Promise.resolve(connection)).toBe(connection);
    await connection.close();
    expect(opened).toBeNull();
    await connection.read('a');
    await connection.close();
    expect(opened!.closed).toBe(true);
  });
});

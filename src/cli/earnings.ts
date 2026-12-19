import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatAmount } from '../protocol/zip321.ts';
import { loadConfig } from '../server/config.ts';

/**
 * Does the service earn more than its AI costs? Compares the ZEC that customers paid with what
 * Overpay charged for their reviews. Only reads the database, so it can run next to the server.
 */
type Row = { product: string; orders: number; zatoshis: number; dollars: number; aiDollars: number | null };

const path = join(loadConfig().dataDir, 'qalyp.db');
if (!existsSync(path)) {
  console.error('There is no database yet. Start the server first.');
  process.exit(1);
}
const database = new DatabaseSync(path, { readOnly: true });
const rows = database
  .prepare(
    `SELECT product, COUNT(*) AS orders, SUM(received) AS zatoshis,
            SUM(received * usd_per_zec) / 100000000.0 AS dollars, SUM(cost_cents) / 100.0 AS aiDollars
     FROM orders WHERE paid_at IS NOT NULL AND received > 0 GROUP BY product ORDER BY product DESC`,
  )
  .all() as Row[];
database.close();

const dollars = (value: number) => `$${value.toFixed(value > 0 && value < 1 ? 4 : 2)}`;
const line = (...cells: string[]) =>
  console.log(cells.map((cell, index) => (index === 0 ? cell.padEnd(10) : cell.padStart(17))).join(''));

if (rows.length === 0) {
  console.log('No paid orders yet.');
} else {
  line('Product', 'Paid orders', 'Received, TAZ', 'Value when paid', 'AI cost', 'Left after AI');
  for (const { product, orders, zatoshis, dollars: value, aiDollars } of rows) {
    const cost = aiDollars ?? 0;
    const left = value === 0 ? '' : `${(((value - cost) / value) * 100).toFixed(1)}%`;
    line(product, String(orders), formatAmount(BigInt(zatoshis)), dollars(value), dollars(cost), left);
  }
  console.log(
    '\nTestnet charges a tenth of the list price. The AI cost is the real charge of Overpay,\nor the full hold of a call whose answer was lost.',
  );
}

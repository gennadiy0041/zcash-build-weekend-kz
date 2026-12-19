import { readFileSync } from 'node:fs';
import { formatZec } from '@zcashlabs/zcash.js';
import { z } from 'zod';
import { orchardReceiver, verifyDisclosure } from '../disclosure/index.ts';
import { deliveryProofSchema } from '../protocol/receipt.ts';
import { utcTime } from '../protocol/verify.ts';
import { readTransaction } from '../server/chain/reader.ts';
import { assertExpectedChain, connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';
import { explainErrors } from './explain-errors.ts';

/**
 * Opens one shielded payment with its delivery proof. A block explorer shows that the transaction
 * exists, but neither the receiver nor the amount. The proof opens this one output and no other.
 *
 *   npm run payment -- demo/review/payment.json
 */
const paymentSchema = z.strictObject({
  format: z.literal('qalyp-proof-payment/1'),
  network: z.literal('testnet'),
  address: z.string().startsWith('utest1'),
  zatoshis: z.number().int().positive(),
  delivery: deliveryProofSchema,
});

explainErrors();
const [path] = process.argv.slice(2);
if (!path) throw new Error('npm run payment -- <payment.json>     opens one payment with its delivery proof');
const { address, zatoshis, delivery } = paymentSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
const { lightwalletdUrl, network } = loadConfig();
const light = await connect(lightwalletdUrl, network);
await assertExpectedChain(light);
const transaction = await readTransaction(light, delivery.txid);
if (!transaction) throw new Error(`The light wallet server does not know transaction ${delivery.txid}.`);
const opened = verifyDisclosure(delivery, transaction.raw, orchardReceiver(address));
if (!opened.ok) throw new Error(`The proof does not open a payment to this address: ${opened.reason}.`);

const { value } = opened.output;
const { height, blockTime } = transaction;
console.log(value >= BigInt(zatoshis) ? 'PAID' : 'PAID, BUT LESS THAN ASKED');
console.log(`Amount       ${formatZec(value)} TAZ, asked for ${formatZec(BigInt(zatoshis))} TAZ`);
console.log(`To           ${address}`);
console.log(`Transaction  ${delivery.txid}`);
console.log(height === null ? 'Not in a block yet' : `Block        ${height}, ${utcTime(blockTime!)}`);
console.log('\nThe proof opens this one payment. It does not show who sent it.');
process.exit(height !== null && value >= BigInt(zatoshis) ? 0 : 1);

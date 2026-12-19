import { useQuery } from '@tanstack/react-query';
import { duration } from '../../protocol/verify.ts';
import { SETTLED_CONFIRMATIONS } from '../../protocol/records.ts';
import type { OrderView, Phase, Product, SealView } from '../../shared/api.ts';
import { coins, dollars, explorerLink, integer, shorten } from '../lib/format.ts';
import { useNow } from '../lib/hooks.ts';
import { useSession } from '../session.tsx';
import { CopyField, Mark, Notice, Source, Spinner } from './basics.tsx';
import { QrCode } from './qr-code.tsx';

export function PhaseTag({ phase, sealed }: { phase: Phase; sealed: boolean }) {
  if (phase === 'closed') return <span className="tag">Closed</span>;
  if (phase === 'closing') return <span className="tag tag--wait">Closing</span>;
  return sealed ? <span className="tag tag--pass">Open for bids</span> : <span className="tag tag--wait">Being sealed</span>;
}

export function TimeLeft({ deadline, phase }: { deadline: number; phase: Phase }) {
  const now = useNow(phase === 'open' ? 1_000 : 30_000);
  if (phase === 'open' && now < deadline) return <>{duration(deadline - now)} left</>;
  if (phase === 'closed') return <>Closed by the chain</>;
  return <>Waiting for the chain to close it</>;
}

const STEPS: { [P in SealView['progress']]: { text: string; done: boolean } } = {
  queued: { text: 'Waiting for its turn to be sent', done: false },
  sending: { text: 'Creating the shielded transaction', done: false },
  waiting: { text: 'Waiting for your payment', done: false },
  sent: { text: 'Sent, waiting for a block', done: false },
  recorded: { text: 'In a block', done: true },
  failed: { text: 'Not sent', done: false },
};

/** Where a record is on its way to Zcash. */
export function SealProgress({ seal, phase }: { seal: SealView; phase: Phase }) {
  if (seal.progress === 'failed' || (seal.payment && phase !== 'open')) {
    return (
      <Notice tone="fail" title="This record is not on Zcash">
        {seal.problem ?? 'It was not paid before the deadline. If you pay now, the record will be late.'}
      </Notice>
    );
  }
  if (seal.payment) return <PayRecord payment={seal.payment} problem={seal.problem} />;
  const step = STEPS[seal.progress];
  const settled = seal.confirmations >= SETTLED_CONFIRMATIONS;
  return (
    <div className="seal-progress">
      <Mark status={step.done ? (settled ? 'pass' : 'note') : 'pending'} />
      <div>
        <strong>
          {step.done
            ? settled
              ? `Recorded in block ${integer(seal.height!)}`
              : `In block ${integer(seal.height!)}, ${seal.confirmations} of ${SETTLED_CONFIRMATIONS} confirmations`
            : step.text}
        </strong>
        {seal.txid && (
          <a href={explorerLink(seal.txid)} target="_blank" rel="noreferrer">
            <code>{shorten(seal.txid, 10, 6)}</code>
            <span className="visually-hidden"> opens the block explorer</span>
          </a>
        )}
        <Source from={step.done ? 'zcash' : 'server'} />
      </div>
    </div>
  );
}

/** Lets a party pay for a record from any shielded Zcash wallet, without trusting the relay. */
export function PayRecord({ payment, problem }: { payment: NonNullable<SealView['payment']>; problem: string | null }) {
  return (
    <div className="pay">
      <QrCode value={payment.uri} label="Payment link as a QR code" />
      <div>
        {problem && (
          <Notice tone="wait" title="Our relay has trouble">
            {problem} You can also send the record yourself. If both arrive, it still counts once.
          </Notice>
        )}
        <strong>Send the record from your own wallet</strong>
        <p>
          Scan the code with a testnet wallet, or open the link. The memo is the signed record, so send it unchanged. The
          amount is {coins(payment.zatoshis)}.
        </p>
        <a className="button button--small" href={payment.uri}>
          Open in a wallet
        </a>
        <CopyField value={payment.uri} label="payment link" />
        <p className="loading">
          <Spinner label="" /> Waiting for the payment to appear in a block
        </p>
      </div>
    </div>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Orders of this workspace that still matter, newest first. After a reload nobody pays twice. */
export function useOrders(product: Product): OrderView[] {
  const { api, buyer } = useSession();
  const { data } = useQuery({
    queryKey: ['orders', buyer?.token],
    queryFn: () => api.orders(buyer!.token),
    enabled: buyer !== null,
    staleTime: Infinity,
  });
  return (data ?? []).filter((order) => {
    // An open order with money in it stays useful. Anything else is of interest for a day.
    const open = order.status !== 'used' && order.received > 0;
    return order.product === product && (open || Date.now() - order.createdAt < DAY_MS);
  });
}

/** Watches one order until it is paid. */
export function useOrder(id: string | null) {
  const { api, ensureBuyer } = useSession();
  return useQuery({
    queryKey: ['order', id],
    queryFn: () => api.order(ensureBuyer().token, id!),
    enabled: id !== null,
    refetchInterval: (query) => (['paid', 'used'].includes(query.state.data?.status ?? '') ? false : 4_000),
  });
}

export function PayOrder({ order }: { order: OrderView }) {
  if (order.status === 'paid' || order.status === 'used') {
    return (
      <Notice tone="pass" title="Paid">
        {order.zatoshis > 0 && <>Received {coins(order.received)} at an address that was made for this order.</>}
      </Notice>
    );
  }
  return (
    <div className="pay">
      <QrCode value={order.uri} label="Payment link as a QR code" />
      <div>
        <strong>
          Pay {coins(order.zatoshis - order.received)}
          {order.status === 'partial' && ' more'}
        </strong>
        <p>
          List price {dollars(order.listCents)}. Testnet charges a tenth of it, at {dollars(Math.round(order.usdPerZec * 100))}{' '}
          per ZEC. Testnet coins have no value.
        </p>
        <a className="button button--small" href={order.uri}>
          Open in a wallet
        </a>
        <CopyField value={order.uri} label="payment link" />
        <p className="loading">
          <Spinner label="" /> Waiting for the payment to appear in a block
        </p>
      </div>
    </div>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { checkFiles, mergeFiles } from '../../client/files.ts';
import type { LocalFile } from '../../client/files.ts';
import { LIMITS } from '../../protocol/manifest.ts';
import { duration, utcTime } from '../../protocol/verify.ts';
import { Notice, Source, Spinner } from '../components/basics.tsx';
import { Field, FileDrop, FileList, Option } from '../components/forms.tsx';
import { RequirementsReview } from '../components/review.tsx';
import { PayOrder, useOrder, useOrders } from '../components/round-parts.tsx';
import { coins, dollars, localTime, zoneOf } from '../lib/format.ts';
import { messageOf, useNow, useTask, useTitle } from '../lib/hooks.ts';
import { buyerName } from '../lib/storage.ts';
import { usePrices, useSession, useStatus } from '../session.tsx';

const MINUTE = 60;
const CHOICES = [
  { label: '10 minutes', seconds: 10 * MINUTE },
  { label: '1 day', seconds: 24 * 60 * MINUTE },
  { label: '1 week', seconds: 7 * 24 * 60 * MINUTE },
  { label: '2 weeks', seconds: 14 * 24 * 60 * MINUTE },
];

/** The value of a `datetime-local` input, which has no time zone, for a moment in local time. */
const toInput = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * MINUTE * 1000).toISOString().slice(0, 16);
};
const fromInput = (value: string): number | null => {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : Math.floor(time / 1000);
};

export function NewRoundPage() {
  useTitle('Open a round');
  const navigate = useNavigate();
  const [parameters] = useSearchParams();
  const queries = useQueryClient();
  const { api, buyer, ensureBuyer } = useSession();
  const status = useStatus();
  const now = useNow(10_000);

  const [title, setTitle] = useState('');
  const [name, setName] = useState(buyerName.read);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [deadlineText, setDeadlineText] = useState(() => toInput(Math.floor(Date.now() / 1000) + 7 * 24 * 60 * MINUTE));
  const [chosenMethod, setMethod] = useState<'relay' | 'wallet' | null>(null);
  const [chosenPlan, setPlan] = useState<'free' | 'paid' | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const sealing = useTask();

  const allowance = useQuery({
    queryKey: ['allowance', buyer?.token],
    queryFn: () => api.allowance(buyer!.token),
    enabled: buyer !== null,
  });
  const { orders, create: createOrder } = useOrders('round');
  const openOrder = orders.find((candidate) => candidate.status !== 'used')?.id ?? null;
  const billing = status.data?.billing;
  const freeLeft = allowance.data ? allowance.data.freeRounds !== 0 : true;
  // Somebody who has paid, or comes from the price list, has already chosen.
  const suggested = openOrder !== null || parameters.get('plan') === 'paid' ? 'paid' : 'free';
  const plan = freeLeft ? (chosenPlan ?? suggested) : 'paid';
  const needsPayment = billing?.enabled === true && plan === 'paid';
  const orderId = needsPayment ? openOrder : null;
  const order = useOrder(orderId);
  const paid = order.data?.status === 'paid';

  const relayReady = status.data?.relay.available ?? false;
  const method = chosenMethod ?? (status.data && !relayReady ? 'wallet' : 'relay');
  const deadline = fromInput(deadlineText);
  const lead = deadline === null ? 0 : deadline - now;

  const problems = {
    title: title.trim() ? null : 'Give the round a title.',
    name: name.trim() ? null : 'Enter the name suppliers will see.',
    files: filesProblem(files),
    deadline:
      deadline === null
        ? 'Choose a date and a time.'
        : lead < 3 * MINUTE
          ? 'Choose a time at least 3 minutes from now.'
          : null,
  };
  const valid = Object.values(problems).every((problem) => problem === null);
  const chainReady = status.data?.chain.state === 'ready';
  const price = usePrices().data?.prices.find((entry) => entry.product === 'round');

  const submit = () => {
    setSubmitted(true);
    if (!valid || deadline === null || (needsPayment && !paid)) return;
    void sealing.run(async () => {
      buyerName.write(name.trim());
      const id = await ensureBuyer().createRound({
        title: title.trim(),
        buyerName: name.trim(),
        deadline,
        files,
        method,
        orderId,
      });
      for (const key of ['rounds', 'allowance', 'orders']) await queries.invalidateQueries({ queryKey: [key] });
      await navigate(`/rounds/${id}`);
    });
  };

  return (
    <div className="page">
      <header className="page__head">
        <h1>Open a round</h1>
        <p>After sealing, the documents and the deadline cannot change without everyone noticing. That includes you.</p>
      </header>
      <form
        className="columns"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="form">
          <section className="form__section">
            <h2>What you are buying</h2>
            <Field label="Title" problem={submitted ? problems.title : null}>
              {(ids) => (
                <input
                  {...ids}
                  className="input"
                  value={title}
                  maxLength={LIMITS.title}
                  placeholder="Security review of our payments library"
                  onChange={(event) => setTitle(event.target.value)}
                />
              )}
            </Field>
            <Field
              label="Your organisation"
              hint="Suppliers see this name. Qalyp does not."
              problem={submitted ? problems.name : null}
            >
              {(ids) => (
                <input
                  {...ids}
                  className="input"
                  value={name}
                  maxLength={LIMITS.party}
                  autoComplete="organization"
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </Field>
            <div className="field">
              <span className="field__label">Requirements</span>
              <FileDrop
                title="Drop the documents here."
                hint={`Any file type, up to ${LIMITS.packageBytes / 1024 / 1024} MB together. They are encrypted before upload.`}
                onFiles={(added) => setFiles((current) => mergeFiles(current, added))}
              />
              {files.length > 0 && (
                <FileList files={files} onRemove={(file) => setFiles(files.filter((other) => other !== file))} />
              )}
              {submitted && problems.files && (
                <p className="field__problem" role="alert">
                  <span className="mark mark--fail" aria-hidden="true" />
                  {problems.files}
                </p>
              )}
            </div>
          </section>

          <section className="form__section">
            <h2>Deadline</h2>
            <Field
              label="Bids count until"
              hint={deadline !== null && <DeadlineHint deadline={deadline} lead={lead} />}
              problem={submitted ? problems.deadline : null}
            >
              {(ids) => (
                <input
                  {...ids}
                  className="input input--short"
                  type="datetime-local"
                  value={deadlineText}
                  min={toInput(now + 5 * MINUTE)}
                  onChange={(event) => setDeadlineText(event.target.value)}
                />
              )}
            </Field>
            <div className="quick" role="group" aria-label="Quick choices for the deadline">
              {CHOICES.map((choice) => (
                <button
                  key={choice.label}
                  type="button"
                  className="button button--quiet button--small"
                  onClick={() =>
                    setDeadlineText(toInput(Math.ceil((Date.now() / 1000 + choice.seconds) / MINUTE) * MINUTE))
                  }
                >
                  In {choice.label}
                </button>
              ))}
            </div>
          </section>

          {billing?.enabled && (
            <section className="form__section">
              <h2>Size of the round</h2>
              <fieldset>
                <legend className="visually-hidden">Number of suppliers</legend>
                <Option
                  name="plan"
                  title={`Up to ${billing.freeInvitations} suppliers, free`}
                  checked={plan === 'free'}
                  disabled={!freeLeft}
                  onSelect={() => setPlan('free')}
                >
                  {freeLeft
                    ? 'One round for every new customer. Nothing is left out.'
                    : 'You have used your free round.'}
                </Option>
                <Option
                  name="plan"
                  title={`Up to ${billing.paidInvitations} suppliers, ${dollars(price?.listCents ?? 4_900)}`}
                  checked={plan === 'paid'}
                  onSelect={() => setPlan('paid')}
                >
                  Paid in shielded ZEC, to an address made for this order.
                  {price && ` On testnet ${price.testnetPercent}% of the price: ${coins(price.zatoshis)}.`}
                </Option>
              </fieldset>
              {needsPayment && <RoundPayment orderId={orderId} onCreate={createOrder} />}
            </section>
          )}

          <RequirementsReview files={files} />

          <section className="form__section">
            <h2>Record on Zcash</h2>
            <fieldset>
              <legend className="visually-hidden">Who sends the record</legend>
              <Option
                name="method"
                title="Qalyp sends it"
                checked={method === 'relay'}
                disabled={!relayReady}
                onSelect={() => setMethod('relay')}
              >
                {relayReady
                  ? 'We pay the network fee. The record is already signed by you, so we can send it but not change it.'
                  : 'Not available right now: the paying wallet of this server is empty or has reached its daily limit.'}
              </Option>
              <Option
                name="method"
                title="I send it from my own wallet"
                checked={method === 'wallet'}
                onSelect={() => setMethod('wallet')}
              >
                You get a payment link and a QR code for any shielded testnet wallet. Nobody at Qalyp is involved.
              </Option>
            </fieldset>
          </section>

          {sealing.problem && <Notice tone="fail" title={sealing.problem} />}
          {submitted && !valid && <Notice tone="fail" title="Some fields above still need your attention." />}
          {status.data && !chainReady && (
            <Notice tone="wait" title="Zcash testnet cannot be read right now">
              You can prepare the round. Sealing works again as soon as the connection is back.
            </Notice>
          )}
          <div className="actions">
            <button
              type="submit"
              className="button"
              disabled={sealing.running || !chainReady || (needsPayment && !paid)}
            >
              {sealing.running && <Spinner label="Sealing" />}
              {sealing.running ? 'Encrypting and sealing' : 'Seal the requirements'}
            </button>
            {needsPayment && !paid && <p className="fine">This becomes available when the payment has arrived.</p>}
          </div>
        </div>
        <Departures />
      </form>
    </div>
  );
}

function filesProblem(files: LocalFile[]): string | null {
  try {
    checkFiles(files);
    return null;
  } catch (error) {
    return messageOf(error);
  }
}

function DeadlineHint({ deadline, lead }: { deadline: number; lead: number }) {
  return (
    <>
      {localTime(deadline)} {zoneOf(deadline)}, which is {utcTime(deadline)}.{' '}
      {lead > 0 && <>That is in {duration(Math.max(MINUTE, lead - (lead % MINUTE)))}.</>}
    </>
  );
}

function RoundPayment({ orderId, onCreate }: { orderId: string | null; onCreate: () => Promise<void> }) {
  const creating = useTask();
  const order = useOrder(orderId);
  if (order.data) return <PayOrder order={order.data} />;
  return (
    <div className="actions">
      <button
        type="button"
        className="button button--quiet"
        disabled={creating.running}
        onClick={() => void creating.run(onCreate)}
      >
        {creating.running && <Spinner label="Creating the payment request" />}
        Create the payment request
      </button>
      {creating.problem && <Notice tone="fail" title={creating.problem} />}
    </div>
  );
}

/** The complete list of what is sent, and to whom. */
function Departures() {
  const assistant = useStatus().data?.assistant.available;
  return (
    <aside className="departures">
      <h2>What leaves this device</h2>
      <dl>
        <div>
          <dt>To Zcash, in an encrypted memo</dt>
          <dd>The seal, the deadline, your public key and your signature. No title, no name, no file.</dd>
          <dd>
            <Source from="zcash">Encrypted on the chain</Source>
          </dd>
        </div>
        <div>
          <dt>To the Qalyp server</dt>
          <dd>
            Title, names, documents and the salt of the seal, all encrypted. Only this browser and your invitation links
            have the key.
          </dd>
          <dd>Readable for us are the deadline, file sizes, times and your network address.</dd>
          <dd>
            <Source from="server">Stored for the round</Source>
          </dd>
        </div>
        {assistant && (
          <div>
            <dt>To Overpay and an AI provider</dt>
            <dd>
              Nothing, unless you buy a review. Then only the text that you paste and approve, through our server.
            </dd>
            <dd>
              <Source from="server">Readable for them</Source>
            </dd>
          </div>
        )}
        <div>
          <dt>Nowhere</dt>
          <dd>The key of this workspace. It opens your rounds and the proposals that suppliers send.</dd>
          <dd>
            <Source from="device">Stays on this device</Source>
          </dd>
        </div>
      </dl>
    </aside>
  );
}

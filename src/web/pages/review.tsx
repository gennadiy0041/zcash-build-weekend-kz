import { Link } from 'react-router';
import recorded from '../../../demo/review/review.json';
import type { ReviewResponse } from '../../shared/api.ts';
import { CopyField, Notice } from '../components/basics.tsx';
import { ReviewResult, ReviewWorkspace } from '../components/review.tsx';
import { coins, dollars, localTime } from '../lib/format.ts';
import { useTitle } from '../lib/hooks.ts';
import { usePrices, useStatus } from '../session.tsx';

const EXAMPLE = recorded as unknown as ReviewResponse & { recordedAt: string };

/** The review as a product of its own: one document, one minute, and no round. */
export function ReviewPage() {
  useTitle('Check a request for proposals');
  const { data: status } = useStatus();
  const price = usePrices().data?.prices.find((entry) => entry.product === 'review');
  const assistant = status?.assistant;
  return (
    <div className="page">
      <header className="page__head">
        <h1>Check your request before anybody prices it</h1>
        <p>
          When a sentence can be understood in two ways, two suppliers price two different things. An AI model reads
          your request for proposals like a careful supplier, finds such sentences and proposes better ones.
        </p>
      </header>
      <div className="columns">
        <div className="form">
          <section className="form__section review">
            <h2>Your text</h2>
            {assistant?.available ? (
              <ReviewWorkspace files={[]} model={assistant.model ?? ''} />
            ) : (
              assistant && (
                <Notice tone="wait" title="The assistant is not set up on this server">
                  Look at the recorded example below. Everything else on this site works without it.
                </Notice>
              )
            )}
          </section>
        </div>
        <aside className="departures">
          <h2>What you get</h2>
          <dl>
            <div>
              <dt>Unclear, missing and risky terms</dt>
              <dd>Each one with the sentence from your text, the reason and wording that you can paste.</dd>
            </div>
            <div>
              <dt>An evaluation checklist</dt>
              <dd>Weighted criteria, and what to look for in an offer.</dd>
            </div>
            <div>
              <dt>The questions that suppliers will ask</dt>
              <dd>Answer them in the document, and nobody gets an answer that the others do not see.</dd>
            </div>
            <div>
              <dt>
                {dollars(price?.listCents ?? EXAMPLE.listCents)} for each check
                {price && <>, on testnet {coins(price.zatoshis)}</>}
              </dt>
              <dd>
                Paid in shielded ZEC, to an address made for your order. No account. If the model fails, you pay once.
              </dd>
            </div>
          </dl>
        </aside>
      </div>
      <section className="example" id="example">
        <div className="section-head">
          <h2>A recorded example</h2>
          <p>
            The real answer for{' '}
            <a href="/samples/documents/original/requirements.pdf" target="_blank" rel="noreferrer">
              the sample requirements
            </a>
            , bought on {localTime(Date.parse(EXAMPLE.recordedAt) / 1000)}. The payment was made with testnet coins,
            which have no value. The {dollars(EXAMPLE.costCents)} for the model were real, with a first attempt that
            failed.
          </p>
        </div>
        <div className="review">
          <ReviewResult response={EXAMPLE} review={EXAMPLE.review!} />
        </div>
        <div className="example__proof">
          <p>
            An explorer shows neither the receiver nor the amount of that payment. Its delivery proof opens them for
            everybody:
          </p>
          <CopyField value="npm run payment -- demo/review/payment.json" label="command" />
        </div>
        <p className="fine">
          Ready to seal? <Link to="/rounds/new">Open a round</Link>. The same check is also part of that form.
        </p>
      </section>
    </div>
  );
}

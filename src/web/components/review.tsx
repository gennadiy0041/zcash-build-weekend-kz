import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../client/api.ts';
import { hasText, TEXT_TYPES, textOf } from '../../client/document-text.ts';
import type { LocalFile } from '../../client/files.ts';
import type { Review, ReviewFinding, ReviewResponse } from '../../shared/api.ts';
import { useTakeOverFocus } from '../lib/focus.ts';
import { coins, dollars, plural } from '../lib/format.ts';
import { useTask } from '../lib/hooks.ts';
import { usePrices, useSession, useStatus } from '../session.tsx';
import { CopyButton, Notice, Source, Spinner } from './basics.tsx';
import { Field, FileDrop } from './forms.tsx';
import { PayOrder, useOrder, useOrders } from './round-parts.tsx';

const MIN = 200;
const MAX = 24_000;

/**
 * Optional check of the requirements before they are sealed. It is the only feature that sends
 * readable text away, so it works on text that the buyer can see, change and approve.
 */
export function RequirementsReview({ files }: { files: readonly LocalFile[] }) {
  const status = useStatus();
  const [opened, setOpened] = useState(false);
  // A paid review is never hidden behind a button, also not after a reload.
  const paid = useOrders('review').orders.some((order) => order.status !== 'waiting');
  const open = opened || paid;
  const assistant = status.data?.assistant;
  return (
    <section className="form__section review">
      <div className="review__head">
        <div>
          <h2>Review before sealing</h2>
          <p>
            Optional. An AI model looks for unclear and missing terms, and drafts an evaluation checklist. After sealing
            it is too late to fix them. <Link to="/review#example">See a real example</Link>.
          </p>
        </div>
        {!open && assistant?.available && (
          <button type="button" className="button button--quiet" onClick={() => setOpened(true)}>
            Review the requirements
          </button>
        )}
      </div>
      {assistant && !assistant.available && (
        <p className="fine">The assistant is not set up on this server. Everything else works without it.</p>
      )}
      {open && assistant?.available && <ReviewWorkspace files={files} model={assistant.model ?? ''} />}
    </section>
  );
}

/** `files` are the documents of a new round. Without a round there is a field to add one. */
export function ReviewWorkspace({ files, model }: { files?: readonly LocalFile[]; model: string }) {
  const { api, ensureBuyer } = useSession();
  const queries = useQueryClient();
  const { data: prices } = usePrices();
  const [text, setText] = useState('');
  const [approved, setApproved] = useState(false);
  /** Results that the person has put aside to review another text. */
  const [aside, setAside] = useState<string[]>([]);
  const { orders, create } = useOrders('review');
  const orderId = orders.find((candidate) => !aside.includes(candidate.id))?.id ?? null;
  const order = useOrder(orderId);
  const field = useTakeOverFocus<HTMLTextAreaElement>();
  const reading = useTask();
  const ordering = useTask();
  const starting = useTask();
  const review = useQuery({
    queryKey: ['review', orderId],
    queryFn: () => api.review(ensureBuyer().token, orderId!),
    enabled: order.data?.status === 'used',
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 2_500 : false),
  });

  const putAside = () => setAside((all) => [...all, orderId!]);
  const state = review.data?.status;
  const forgotten = order.data?.status === 'used' && review.error instanceof ApiError && review.error.status === 404;
  const { refetch } = order;
  useEffect(() => {
    // A failed review gives its payment back, so the order can be used again.
    if (state === 'failed') void refetch();
  }, [state, refetch]);
  useEffect(() => {
    // The server deletes results after a day.
    if (forgotten) putAside();
  });

  const price = prices?.prices.find((entry) => entry.product === 'review');
  const length = text.trim().length;
  const problem = length > MAX ? `Shorten the text to ${MAX.toLocaleString('en-US')} characters.` : null;
  const ready = length >= MIN && length <= MAX && approved;

  /** Another text needs another approval. */
  const take = (file: LocalFile) =>
    void reading.run(async () => {
      setText(await textOf(file));
      setApproved(false);
    });
  const start = () =>
    void starting.run(async () => {
      queries.setQueryData(['review', orderId], await api.startReview(ensureBuyer().token, orderId!, text.trim()));
      await refetch();
    });

  if (state === 'done' && review.data?.review) {
    return (
      <>
        <ReviewResult response={review.data} review={review.data.review} />
        <div className="actions">
          <button type="button" className="button button--quiet" onClick={putAside}>
            Review another text
          </button>
        </div>
      </>
    );
  }

  const running = state === 'running';
  return (
    <div className="review__body">
      {!files && (
        <FileDrop
          title="Drop your request here."
          hint="PDF, text or Markdown. The text is read on this device and not sent yet"
          multiple={false}
          accept={TEXT_TYPES.join()}
          onFiles={([file]) => file && take(file)}
        />
      )}
      <Field
        label="Text to review"
        hint={
          <>
            Share only text that you would publish. It goes to Overpay and the model provider ({model}). Leave out names
            of people and anything confidential. The answer can quote your text, and our server keeps it for one day.
          </>
        }
        problem={problem}
      >
        {(ids) => (
          <textarea
            ref={field}
            {...ids}
            className="input"
            value={text}
            disabled={running}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      <div className="review__tools">
        <small>
          {length.toLocaleString('en-US')} of {MAX.toLocaleString('en-US')} characters
          {length > 0 && length < MIN && `, at least ${MIN}`}
        </small>
        {files?.filter(hasText).map((file) => (
          <button key={file.entry.name} type="button" className="link-button" onClick={() => take(file)}>
            Use the text of {file.entry.name}
          </button>
        ))}
      </div>
      {reading.problem && <Notice tone="wait" title={reading.problem} />}
      <label className="check">
        <input
          type="checkbox"
          checked={approved}
          disabled={running}
          onChange={(event) => setApproved(event.target.checked)}
        />
        This text may be shared with the AI provider.
      </label>

      {!orderId && (
        <div className="actions">
          <button
            type="button"
            className="button button--quiet"
            disabled={!ready || ordering.running}
            onClick={() => void ordering.run(create)}
          >
            {ordering.running && <Spinner label="Creating the payment request" />}
            Pay {dollars(price?.listCents ?? 200)}
            {price && `, on testnet ${coins(price.zatoshis)}`}
          </button>
        </div>
      )}
      {order.data && order.data.status !== 'used' && <PayOrder order={order.data} />}
      {order.data?.status === 'paid' && !running && (
        <div className="actions">
          <button type="button" className="button" disabled={!ready || starting.running} onClick={start}>
            {starting.running && <Spinner label="Starting the review" />}
            {state === 'failed' ? 'Try again at no cost' : 'Start the review'}
          </button>
          {!ready && <p className="fine">Add the text and tick the box above to start.</p>}
        </div>
      )}
      {running && (
        <p className="loading" role="status">
          <Spinner label="" /> Reading your requirements. This takes up to a minute.
        </p>
      )}
      {state === 'failed' && <Notice tone="fail" title={review.data?.problem ?? 'The review failed.'} />}
      {[ordering.problem, starting.problem]
        .filter((message) => message !== null)
        .map((message) => (
          <Notice key={message} tone="fail" title={message} />
        ))}
    </div>
  );
}

const SEVERITY: { [S in ReviewFinding['severity']]: string } = {
  high: 'tag tag--fail',
  medium: 'tag tag--wait',
  low: 'tag',
};
const KIND: { [K in ReviewFinding['kind']]: string } = { ambiguity: 'Unclear', missing: 'Missing', risk: 'Risk' };

export function ReviewResult({ response, review }: { response: ReviewResponse; review: Review }) {
  const checklist = review.checklist.map((item) => `${item.weight}%  ${item.criterion}: ${item.evidence}`).join('\n');
  return (
    <div className="review__result">
      <p className="review__summary">{review.summary}</p>
      <h3>{plural(review.findings.length, 'point')} to settle before sealing</h3>
      <ol className="findings">
        {review.findings.map((finding) => (
          <li key={finding.title}>
            <div className="findings__title">
              <span className={SEVERITY[finding.severity]}>{KIND[finding.kind]}</span>
              <h4>{finding.title}</h4>
            </div>
            {finding.quote && <blockquote>{finding.quote}</blockquote>}
            <p>{finding.detail}</p>
            <div className="findings__suggestion">
              <p>{finding.suggestion}</p>
              <CopyButton value={finding.suggestion}>Copy wording</CopyButton>
            </div>
          </li>
        ))}
      </ol>
      {review.checklist.length > 0 && (
        <>
          <div className="review__row">
            <h3>Evaluation checklist</h3>
            <CopyButton value={checklist}>Copy checklist</CopyButton>
          </div>
          <table className="checklist">
            <thead>
              <tr>
                <th scope="col">Weight</th>
                <th scope="col">Criterion</th>
                <th scope="col">What to look for</th>
              </tr>
            </thead>
            <tbody>
              {review.checklist.map((item) => (
                <tr key={item.criterion}>
                  <td>{item.weight}%</td>
                  <th scope="row">{item.criterion}</th>
                  <td>{item.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {review.questions.length > 0 && (
        <>
          <h3>Questions a supplier will ask</h3>
          <ul className="plain-list">
            {review.questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </>
      )}
      <p className="review__cost">
        <Source from="server">
          {response.model ?? 'AI model'} through Overpay. The list price of this review is {dollars(response.listCents)}
          .{response.costCents > 0 && ` The AI cost us ${dollars(response.costCents)}.`}
        </Source>
      </p>
      <p className="fine">
        An AI model wrote this. It can be wrong or incomplete, so decide yourself what to change. Then add the corrected
        document above.
      </p>
    </div>
  );
}

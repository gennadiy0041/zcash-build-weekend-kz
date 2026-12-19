import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { sha256Hex, toBase64url, utf8 } from '../../protocol/bytes.ts';
import { countDifferences } from '../../protocol/dots.ts';
import { Glyph, Source } from '../components/basics.tsx';
import { Segments } from '../components/forms.tsx';
import { SampleRegister, useSampleRound } from '../components/sample-register.tsx';
import { SealField } from '../components/seal.tsx';
import { coins, dollars } from '../lib/format.ts';
import { useTitle } from '../lib/hooks.ts';
import { usePrices } from '../session.tsx';

export function HomePage() {
  useTitle('Qalyp Proof');
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);
  return (
    <>
      <Hero />
      <Facts />
      <FinishedRound />
      <Steps />
      <Comparison />
      <Sources />
      <Pricing />
      <Questions />
      <section className="closing">
        <h2>See it fail first</h2>
        <p>
          Open the modified quote of the sample round and watch the record on Zcash reject it. It takes a minute and
          needs no account.
        </p>
        <div className="actions">
          <Link className="button" to="/demo">
            Try to change the deal
          </Link>
          <Link className="button button--quiet" to="/rounds/new">
            Open a round
          </Link>
        </div>
      </section>
    </>
  );
}

// Hero -------------------------------------------------------------------------------------------

const EXAMPLES = {
  quote: {
    option: "Supplier's quote",
    label: 'Price in this copy of proposal.pdf',
    original: '$15,000',
    modified: '$19,000',
  },
  support: {
    option: "Buyer's support term",
    label: 'Support period in this copy of requirements.pdf',
    original: '30 days',
    modified: '90 days',
  },
} as const;
type Example = keyof typeof EXAMPLES;

/** SHA-256 of a short text, as a seal. The page says that a real round adds a salt. */
function useSeal(text: string): string | null {
  const [seal, setSeal] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void sha256Hex(new Uint8Array(utf8(text))).then((hex) => {
      if (current) setSeal(toBase64url(Uint8Array.from(hex.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16))));
    });
    return () => {
      current = false;
    };
  }, [text]);
  return seal;
}

function Hero() {
  const [example, setExample] = useState<Example>('quote');
  const { original, modified, label } = EXAMPLES[example];
  const [copy, setCopy] = useState<string>(original);
  const recorded = useSeal(original);
  const current = useSeal(copy);

  // Change the character once by itself, so the point is visible without a click.
  const touched = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!touched.current) setCopy(EXAMPLES.quote.modified);
    }, 1_400);
    return () => clearTimeout(timer);
  }, []);
  const change = (text: string) => {
    touched.current = true;
    setCopy(text);
  };
  const choose = (next: Example) => {
    touched.current = true;
    setExample(next);
    setCopy(EXAMPLES[next].modified);
  };

  const different = recorded && current ? countDifferences(current, recorded) : 0;
  const changed = [...copy].filter((character, index) => character !== original[index]).length;
  return (
    <section className="hero">
      <div className="hero__pitch">
        <h1>
          Private bids. <br />
          Verifiable deadlines.
        </h1>
        <p className="lead">
          For foundations, grant programmes and companies that choose contractors by sealed offers. Everybody seals the
          exact documents on Zcash before the deadline. Afterwards both sides can check which offers came in time, and
          that nobody changed a word.
        </p>
        <div className="actions">
          <Link className="button" to="/rounds/new">
            Open a round
          </Link>
          <Link className="button button--quiet" to="/demo">
            Try to change a real deal
          </Link>
        </div>
        <p className="fine">
          Zcash is a public ledger with encrypted entries: it fixes the time, and outsiders cannot read what was sealed.
          The first round is free. This release runs on the Zcash test network.
        </p>
      </div>
      <div className="hero__try">
        <div className="hero__try-head">
          <h2>Change one character</h2>
          <Segments
            label="Example"
            value={example}
            onChange={choose}
            options={(Object.keys(EXAMPLES) as Example[]).map((value) => ({ value, label: EXAMPLES[value].option }))}
          />
        </div>
        <p className="hero__label">{label}</p>
        <div className="hero__row">
          <CharacterBoxes value={copy} original={original} label={label} onChange={change} />
          <Segments
            label="Version"
            value={copy === original ? 'original' : 'modified'}
            onChange={(version) => change(version === 'original' ? original : modified)}
            options={[
              { value: 'original', label: 'Original' },
              { value: 'modified', label: 'Modified' },
            ]}
          />
        </div>
        <p className="fine">
          Or type your own. This example seals only these characters with SHA-256. A real round seals the whole file
          with a random salt, so nobody can guess a price from a seal.
        </p>
      </div>
      <div className="hero__plate">
        <table className="copies">
          <thead>
            <tr>
              <td />
              <th scope="col">File</th>
              <th scope="col">Length</th>
              <th scope="col">Text</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Sealed copy</th>
              <td>{example === 'quote' ? 'proposal.pdf' : 'requirements.pdf'}</td>
              <td>{original.length} characters</td>
              <td className="mono">{original}</td>
            </tr>
            <tr>
              <th scope="row">This copy</th>
              <td>{example === 'quote' ? 'proposal.pdf' : 'requirements.pdf'}</td>
              <td>{copy.length} characters</td>
              <td className={`mono ${changed ? 'is-fail' : ''}`}>{copy}</td>
            </tr>
          </tbody>
        </table>
        {recorded && current && <SealField value={current} recorded={recorded} />}
        <div className="readout" aria-live="polite">
          <div>
            <strong className={different ? 'is-fail' : 'is-pass'}>
              <Glyph name={different ? 'changed' : 'fits'} />
              {different ? 'Does not fit' : 'Fits the seal'}
            </strong>
            <p>
              {different
                ? `${different} of 256 dots differ after ${changed} changed ${changed === 1 ? 'character' : 'characters'}`
                : 'All 256 dots match the sealed copy'}
            </p>
          </div>
          <div>
            <p>Qalyp is Kazakh for mould. Round dots fit it, square dots do not.</p>
            <Source from="device" />
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * One box per character, like an official form, on top of a real text input. What is typed or
 * pasted replaces the characters at the cursor, so the length never changes.
 */
function CharacterBoxes({
  value,
  original,
  label,
  onChange,
}: {
  value: string;
  original: string;
  label: string;
  onChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const selection = useRef({ from: 0, to: 0 });
  const [cursor, setCursor] = useState<number | null>(null);
  const follow = () => {
    const { selectionStart, selectionEnd } = input.current!;
    selection.current = { from: selectionStart ?? 0, to: selectionEnd ?? 0 };
    setCursor(Math.min(selection.current.from, value.length - 1));
  };
  const replace = (typed: string) => {
    const { from, to } = selection.current;
    const inserted = typed.slice(from, typed.length - (value.length - to));
    // Behind the last box the last character is meant. Deleting leaves the text as it is.
    const start = Math.min(from, value.length - 1);
    const end = inserted ? start + inserted.length : from;
    if (inserted) onChange((value.slice(0, start) + inserted + value.slice(end)).slice(0, value.length));
    requestAnimationFrame(() => {
      input.current?.setSelectionRange(end, end);
      follow();
    });
  };
  return (
    <div className="boxes">
      {[...value].map((character, index) => (
        <i
          key={index}
          aria-hidden="true"
          className={[character !== original[index] && 'is-changed', cursor === index && 'is-current']
            .filter(Boolean)
            .join(' ')}
        >
          {character}
        </i>
      ))}
      <input
        ref={input}
        aria-label={label}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onFocus={follow}
        onBlur={() => setCursor(null)}
        onSelect={follow}
        onKeyDown={follow}
        onPaste={follow}
        onChange={(event) => replace(event.target.value)}
      />
    </div>
  );
}

// The problem ------------------------------------------------------------------------------------

const AUDIT =
  'https://cag.gov.in/webroot/uploads/download_audit_report/2025/Report-of-the-CAG_e-Procurement_Government-of-Odisha-068d4e08b303b21.95073538.pdf';

function Facts() {
  return (
    <section className="facts" aria-label="What goes wrong today">
      <h2>What goes wrong when one side keeps the records</h2>
      <dl>
        <div>
          <dt>228 late bids</dt>
          <dd>
            were recorded after closing time in the tender portal of one Indian state.{' '}
            <a href={AUDIT} target="_blank" rel="noreferrer">
              National auditor of India
            </a>
          </dd>
        </div>
        <div>
          <dt>1 auction in 11</dt>
          <dd>
            had leaked prices before the deadline, estimates a study of 600,000 purchases in Russia.{' '}
            <a href="https://arxiv.org/abs/1903.00261" target="_blank" rel="noreferrer">
              arXiv 1903.00261
            </a>
          </dd>
        </div>
        <div>
          <dt>1 changed byte</dt>
          <dd>
            turns $15,000 into $19,000 in a PDF file. The name and the size stay the same.{' '}
            <Link to="/demo">Try it</Link>
          </dd>
        </div>
      </dl>
    </section>
  );
}

// A finished round -------------------------------------------------------------------------------

/** The sample round, or nothing at all while this server cannot supply it. */
function FinishedRound() {
  const { data: demo } = useSampleRound();
  if (!demo) return null;
  return (
    <section>
      <div className="section-head">
        <h2>One look at a finished round</h2>
        <p>
          The black line is the deadline. One supplier replaced a bid, one was too late, and one sent nothing. The
          companies are invented. The records are real, on the Zcash test network.
        </p>
      </div>
      <div className="desk">
        <SampleRegister demo={demo} />
      </div>
    </section>
  );
}

// Sources ----------------------------------------------------------------------------------------

function Sources() {
  return (
    <section className="key" aria-label="Sources of facts">
      <h2>Every fact on screen names its source</h2>
      <dl>
        <div>
          <dt>
            <Source from="device" />
          </dt>
          <dd>Fingerprints, seals, signatures and comparisons. Your browser does this, and you can repeat it.</dd>
        </div>
        <div>
          <dt>
            <Source from="zcash" />
          </dt>
          <dd>
            Blocks, their times and the encrypted memos of one round. A second source, or the command line verifier,
            reads the same without us.
          </dd>
        </div>
        <div>
          <dt>
            <Source from="server" />
          </dt>
          <dd>Invitations and deliveries. Here you rely on us. We never receive a file in readable form.</dd>
        </div>
      </dl>
    </section>
  );
}

// Steps ------------------------------------------------------------------------------------------

const STEPS = [
  {
    title: 'Seal the requirements',
    text: 'The buyer adds the documents and a deadline. The browser seals them with a random salt and sends the seal to Zcash in an encrypted memo. From now on neither the terms nor the deadline can change unnoticed.',
    from: 'zcash',
  },
  {
    title: 'Invite suppliers',
    text: 'Each supplier gets a private link. The browser checks that the requirements match the seal before the supplier writes a single page.',
    from: 'device',
  },
  {
    title: 'Suppliers seal their bids',
    text: 'Each proposal is sealed against those exact requirements. The supplier keeps a private receipt. Revisions are allowed, and every version stays on record.',
    from: 'zcash',
  },
  {
    title: 'The chain closes the round',
    text: 'When the blocks of Zcash have passed the deadline for good, no bid can be on time any more. Only then are the encrypted proposals released to the buyer.',
    from: 'zcash',
  },
] as const;

function Steps() {
  return (
    <section className="steps" id="how">
      <div className="section-head">
        <h2>Four steps, one record that nobody owns</h2>
        <p>
          Both sides are held to the same rule. The record and the clock belong to neither the buyer, nor the supplier,
          nor Qalyp.
        </p>
      </div>
      <ol>
        {STEPS.map((step, index) => (
          <li key={step.title}>
            <span className="steps__number">{index + 1}</span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
            <Source from={step.from} />
          </li>
        ))}
      </ol>
    </section>
  );
}

// Comparison -------------------------------------------------------------------------------------

const COLUMNS = ['Email or shared drive', 'Tender portal', 'Public blockchain', 'Qalyp Proof'] as const;
const ROWS: {
  question: string;
  answers: [string, string, string, string];
  good: [boolean, boolean, boolean, boolean];
}[] = [
  {
    question: 'Who controls the clock?',
    answers: ['The mail server', 'The operator', 'Miners or validators', 'Miners, within protocol limits'],
    good: [false, false, true, true],
  },
  {
    question: 'Can the operator read a bid early?',
    answers: ['Yes', 'Often', 'No, if only a hash is posted', 'No, files arrive encrypted'],
    good: [false, false, true, true],
  },
  {
    question: 'Can outsiders see that a bid was made?',
    answers: ['No', 'No', 'Yes: sender, time and count', 'No: the payment is shielded'],
    good: [true, true, false, true],
  },
  {
    question: 'Can a supplier hide a second version?',
    answers: ['Yes', 'No', 'Yes, from another account', 'No: one round, one inbox'],
    good: [false, true, false, true],
  },
  {
    question: 'Are the buyer’s requirements sealed too?',
    answers: ['No', 'Sometimes logged', 'Rarely', 'Yes, and every bid names them'],
    good: [false, false, false, true],
  },
  {
    question: 'Can an outsider check it without the operator?',
    answers: ['No', 'No', 'Yes', 'Yes, with a receipt or the audit key'],
    good: [false, false, true, true],
  },
];

function Comparison() {
  return (
    <section className="compare">
      <div className="section-head">
        <h2>Why a shielded chain, and not a database</h2>
        <p>
          A database proves what its owner says. A public chain tells competitors who bids and when. A shielded memo
          gives an independent record that outsiders cannot read.
        </p>
      </div>
      <div className="compare__scroll" tabIndex={0} role="region" aria-label="Comparison of ways to receive bids">
        <table>
          <thead>
            <tr>
              <td />
              {COLUMNS.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.question}>
                <th scope="row">{row.question}</th>
                {row.answers.map((answer, index) => (
                  <td key={COLUMNS[index]} data-label={COLUMNS[index]}>
                    <div>
                      <span className={`mark ${row.good[index] ? '' : 'mark--fail'}`} aria-hidden="true" />
                      {answer}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine">
        A supplier with two invitations could still send two bids, so the buyer decides who is invited. Details and
        limits are on the <Link to="/security">security page</Link>.
      </p>
    </section>
  );
}

// Pricing ----------------------------------------------------------------------------------------

function Pricing() {
  const { data } = usePrices();
  const price = useMemo(() => new Map(data?.prices.map((entry) => [entry.product, entry])), [data]);
  const round = price.get('round');
  const review = price.get('review');
  return (
    <section className="pricing" id="pricing">
      <div className="section-head">
        <h2>Pay per round, never per check</h2>
        <p>
          Suppliers never pay us and verification is always free, for both sides and for ever. A round has a flat price,
          so you never tell us what the contract is worth.
        </p>
      </div>
      <div className="plans">
        <article>
          <h3>First round</h3>
          <p className="plans__price">Free</p>
          <ul>
            <li>Up to 3 suppliers</li>
            <li>Sealed requirements and bids</li>
            <li>Receipts, reports and audit key</li>
            <li>Records paid by Qalyp</li>
          </ul>
          <Link className="button button--quiet" to="/rounds/new">
            Open a free round
          </Link>
        </article>
        <article>
          <h3>Round</h3>
          <p className="plans__price">
            {dollars(round?.listCents ?? 4_900)} <small>per round</small>
          </p>
          <ul>
            <li>Up to 10 suppliers</li>
            <li>Everything in the first round</li>
            <li>Paid in shielded ZEC</li>
            {round && (
              <li>
                On testnet {round.testnetPercent}% of the price: {coins(round.zatoshis)}
              </li>
            )}
          </ul>
          <Link className="button" to="/rounds/new?plan=paid">
            Open a larger round
          </Link>
        </article>
        <article>
          <h3>Requirements review</h3>
          <p className="plans__price">
            {dollars(review?.listCents ?? 200)} <small>per review</small>
          </p>
          <ul>
            <li>Finds unclear and missing terms before you seal</li>
            <li>Drafts an evaluation checklist</li>
            <li>Runs through Overpay, only on text you approve</li>
            {review && <li>On testnet: {coins(review.zatoshis)}</li>}
          </ul>
          <Link className="button button--quiet" to="/review">
            Check a request
          </Link>
        </article>
        <article>
          <h3>Teams</h3>
          <p className="plans__price">
            $149 <small>per month, planned</small>
          </p>
          <ul>
            <li>5 rounds included</li>
            <li>API, roles and auditor seats</li>
            <li>Not available in this release</li>
          </ul>
        </article>
      </div>
      {data && (
        <p className="fine">
          Prices are in US dollars. One ZEC is {dollars(Math.round(data.usdPerZec * 100))} right now ({data.rateSource}
          ).
        </p>
      )}
    </section>
  );
}

// Questions --------------------------------------------------------------------------------------

const QUESTIONS = [
  {
    question: 'What does a verified result prove?',
    answer:
      'That this exact file was sealed for this exact round, that its record was in a Zcash block by the block time shown, and that the supplier sealed no newer version in time. It does not prove that the content is true or that the names are real. Compare the keys with both sides for that.',
  },
  {
    question: 'Do suppliers need a Zcash wallet?',
    answer:
      'No, as long as the paying wallet of this server has coins: it sends the records and pays the network fee. A supplier who wants to be independent of us can always pay from their own wallet, with a payment link or a QR code.',
  },
  {
    question: 'Who can read the documents?',
    answer:
      'Files are encrypted in the browser. Requirements open with the private link. A proposal is encrypted to the buyer’s key, and our server hands it over only after the round has closed. We cannot read either of them.',
  },
  {
    question: 'What if Qalyp disappears?',
    answer:
      'The records stay on Zcash. A receipt with delivery proofs shows its own records to anyone, and the audit key opens all records of a round. The open-source command line verifier needs no Qalyp server.',
  },
  {
    question: 'Is this a qualified timestamp?',
    answer:
      'No. It is not a qualified electronic timestamp under the eIDAS regulation, and this release runs on a test network. Treat results as a demonstration, not as legal evidence.',
  },
];

function Questions() {
  return (
    <section className="questions">
      <h2>Questions people ask first</h2>
      <div>
        {QUESTIONS.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

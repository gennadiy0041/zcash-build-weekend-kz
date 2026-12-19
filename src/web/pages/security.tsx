import { Link } from 'react-router';
import { useTitle } from '../lib/hooks.ts';

const YES = 'Yes';
const NO = 'No';

const VIEWS: { who: string; note: string; sees: [exists: string, records: string, names: string, files: string] }[] = [
  {
    who: 'Anyone who watches Zcash',
    note: 'Also sees the fee, the size and the time of a shielded transaction, as for every other one',
    sees: ['A shielded payment, nothing about a round', NO, NO, NO],
  },
  {
    who: 'The light wallet server',
    note: 'Run by a third party. It sees the address of the Qalyp server, and which transactions it downloads',
    sees: ['Only that transactions are downloaded', NO, NO, NO],
  },
  {
    who: 'The Qalyp server',
    note: 'Holds viewing keys, public keys and encrypted files. It sees IP addresses while you are connected and does not store them',
    sees: [YES, 'Seals, deadlines, times', NO, NO],
  },
  {
    who: 'The buyer',
    note: 'Gets proposals only after the chain has closed the round',
    sees: [YES, 'All records of the own round', YES, 'After closing, only bids that count'],
  },
  {
    who: 'An invited supplier',
    note: 'Other suppliers stay invisible while the round is open',
    sees: [YES, 'Own records. After closing, all', 'The buyer', 'The requirements'],
  },
  {
    who: 'An auditor with the round receipt',
    note: 'A read-only key for one round. It cannot spend and shows no other round',
    sees: [YES, 'All records of that round', 'The buyer', 'Only files you hand over'],
  },
];

const QUESTIONS = ['That a round exists', 'Records', 'Names and titles', 'Files'];

export function SecurityPage() {
  useTitle('Security and privacy');
  return (
    <div className="page prose">
      <header className="page__head">
        <h1>Security and privacy</h1>
        <p>
          What Zcash guarantees, what our software enforces, where you still rely on someone, and what nobody can
          promise.
        </p>
      </header>

      <section>
        <h2>Who can see what</h2>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Who can see what">
          <table className="views">
            <thead>
              <tr>
                <td />
                {QUESTIONS.map((question) => (
                  <th key={question} scope="col">
                    {question}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {VIEWS.map((view) => (
                <tr key={view.who}>
                  <th scope="row">
                    {view.who}
                    <small>{view.note}</small>
                  </th>
                  {view.sees.map((value, index) => (
                    <td key={QUESTIONS[index]} data-label={QUESTIONS[index]}>
                      {value}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="prose__columns">
        <div>
          <h2>Guaranteed by Zcash</h2>
          <ul className="plain-list">
            <li>A record in a block cannot be edited or removed without redoing the work of the chain after it.</li>
            <li>The memo, the amount and the receiving address of a record are encrypted on the chain.</li>
            <li>
              Every block time is later than the median of the 11 blocks before it. While most miners are honest, a late
              record can be moved back by minutes, not by hours.
            </li>
            <li>A viewing key reads one account. It cannot spend, and it opens no other account.</li>
          </ul>
        </div>
        <div>
          <h2>Enforced by our software</h2>
          <ul className="plain-list">
            <li>Only signed records that name the exact round count. Replayed or forged records do not.</li>
            <li>
              The newest version before the deadline counts. Its number is signed, and earlier ones stay visible as
              replaced.
            </li>
            <li>Proposals are released only when the chain has closed the round.</li>
            <li>
              Files, names and titles are encrypted in the browser. An automated test searches our database for them.
            </li>
          </ul>
        </div>
        <div>
          <h2>Where you rely on someone</h2>
          <ul className="plain-list">
            <li>
              With automatic release, Qalyp holds the encrypted proposal back. If Qalyp and the buyer worked together,
              the buyer could read it early. Suppliers can keep the file instead.
            </li>
            <li>
              Our server reports blocks and times. The result page can compare them with a second source, and the
              command line verifier reads them without us.
            </li>
            <li>The web page itself comes from our server. The source code is open, so you can run your own.</li>
            <li>The buyer decides who is invited. A supplier with two invitations can send two bids.</li>
          </ul>
        </div>
        <div>
          <h2>What nobody can promise</h2>
          <ul className="plain-list">
            <li>A seal does not show who wrote a document, whether it is true, or whether the signer had authority.</li>
            <li>
              A name is what its owner typed, and a matching key is not a verified person. Compare the fingerprints by
              phone.
            </li>
            <li>This is not a qualified timestamp under eIDAS.</li>
            <li>
              Testnet is for demonstrations. Few miners run it, little traffic hides your transactions, and it can be
              reset.
            </li>
          </ul>
        </div>
      </section>

      <section>
        <h2>If something goes wrong</h2>
        <dl className="answers">
          <div>
            <dt>The buyer clears the browser</dt>
            <dd>
              The key of the workspace is gone, and nobody can restore it. Save the key file under{' '}
              <Link to="/rounds">Your rounds</Link>. The records on Zcash stay valid in any case.
            </dd>
          </div>
          <div>
            <dt>An invitation link leaks</dt>
            <dd>
              Whoever has it can read the requirements. The first browser that accepts the link owns it. If that was not
              your supplier, take the invitation back and send a new one.
            </dd>
          </div>
          <div>
            <dt>The server loses its database</dt>
            <dd>
              Receipts still verify. The delivery proof opens a single record, and the audit key opens all records of
              the round, directly from Zcash.
            </dd>
          </div>
          <div>
            <dt>A supplier receives nothing after closing</dt>
            <dd>
              The audit key is released to every supplier at that moment. It shows how many bids arrived and when, so a
              bid cannot be dropped silently.
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

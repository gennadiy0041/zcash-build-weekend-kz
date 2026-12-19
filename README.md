# Qalyp Proof

**Private bids. Verifiable deadlines.**

Qalyp Proof runs sealed competitive bidding for teams that buy work from outside suppliers. The buyer seals the requirements and every supplier seals an offer. The seals are recorded in shielded Zcash transactions before the deadline. Afterwards anybody who holds a receipt can check that a document did not change and that a bid was on time, without having to trust the buyer, the supplier or us.

![The start page. One changed character, $19,000 instead of $15,000, gives a completely different seal.](docs/images/start-page.png)

> Work in progress until submission. The sample round in `demo/round` is being recorded on testnet on 19 December 2026 and is added when it has closed.

| | |
| --- | --- |
| **Category** | III. Records & Verification |
| **Also entered** | Overpay "Open for Business": accepts shielded ZEC and uses Overpay's inference API |
| **Network** | Zcash testnet. Every record is a real transaction, and there is no simulated mode |
| **Licence** | MIT, see [LICENSE](LICENSE) |
| **Version for review** | The commit hash in the submission form |

## Check it in two minutes

You need Node.js 22.13 or newer and an internet connection. No wallet, no coins, no account and no Qalyp server.

```bash
git clone https://github.com/gennadiy0041/zcash-build-weekend-kz.git
cd zcash-build-weekend-kz
npm install

# The quote as the supplier sealed it: $15,000
npm run verify -- demo/round/quote-receipt.json demo/documents/original/proposal.pdf

# The same file name, the same size, one byte changed: $19,000
npm run verify -- demo/round/quote-receipt.json demo/documents/modified/proposal.pdf

# Every record of that round, read from Zcash with its read-only audit key
npm run verify -- demo/round/round-receipt.json --records
```

The first command ends with **VERIFIED**, the second with **CHANGED AFTER SEALING**. Both read the same record from Zcash testnet at that moment. The round, its documents and its receipts are in [`demo`](demo). The organisations are invented, the transactions are real.

To see the same in the browser, continue with [Installation](#4-installation) and open the page "Demonstration".

## 1. Team

* **Name:** Gennady Kozlov, team "Enactus Myrzakhmetov", Kokshetau, Kazakhstan
* **Role:** works alone on product, design, development, testing and the demo

## 2. Project description

### What problem does it solve?

When a company, a foundation or a DAO asks for offers, everybody has to trust the inbox of the buyer. Three things go wrong in practice:

* **Records of the deadline are not reliable.** The national auditor of India found 228 bids in one state portal that were recorded after closing time ([report](https://cag.gov.in/webroot/uploads/download_audit_report/2025/Report-of-the-CAG_e-Procurement_Government-of-Odisha-068d4e08b303b21.95073538.pdf)).
* **Prices leak before the deadline.** A study of 600,000 Russian procurement auctions estimates that bids leaked in about 9% of them ([paper](https://arxiv.org/abs/1903.00261)).
* **Documents change afterwards.** A price or a support period can be edited in a PDF without any visible trace, and then it is one word against the other.

### Who is it for?

Open-source foundations, grant programmes, Web3 organisations and other businesses that choose contractors by competitive offers a few times a year, and have no tender department. [docs/BUSINESS.md](docs/BUSINESS.md) names the first customers that we want to approach, the prices, the competitors and the costs of a round.

### How does it work?

1. **The buyer** adds the requirements and a deadline. The browser encrypts the files, computes a salted commitment ("seal") and signs it. The seal goes to Zcash in the memo of a shielded payment.
2. **Each supplier** gets a private link. The browser decrypts the requirements and checks them against the seal before the supplier writes an offer.
3. **The supplier** seals the proposal against these exact requirements and keeps a private receipt. Revisions are allowed, and every version stays on record.
4. **The chain closes the round.** When the median time of the last 11 blocks has reached the deadline, no later block can contain an on-time bid. Only then does the server release the encrypted proposals.
5. **Anybody with a receipt** can verify: in the browser, or on the command line without our server.

A result never is a single score. It answers four questions separately, and every fact names its source:

| Check | Question |
| --- | --- |
| Document integrity | Are these files byte for byte the sealed ones? |
| Blockchain inclusion | Is the seal in a Zcash block, and how deep? |
| Deadline compliance | Is the time of that block before the sealed deadline? |
| Identity | Did the key that accepted the invitation sign it? We never claim to know the person |

### What works now

Everything above, end to end, on testnet. Also: replaced, late, missing, conflicting and forged records are recognised, proposals can be released automatically or opened by the supplier, records can be paid by our relay or from any wallet with a payment link, reports can be exported as PDF and JSON, rounds can be paid in shielded ZEC, and an optional AI review finds unclear terms before sealing. After a restart or the loss of the database, receipts still verify from the chain.

## 3. Zcash integration

### Why Zcash and not a database?

A database proves what its owner says. The owner can change an entry, or the clock. A public chain such as Bitcoin or Ethereum fixes that, but it shows competitors who bids, how often and when. A shielded memo is an independent, dated record that only the participants of the round can read.

### How is Zcash used?

| Zcash feature | What it does here | Code |
| --- | --- | --- |
| Shielded transactions (Ironwood) with memos, ZIP 302 | Carry the signed seal of the requirements and of each bid | [memo.ts](src/protocol/memo.ts), [relay.ts](src/server/relay.ts) |
| One ZIP 32 account for each round | Every record of a round arrives in one inbox, so a supplier cannot hide a second version | [setup.ts](src/cli/setup.ts), [records.ts](src/protocol/records.ts) |
| Unified full viewing keys, watch-only wallet | The server and the auditor read records but can never spend. The viewing key of a round is released to its suppliers after closing | [reader.ts](src/server/chain/reader.ts), [audit.ts](src/server/chain/audit.ts) |
| Block times and the median-time rule of consensus | Decide whether a bid was on time and when the round is closed | [clock.ts](src/server/chain/clock.ts) |
| Disclosure of a single output, after the idea of ZIP 311 | A receipt proves to anyone that this one record reached the buyer's address, without a viewing key | [disclosure](src/disclosure) |
| Payment links and QR codes, ZIP 321 | Parties can pay for their own records. Customers pay for rounds | [zip321.ts](src/protocol/zip321.ts) |
| A fresh diversified address for each order | Payments are matched by address, and two customers cannot be linked | [billing.ts](src/server/billing.ts) |

**Libraries and services:** [`@zcashlabs/zcash.js`](https://www.npmjs.com/package/@zcashlabs/zcash.js) 2.0.1 (the Rust wallet as WebAssembly), a public lightwalletd server (`testnet.zec.rocks`), the block explorer ZecBlock as an optional second source. The idea of commitments in memos is described as [memo stones](https://appliedzcash.com/patterns/memo-stones/) in Applied Zcash. [docs/PROTOCOL.md](docs/PROTOCOL.md) has the complete specification.

### Who guarantees what?

| Guaranteed by Zcash | Enforced by our software | Depends on somebody else | Experimental |
| --- | --- | --- | --- |
| A mined record cannot be edited or removed without redoing the work after it. Memo, amount and receiver are encrypted. A block time is later than the median of the 11 blocks before it. A viewing key cannot spend | The format and signature of records, the rule that the latest on-time bid counts, recognition of changes, release of proposals after closing | The light wallet server reports blocks. Miners write the times. The operator keeps encrypted proposals until closing, unless the supplier keeps them. The AI provider reads the text that a buyer approved for a review | Our implementation of delivery proofs. It is tested with official vectors and real transactions, but not audited |

### What remains private, and who can access it?

Titles, names, file names, prices and documents are encrypted in the browser and never reach the server in readable form. An automated test searches all traffic, the database and the memos for them. An outsider sees only that some shielded transaction happened. The buyer sees during the round that a bid arrived, but not its contents. Suppliers do not see each other until the round has closed, and then only the number, the times and the public keys. [docs/SECURITY.md](docs/SECURITY.md) lists every observer, the metadata that leaks and the weaknesses that we know.

## 4. Installation

### Prerequisites

* Node.js 22.13 or newer. 22.23.4, 24.22.1 or newer is recommended, because the wallet library warns about a known vulnerability in older versions.
* npm and Git. Nothing else: no Rust, no Docker, no local Zcash node.
* Windows, macOS or Linux. All three are tested in [CI](https://github.com/gennadiy0041/zcash-build-weekend-kz/actions).
* Outgoing HTTPS connections to `testnet.zec.rocks`.

### Dependencies

`npm install` fetches everything. The main ones are zcash.js (wallet), Hono (HTTP), React (interface), Noble and HPKE (cryptography), Zod (validation) and pdf-lib (reports). SQLite is part of Node.js.

### Steps

```bash
npm install
npm run setup
```

The setup creates testnet keys in the folder `.data`: viewing keys for the server, and a small relay wallet that pays for records. It prints the address of the relay wallet. To let the server pay for records, send free test coins to it from the [testnet faucet](https://faucet.testnet.valargroup.dev). This is optional: without coins the demonstration, the verification and records from your own wallet still work. Once the coins have arrived, `npm run wallet -- relay split 5 0.02` divides them into five parts, so that several records can be sent at the same time.

## 5. Running the project

```bash
npm start
```

Open <http://localhost:8787>. The status at the top right turns green when the server has read the chain, usually after a few seconds.

### Configuration

Every setting is optional. Copy [`.env.example`](.env.example) to `.env` to change one.

| Variable | Meaning | Default |
| --- | --- | --- |
| `QALYP_DATA_DIR` | Folder for keys and the database. Better outside the repository | `.data` |
| `PORT`, `HOST`, `PUBLIC_URL` | Where the server listens, and its public address | `8787`, `127.0.0.1` |
| `LIGHTWALLETD_URL` | Light wallet server for testnet | `https://testnet.zec.rocks:443` |
| `BILLING` | `off` removes all charges, for example on your own server | `on` |
| `RELAY_DAILY_RECORDS` | Records that the relay pays for within 24 hours | `200` |
| `TRUST_PROXY` | `on` behind a reverse proxy | `off` |
| `OVERPAY_TOKEN` | Enables the AI review. Create a key with a small limit at [overpay.com](https://overpay.com/account/api_keys) | empty |
| `OVERPAY_MODEL`, `OVERPAY_MAX_CENTS` | Model, and the hard limit for one review | Claude Sonnet, `25` |

### All commands

| Command | What it does |
| --- | --- |
| `npm start` | Builds the interface and starts the server |
| `npm run dev` | Development mode with reload, on port 5173 |
| `npm run setup` | Creates keys. Existing ones stay as they are |
| `npm run verify -- <receipt> <files>` | Checks files against Zcash without our server. `--records`, `--pdf`, `--json` |
| `npm run wallet -- <name> <command>` | A small testnet wallet for trying payments |
| `npm test`, `npm run test:live`, `npm run typecheck` | See below |

With Docker: `docker build -t qalyp-proof .` and `docker run -p 8787:8787 -v qalyp:/data qalyp-proof`.

## 6. Testing

### Automated

| Command | What it checks | Expected result |
| --- | --- | --- |
| `npm test` | About 150 tests without network: protocol, encryption, complete rounds over HTTP with a controllable clock, restarts, payments, the published sample round | All pass in about 10 seconds |
| `npm run test:live` | Reads the sample round from the real testnet with its audit key and with a delivery proof. Spends nothing | 3 tests pass in less than a minute |
| `npm run typecheck` | TypeScript in strict mode | No output |

### By hand, without coins

Open **Demonstration** and try each trick. Every result compares a file with a record that is on Zcash testnet:

| Trick | Expected result |
| --- | --- |
| Change nothing | Verified |
| Raise the price, $15,000 to $19,000 | Changed after sealing |
| Ask for more support, 30 days to 90 days | Changed after sealing |
| Bid after the deadline | Sealed after the deadline |
| Show an older version | Replaced by a later bid |
| Invent a record | No record on Zcash |
| Use a file of your own | Changed after sealing |

### By hand, a complete round of your own (about 12 minutes)

1. Fund the relay wallet as described above, or use your own testnet wallet with the payment links.
2. **Rounds → Open a round.** Add `demo/documents/original/requirements.pdf`, choose "In 10 minutes" and seal. After about a minute the record is in a block.
3. **Invite a supplier** and open the link in a second browser or a private window. Accept, add `demo/documents/original/proposal.pdf` and seal. Save the receipt.
4. Wait for the deadline. The state changes to "Closing", and about three minutes later the chain closes the round.
5. As the buyer, select the supplier, then **Open and verify the proposal**. Expected: **Verified**. Download the report.
6. Open **Verify**, drop the receipt and `demo/documents/modified/proposal.pdf`. Expected: **Changed after sealing**.
7. Restart the server and repeat step 6. The result is the same, because it is read from the chain.

### Records of the sample round on testnet

The transaction IDs of the sample round are listed here as soon as the round has closed.

## 7. Project limitations

* **Testnet only.** The code has not been audited. Testnet coins have no value, and the network can be reset. Do not use it for a binding tender.
* **Not a legal timestamp.** It is not a qualified timestamp under eIDAS, and block times can be off by minutes. Results close to the deadline say so.
* **Not a full procurement suite.** No scoring, no questions and answers, no award letters.
* **Keys live in the browser.** A buyer who loses the browser data and has no key file cannot open proposals any more.
* **Automatic release needs trust in the operator** not to hand an encrypted proposal to the buyer early. Suppliers can keep the proposal and open it themselves instead.
* **128 rounds for each installation**, because each round uses an account that the setup prepares.
* **Planned and not built:** packs of rounds, team plan with roles and API, mainnet.
* **Nothing is simulated in the product.** A controllable chain exists only in `tests/support` for automated tests. Prices on testnet are a tenth of the list price.

More in [docs/SECURITY.md](docs/SECURITY.md).

## 8. Demo

* **Video:** added before submission
* **Application:** not deployed. It runs locally as described above

## Existing work, reused code and AI assistance

**Before Build Weekend** (18 December 2026) this repository contained only a placeholder README, `.gitignore` and the licence. All product code was written after the start on 19 December, 11:00 UTC+5. The commit history shows it.

**AI assistance.** The product was designed and programmed with Claude (Anthropic) in Claude Code. The AI wrote most of the code, the tests, the sample documents and the documentation. Gennady Kozlov chose the problem and the market, set the requirements and limits, approved every external action, tested the product and is responsible for it.

**Third-party code and data:**

| What | Licence |
| --- | --- |
| npm packages in [package.json](package.json), unmodified | MIT, Apache 2.0, BSD or ISC, each in its package |
| Fonts Atkinson Hyperlegible, Golos Text, Source Serif 4, Hanken Grotesk, Spectral, IBM Plex Sans | SIL Open Font License 1.1 |
| Official Zcash test vectors in `tests/vectors` | MIT or Apache 2.0 |

The sample organisations, the library "libfarthing" and their documents are invented.

## Documentation

* [docs/PROTOCOL.md](docs/PROTOCOL.md): formats, rules, proofs
* [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): parts, decisions, data
* [docs/SECURITY.md](docs/SECURITY.md): privacy, trust assumptions, known weaknesses
* [docs/BUSINESS.md](docs/BUSINESS.md): customers, prices, competitors, unit economics
* [docs/OVERPAY.md](docs/OVERPAY.md): how the project uses Overpay

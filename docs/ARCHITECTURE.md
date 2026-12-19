# Architecture

One Node.js process serves a web application and an HTTP API, reads Zcash testnet with viewing keys, and keeps its state in one SQLite file. There is no other service to install. Everything confidential happens in the browsers of the buyer and the suppliers.

```mermaid
flowchart LR
  subgraph B[Buyer's browser]
    B1[Documents, title, names<br/>workspace secret]
  end
  subgraph S[Supplier's browser]
    S1[Proposal, signing key<br/>private receipt]
  end
  subgraph Q[Qalyp server]
    Q1[HTTP API] --- Q2[(SQLite<br/>ciphertext, public keys, memos)]
    Q3[Monitor<br/>viewing keys only] --- Q2
    Q4[Relay<br/>small hot wallet] --- Q2
  end
  Z[(Zcash testnet<br/>shielded records)]
  O[Overpay<br/>AI inference]
  V[Verifier<br/>browser or command line]
  B1 -- "encrypted package, signed record" --> Q1
  S1 -- "encrypted proposal, signed record" --> Q1
  Q4 -- "shielded payment with memo" --> Z
  S1 -. "or from an own wallet, ZIP 321" .-> Z
  Z -- "blocks" --> Q3
  Z -- "blocks" --> V
  Q1 -. "approved text only" .-> O
```

## Parts

| Folder | What it does | Depends on |
| --- | --- | --- |
| [`src/protocol`](../src/protocol) | Manifests, commitments, signed memos, receipts, rules of a round, the verification itself. Pure functions without network access | Nothing in this repository except `disclosure` |
| [`src/disclosure`](../src/disclosure) | Opens one output of a raw Orchard or Ironwood transaction with a delivery proof | Nothing |
| [`src/client`](../src/client) | What a buyer, a supplier and a verifier do: encrypt, sign, call the API, check the answer. Also creates PDF reports | `protocol`, `shared` |
| [`src/shared`](../src/shared) | Types of the HTTP API | `protocol` |
| [`src/server`](../src/server) | API, database, reading the chain, sending records, payments, AI review | `protocol`, `disclosure`, `shared` |
| [`src/web`](../src/web) | User interface in React | `client`, `protocol`, `shared` |
| [`src/cli`](../src/cli) | Setup, test wallet, independent verifier | `server/chain`, `client`, `protocol` |
| [`demo`](../demo) | The public sample round with its documents, and the scripts that made them | `client`, `server/chain` |

The same `protocol` and `client` code runs in the browser, on the command line and in the tests. A result on the website and a result of `npm run verify` therefore follow the same rules. They can differ in three things:

* **Who reads the blocks.** On the website the server does, on the command line your own device. Every report names the reader.
* **What can be read.** A server that does not follow the round opens only the records for which the receipt has delivery proofs. The result then says "Sealed on time" and not "Verified", because a newer version would stay unseen.
* **Invitations.** Only the server of the round knows which keys have accepted an invitation. The command line can say whether a key signed, but not whether it was invited.

## A round, step by step

```mermaid
sequenceDiagram
  autonumber
  participant B as Buyer's browser
  participant Q as Qalyp server
  participant Z as Zcash testnet
  participant S as Supplier's browser
  B->>Q: reserve a round account
  Q-->>B: record address of this round
  Note over B: manifest, salt, commitment, signature
  B->>Q: encrypted package, signed record
  Q->>Z: shielded payment with the record as memo
  B->>S: private link with the key after the # sign
  S->>Q: download the package
  Note over S: decrypt, recompute the seal,<br/>compare it with the record
  S->>Q: proposal encrypted to the buyer, signed record
  Q->>Z: shielded payment with the record as memo
  Z-->>Q: blocks, read with the viewing key of the round
  Note over Q,Z: median time of 11 blocks >= deadline,<br/>10 confirmations: the round is closed
  Q-->>B: encrypted proposals that count
  Q-->>S: audit key
  Note over B: decrypt, verify, report
```

## Decisions and their reasons

**zcash.js instead of a node or a command line wallet.** [`@zcashlabs/zcash.js`](https://www.npmjs.com/package/@zcashlabs/zcash.js) brings the Rust wallet as WebAssembly. `npm install` is the complete setup on Windows, macOS and Linux. We use its watch-only wallet for reading and a spending wallet only for the relay. At the time of writing the library does not accept the protocol revision `v0.7.0` that public lightwalletd servers report, so [`lightwalletd-compat.ts`](../src/server/chain/lightwalletd-compat.ts) translates this single field.

**No trust in our own database.** Every fact about a record comes from the chain. The table with received payments is a cache that is deleted at each start and filled again from Zcash. A test restarts the server with an empty cache and expects the same verdicts.

**One ZIP 32 account per round.** It gives every round an address of its own and a viewing key that shows this round only. Suppliers cannot hide additional versions, because every record of the round arrives in the same inbox. The price is a limit: the setup prepares 128 accounts, and `npm run setup -- --rounds 512` adds more.

**Viewing keys on the server, spending keys outside.** `npm run setup` derives all accounts from a seed in `offline/registry-seed.json`. The server never reads this file, so it can be moved away. A thief on the server could spend the small relay wallet and the prepaid AI credit, and nothing else.

**A record is sent until it is too late, not a fixed number of times.** When a payment fails, the relay waits 10 seconds, then 20, 40 and so on up to 5 minutes, and repeats it until the deadline of the round. Each record has an idempotency key, and a transaction that was sent is recognised on the chain. A crash in the wrong second can still cause a second payment. The record then counts once. Meanwhile the page offers a payment link for any other wallet. A version that was replaced before it was sent is dropped from the queue.

**A missing record means something only after a complete reading.** After a restart, or when the light wallet server is behind, the server does not know yet what has arrived. Until it has read the round up to its closing block, the pages say so, verifications get no answer, and nothing is deleted.

**The chain closes the round, not our clock.** The server keeps proposals locked until the median time of 11 blocks has reached the deadline and the newest of them has 10 confirmations ([`clock.ts`](../src/server/chain/clock.ts)). Then consensus rules out any further on-time block, and no short reorganisation can change that. The price is a wait of about seven minutes. We accept it, because a released price cannot be taken back.

**Polling instead of events.** The monitor reads new blocks every 8 seconds and the pages ask every 6 seconds. With blocks every 25 seconds on testnet this is fast enough, and the same loop repairs everything after a restart or a lost connection. The server even starts without a connection: the pages and the saved sample round work, and the rest follows when the light wallet server answers.

**SQLite from the Node.js standard library.** `node:sqlite` needs no native build step. One file also makes backups simple.

## Data and secrets

| Where | What | If it is lost or stolen |
| --- | --- | --- |
| Buyer's browser | Workspace secret | Lost: the buyer cannot open proposals any more. Save the key file. Stolen: the rounds of this workspace can be read |
| Supplier's browser | Signing key, receipts | Lost: the receipt file still proves the bid. Stolen: somebody could seal a newer version until the deadline |
| `registry.json` | Viewing keys of all rounds | Stolen: seals, deadlines and times can be read, no names and no documents |
| `offline/registry-seed.json` | Spending key of the round and billing accounts | Not needed by the server. Keep it offline |
| `wallets/relay.json` | Hot wallet for sponsored records | Stolen: its small balance is gone |
| `qalyp.db` | Ciphertext, public keys, memos, orders, and the answers of AI reviews for 24 hours | Lost: receipts still verify from the chain, but encrypted proposals that were not released yet are gone. Stolen: ciphertext, and the AI answers of the last day |
| `used-accounts.json` | Numbers of the round accounts that were used | Keep it together with `registry.json`. Without it the server could use an old address again |

All of this lives in `QALYP_DATA_DIR`, outside version control.

## Tests

| Folder | What it covers |
| --- | --- |
| `tests/protocol` | Commitment (with a vector from an independent Python program), memo format, signatures, rules of a round, every verdict, encryption, ZIP 321. `attacks.test.ts` repeats the attacks listed in [SECURITY.md](SECURITY.md) |
| `tests/disclosure` | Delivery proofs against official Zcash test vectors |
| `tests/server` | Complete rounds over HTTP, restarts, late and replaced bids, access rights, payments, the relay, abuse limits. A canary test searches all traffic, the database and the chain for readable words of the deal |
| `tests/client` | PDF reports |
| `tests/demo` | The published sample round: its receipts, files and saved evidence give the verdicts that the README names |
| `tests/browser` | A complete round in Chrome or Edge: buyer, supplier and outsider in three browser profiles, then an accessibility check of every page with axe-core. Run with `npm run test:browser` |
| `tests/live` | The sample round again, read from the real testnet with the audit key and with delivery proofs. Run with `npm run test:live`, because it needs the network |

Server tests use a chain with a controllable clock ([`test-server.ts`](../tests/support/test-server.ts)). Where a test needs real transactions, [`shielded-chain.ts`](../tests/support/shielded-chain.ts) builds them with the note encryption of Zcash. Both exist only in the test folder. The product has no simulated mode.

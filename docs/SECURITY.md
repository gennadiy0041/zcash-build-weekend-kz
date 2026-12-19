# Security and privacy

This page says what is private, who can see what, whom you still have to trust, and which weaknesses we know. It describes version 1.0 on Zcash testnet. The code has not been audited. Do not use it for a binding tender.

## What we collect

No account, no email address, no cookies, no analytics. The server keeps ciphertext, public keys, hashes, signed records, deadlines, orders and times. Network addresses are used in memory for rate limits and are neither stored nor logged.

There is one exception to "ciphertext only". The answer of a paid AI review can quote the text that the buyer approved for it. The server keeps this answer readable for 24 hours, so that the buyer does not lose it by closing the page, and then empties it. The text itself is not stored.

Titles, names of companies, file names, prices and documents are encrypted in the browser. `tests/server/flow.test.ts` runs a complete round and then searches every request, every response, the database file and all memos for words of the deal. It must find none.

## Who can see what

| Observer | Learns | Does not learn |
| --- | --- | --- |
| Anyone who watches Zcash | That a shielded transaction happened, its time, size and fee | Sender, receiver, amount, memo, and that it belongs to a bidding round |
| The light wallet server (`testnet.zec.rocks`) | The network address of the Qalyp server, which transactions it downloads in full and which it sends | Keys, memos, names, documents |
| The Qalyp server | Number and times of rounds, invitations and records, deadlines, public keys, size of encrypted files, network addresses while connected | Titles, names, file names, prices, documents, salts |
| The buyer while the round is open | Which invitation was accepted, and that a record arrived | The contents of any bid |
| The buyer after closing | Proposals that count, all records of the round | Contents of late and replaced bids |
| An invited supplier | The requirements, the buyer's name, own records. After closing all records: number, times, public keys | Names and contents of other bidders |
| Holder of the audit key | All records of one round | Other rounds, names, documents. Cannot spend |
| Holder of a delivery proof | One record: its address, amount and memo | Every other record |
| Overpay and the model provider | The text that a buyer pasted and approved for a review | Anything else. Files are never sent. They see our server, not the buyer |
| ZecBlock | Only when you press "Ask a second source": your network address and a block number | Which transaction you are interested in |

## Who guarantees what

**Zcash:** a mined record cannot be edited or removed without redoing the work of the following blocks. Memo, amount and receiver are encrypted on the chain. Every block time is later than the median of the 11 blocks before it. A viewing key reads one account and cannot spend.

**Our software:** only signed records that name the exact round count. The latest on-time record wins. Replayed records are ignored. Proposals are released when the chain has closed the round. These rules are not enforced by Zcash, which does not run application code.

**Other parties:** the light wallet server delivers blocks, miners write the block times, and the operator of a Qalyp server keeps encrypted proposals until closing.

**Nobody:** that a document is true, who wrote it, whether the signer had authority, or which person holds a key.

## Attacks with a regression test

We attacked our own first version before release, and several attempts worked. Each one is fixed, and a test repeats the attack ([`tests/protocol/attacks.test.ts`](../tests/protocol/attacks.test.ts), [`tests/server/attacks.test.ts`](../tests/server/attacks.test.ts)).

| Attempt | What happens now |
| --- | --- |
| A supplier writes a later deadline into the own receipt, so that a late bid looks punctual | "Round terms not confirmed". A bid needs the buyer's own record of the round on Zcash |
| A supplier sends the buyer another offer, or an older version, instead of the sealed one | The buyer's browser refuses a receipt that is not the one of the record that counts |
| A supplier adds a file after the deadline | "Changed after sealing", and the file is named as not sealed |
| A supplier replays an own old record to bring a replaced price back | The copy is ignored, the newer bid counts |
| Somebody copies a record of another round of the same buyer into this one, to make the buyer look dishonest | Ignored. The buyer has a different signing key in every round |
| An outsider seals the round first, with the buyer's commitment | Ignored. Only the key of the buyer can seal the round |
| An outsider copies a bid | The delivery proof may open any copy, the first one decides about the time |
| The buyer asks for the signed record of a version that a supplier has abandoned | The server does not hand it out before closing |
| A buyer signs a bid in the name of a supplier | "Signed by an unexpected key" |
| A malformed record is sent to the address of a round | Ignored, and it cannot break the page |

## Trust assumptions

1. **Early release.** With automatic release the operator holds proposals that are encrypted to the buyer. An operator who works together with the buyer could hand one over before the deadline. A supplier who does not accept this chooses "Keep it and open it myself". Then nothing is uploaded before closing. The other side of that choice: such a supplier can refuse to open the bid later. Buyers should state in their terms that an unopened bid is void.
2. **Reported blocks.** The website shows blocks as our server reads them. The result page compares one block with a second source on request, and `npm run verify` reads the chain from a light wallet server of your choice, without us.
3. **Delivered code.** The website itself comes from the operator. A malicious operator could deliver code that leaks secrets. The software is open source, so you can run your own copy.
4. **Sending records.** Sponsored records are paid by the operator, who could delay them. The record is signed, so it cannot be changed. Any party can pay for a record from an own wallet instead. If our relay cannot send a record, it keeps trying until the deadline, and the page offers the payment link at once.
5. **Invitations.** The buyer decides who is invited. Somebody with two invitations can submit two bids. The register shows both.
6. **Time.** Block times can differ from real time by minutes. Results within 15 minutes of the deadline carry a note. On testnet two mining pools found almost all blocks of the day before this release.

## Known weaknesses

* **Secrets in the browser.** The workspace secret and the signing key are in `localStorage`. Malware or a hostile browser extension can read them. We load no third-party scripts, and a strict content security policy blocks inline code and foreign origins.
* **Links are keys.** Whoever has an invitation link can read the requirements and can accept first. Send it through a channel that you trust. The buyer can take back an invitation until a bid is sealed.
* **File sizes.** The server sees the size of an encrypted proposal. We do not pad it.
* **Small anonymity set.** Testnet had about 14 shielded transactions per hour when we measured. Somebody who knows the deadline could guess that some of them belong to the round. Our wallet library also pays a higher fee than current wallets, which makes its transactions easier to recognise.
* **Viewing keys on the server.** A thief of `registry.json` can read seals, deadlines and times of all rounds. No name or document.
* **Delivery proofs** are our own implementation of an idea from a draft standard. Tested, not audited.
* **No recovery.** A buyer who loses the workspace key cannot open proposals any more. The key file is the only backup.
* **Testnet can be reset.** Then all records disappear.
* **Node.js.** The wallet library asks for Node.js 22.23.4, 24.22.1 or newer because of CVE-2026-111497. Older versions work but print a warning.

## Legal value

A record is evidence that a fingerprint existed when a block was mined. It is not a qualified electronic timestamp under Regulation (EU) No 910/2014 (eIDAS) and we have no opinion from a lawyer about its weight in court. A round can settle a dispute only if the terms of the buyer say so.

## Operating a server

* Run `npm run setup`, then move `offline/registry-seed.json` to a place that is not connected to the server.
* Keep `QALYP_DATA_DIR` outside the repository. `.env`, databases and key files are in `.gitignore`.
* Keep only a small balance in the relay wallet. `RELAY_DAILY_RECORDS` limits what visitors can spend in a day.
* Behind a reverse proxy set `TRUST_PROXY=on`, and serve the site over HTTPS. Browsers refuse the cryptography functions on plain HTTP, except on `localhost`.

## Reporting a problem

Open an issue on GitHub that says only that you found a security problem, and we will arrange a private channel. Do not publish details, real bids or keys.

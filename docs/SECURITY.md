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
| The light wallet server (`testnet.zec.rocks`) | The network address of the Qalyp server, which transactions it downloads in full and which it sends. From somebody who runs `npm run verify`: the network address, the transactions in the receipt and, if the receipt has the audit key, all transactions of the round. So it can learn which of them belong together. `--proofs-only` asks for those in the receipt only, and `LIGHTWALLETD_URL` can name a server of your own | Keys, memos, names, documents |
| The Qalyp server | Number and times of rounds, invitations and records, deadlines, public keys, size of encrypted files, network addresses while connected | Titles, names, file names, prices, documents, salts |
| The buyer while the round is open | Which invitation was accepted, how many versions were sealed and when they arrived | The contents of any bid |
| The buyer after closing | Proposals that count, all records of the round | Contents of late and replaced bids |
| An invited supplier | The requirements, the buyer's name, own records. After closing all records: number, times, public keys | Names and contents of other bidders |
| Holder of the audit key | All records of one round | Other rounds, names, documents. Cannot spend |
| Holder of a delivery proof | One record: its address, amount and memo | Every other record |
| Overpay and the model provider | The text that a buyer pasted and approved for a review | Anything else. Files are never sent. They see our server, not the buyer |
| ZecBlock | When you press "Ask a second source": your network address and a block number. When you follow a link "on ZecBlock": also the transaction | Anything else |
| Kraken and CoinGecko | That a Qalyp server asks for the price of ZEC | Anything about rounds, buyers or suppliers |

## Who guarantees what

**Zcash:** a mined record cannot be edited or removed without redoing the work of the following blocks. Memo, amount and receiver are encrypted on the chain. Every block time is later than the median of the 11 blocks before it. A viewing key reads one account and cannot spend.

**Our software:** only signed records that name the exact round count. Of the on-time bids of a supplier the one with the highest version counts. Replayed records are ignored. Proposals are released when the chain has closed the round with a settled block. These rules are not enforced by Zcash, which does not run application code.

**Other parties:** the light wallet server delivers blocks, miners write the block times, and the operator of a Qalyp server keeps encrypted proposals until closing.

**Nobody:** that a document is true, who wrote it, whether the signer had authority, or which person holds a key.

## Attacks with a regression test

We attacked our own first version before release, and several attempts worked. Each one is fixed, and a test repeats the attack ([`tests/protocol/attacks.test.ts`](../tests/protocol/attacks.test.ts), [`tests/server/attacks.test.ts`](../tests/server/attacks.test.ts)).

| Attempt | What happens now |
| --- | --- |
| A supplier writes a later deadline into the own receipt, so that a late bid looks punctual | "Round terms not confirmed". A bid needs the buyer's own record of the round on Zcash |
| A late supplier seals a complete round of its own at the same address, with the same names, a later deadline and an own "buyer" key | "Round terms not confirmed". The first round at an address counts, and the report shows the key of the buyer for comparison |
| A receipt carries the viewing key of another account with more convenient records | The command line derives the address from the key and ignores a key that does not fit |
| A supplier or a buyer names a later start for the search, so that earlier records stay hidden | The start in a receipt is only a hint. The search begins at the first block of the protocol |
| A buyer has read the prices, seals the round again with a later deadline and lets a friend bid | "Conflicting versions" for the friend. Bids for the first version stay verified |
| A name contains control codes that clear the terminal, or marks that reverse the text, so that a late bid is displayed as verified | The receipt is refused. The website removes such characters before sealing |
| The newest blocks are replaced after the prices were released, and a bid becomes punctual | A round closes only when its closing block has 10 confirmations |
| A supplier sends the buyer another offer, or an older version, instead of the sealed one | The buyer's browser refuses a receipt that is not the one of the record that counts |
| A supplier adds a file after the deadline | "Does not match the seal", and the file is named as not sealed |
| A supplier sealed two files with two prices and lets them change names after closing | "Does not match the seal". The buyer gets every file under its sealed name |
| A supplier overwrites the opened proposal when the number of bids is known | Refused. What the buyer can read stays as it is |
| Somebody sends an older bid record after the newer one, to bring a replaced price back: the supplier, the buyer, a miner who turns two records around, or our own relay after a network error | The newer bid counts, because its higher version number is part of the signed record |
| Somebody copies a record of another round of the same buyer into this one, to make the buyer look dishonest | Ignored. The buyer has a different signing key in every round |
| A supplier seals the round before the buyer does | Nobody learns the address before the buyer's record is in a block. Later round records with other keys are ignored |
| A record is paid to another address of the round account, where no delivery proof can show it | Does not count |
| An outsider copies a bid | The delivery proof may open any copy, the first one decides about the time |
| The buyer asks for the signed record of a version that a supplier has abandoned, as the buyer or through the invitation link, which the buyer wrote | The server shows bids only to the browser that accepted the invitation |
| A buyer signs a bid in the name of a supplier | "Signed by an unexpected key" |
| Somebody opens a round in the name of a known foundation | Nobody can prevent that. The result shows the key of the buyer, and whoever enters the key that the foundation has published gets "Signed by an unexpected key" |
| A malformed record is sent to the address of a round | Ignored, and it cannot break the page |
| A record starts with an invisible byte order mark, so that a delivery proof shows it and the register of the buyer does not | No record for either of them. Both read a memo byte for byte |
| A payment to a round arrives in a kind of transaction that our code cannot open, to stop the server from reading | The record counts as the wallet library reads it, without a delivery proof. A round with a problem never stops the others |
| The connection fails while the server restarts, or the light wallet server is hours behind | The page says that the round is not read yet. Nothing is verified, and no proposal is deleted |

## Trust assumptions

1. **Early release.** With automatic release the operator holds proposals that are encrypted to the buyer. An operator who works together with the buyer could hand one over before the deadline. If the buyer runs the server, buyer and operator are the same, and the delay protects nobody. A supplier who does not accept this chooses "Keep it and open it myself". Then nothing is uploaded before closing. The other side of that choice: such a supplier can refuse to open the bid later. Buyers should state in their terms that an unopened bid is void.
2. **Reported blocks.** The website shows blocks as our server reads them, and every result says so. The result page compares one block with a second source on request, and `npm run verify` reads the chain from a light wallet server of your choice, without us.
3. **Delivery proofs.** While a round is open, only the server has its viewing key, so only the server can issue the proofs for the receipts. If it refused, the record would still be on Zcash, and everybody with the audit key could read it after closing. Suppliers should save the receipt again when the record is in a block.
4. **Delivered code.** The website itself comes from the operator. A malicious operator could deliver code that leaks secrets. The software is open source, so you can run your own copy.
5. **Addresses.** The operator knows the address of a round before the buyer's record is mined and could put a foreign round there first. That would make the round unusable for everybody to see. It cannot make a wrong bid look right.
6. **Sending records.** Sponsored records are paid by the operator, who could delay them. The record is signed, so it cannot be changed. Any party can pay for a record from an own wallet instead. If our relay cannot send a record, it keeps trying until the deadline, and after a failure or 90 seconds in the queue the page offers the payment link.
7. **Invitations.** The buyer decides who is invited. Somebody with two invitations can submit two bids. The register shows both.
8. **Time.** Block times can differ from real time by minutes. Results within 15 minutes of the deadline carry a note. On testnet two mining pools found almost all blocks of the day before this release.

## Known weaknesses

* **Secrets in the browser.** The workspace secret and the signing key are in `localStorage`. Malware or a hostile browser extension can read them. We load no third-party scripts, and a strict content security policy blocks inline code and foreign origins.
* **Links are keys.** Whoever has an invitation link can read the requirements and can accept first. Send it through a channel that you trust. The buyer can take back an invitation until a bid is sealed.
* **File sizes.** The server sees the size of an encrypted proposal. We do not pad it.
* **Small anonymity set.** Testnet had about 14 shielded transactions per hour when we measured. Somebody who knows the deadline could guess that some of them belong to the round. Our wallet library also pays a higher fee than current wallets, which makes its transactions easier to recognise.
* **Viewing keys on the server.** A thief of `registry.json` can read seals, deadlines and times of all rounds. No name or document.
* **Delivery proofs** are our own implementation of an idea from a draft standard. Tested, not audited.
* **No recovery.** A buyer who loses the workspace key cannot open proposals any more. The key file is the only backup.
* **Testnet can be reset.** Then all records disappear.
* **Public servers can be used up.** Every round takes one of the prepared accounts for good, also when its record is never paid for. We allow 12 rounds a day for each network address, 200 sponsored records and 20 AI reviews a day for all visitors together. Somebody with many addresses could still use up a public server for a day.
* **Node.js.** The wallet library asks for Node.js 22.23.4, 24.22.1 or newer because of CVE-2026-111497. Older versions work but print a warning.

## Legal value

A record is evidence that a fingerprint existed when a block was mined. It is not a qualified electronic timestamp under Regulation (EU) No 910/2014 (eIDAS) and we have no opinion from a lawyer about its weight in court. A round can settle a dispute only if the terms of the buyer say so.

## Operating a server

* Run `npm run setup`, then move `offline/registry-seed.json` to a place that is not connected to the server. The server does not need it and reminds you while it is there. In the container the same file is in the volume under `/data/offline`.
* Keep `QALYP_DATA_DIR` outside the repository. `.env`, databases and key files are in `.gitignore`.
* If the database is lost, keep `registry.json` and `used-accounts.json`. The second file remembers which round addresses were used, and the server never gives one out again. If this file is lost too, start with new keys, because the holder of an old audit key could watch a new round at the same address.
* Keep only a small balance in the relay wallet. `RELAY_DAILY_RECORDS` limits what visitors can spend in a day, and `OVERPAY_DAILY_REVIEWS` does the same for the AI budget.
* Behind a reverse proxy set `CLIENT_ADDRESS_HEADER` to the header in which the proxy reports the address of the visitor, for example `X-Real-IP`. Otherwise all visitors share the limits of one. Serve the site over HTTPS. Browsers refuse the cryptography functions on plain HTTP, except on `localhost`.

## Reporting a problem

Open an issue on GitHub that says only that you found a security problem, and we will arrange a private channel. Do not publish details, real bids or keys.

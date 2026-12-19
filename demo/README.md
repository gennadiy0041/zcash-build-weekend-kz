# The sample round

A complete bidding round that was recorded on Zcash testnet on 19 December 2026. The transactions are real. The organisations, the library "libfarthing" and the documents are invented.

| Folder | Contents |
| --- | --- |
| [`documents/original`](documents/original) | The request for proposals and the quote of Pewter Latch Security, as they were sealed |
| [`documents/modified`](documents/modified) | The same two files with **one byte** changed: 90 instead of 30 days of support, $19,000 instead of $15,000 |
| [`documents/others`](documents/others) | Proposals of the other suppliers |
| [`documents/previews`](documents/previews) | The decisive line of each document as a picture, cut out of the PDF files |
| [`round`](round) | Receipts of all parties, the list of files, and the evidence as it was read from Zcash after the round |

## What happened in the round

The deadline was 19 December 2026, 10:44:00 UTC. Times are the times of the blocks, in UTC.

| Party | Bid | Block | Time | Transaction | Result |
| --- | --- | --- | --- | --- | --- |
| Openwissel Foundation | The requirements | 4,762,022 | 10:03:50 | [`ee35556d…`](https://testnet.zecblock.com/tx/ee35556d6891dbc09e99bde761e8ac01ff67a35300a5801f46c59fc69821ca57) | Sealed 40 minutes before the deadline |
| Pewter Latch Security | $15,000 | 4,762,031 | 10:09:12 | [`6d11f18f…`](https://testnet.zecblock.com/tx/6d11f18fdb66260741db40857ff596af4a1e90206145bcc6a9c384598e194b1e) | On time |
| Ninth Meadow Cooperative | $15,600 | 4,762,040 | 10:13:09 | [`5071996e…`](https://testnet.zecblock.com/tx/5071996ef9a75fa06ae4856458bcce0db8b8babce03c4285266bcff61591707f) | Replaced by the next one |
| Stilling Well Labs | $17,800 | 4,762,055 | 10:18:12 | [`5c1a51c5…`](https://testnet.zecblock.com/tx/5c1a51c58a18e533d58b800a7a08d9872950af13d41b44c15f2c98b70a99accd) | On time |
| Ninth Meadow Cooperative | $14,200 | 4,762,072 | 10:24:06 | [`a1c2d1c2…`](https://testnet.zecblock.com/tx/a1c2d1c2589290f07506f1fe4e768e5499e1109a0e54459cc3982340c9f88255) | On time, this one counts |
| Brass Plummet Engineering | $12,900 | 4,762,454 | 12:54:44 | [`439ef54b…`](https://testnet.zecblock.com/tx/439ef54bec4425c7f53a94c0ce6da00e103b1c0c3cf3ea97c840fe2f466be622) | 2 h 10 min late |
| Linseed Row Audits | Accepted the invitation and sent nothing | | | | No record |

The chain closed the round at block 4,762,132. The late supplier had accepted the invitation and prepared the bid before the deadline, but paid for the record from an own wallet only afterwards. No server of ours can prevent that, and the block time shows it.

A block explorer shows only that a shielded transaction took place. The address, the amount and the memo become readable with the audit key of the round.

## Check it with a wallet that is not ours

Wallet software that can import a testnet viewing key sees the same six records. We did it with [zcash-devtool](https://github.com/zcash/zcash-devtool) of the Zcash project, which contains no code of ours. The audit key is the value of `auditKey.viewingKey` in [`round/round-receipt.json`](round/round-receipt.json):

```bash
zcash-devtool wallet -w audit init-fvk --name audit --fvk <audit key> --birthday 4762005
zcash-devtool wallet -w audit sync
zcash-devtool wallet -w audit enhance
zcash-devtool wallet -w audit list-tx
```

It prints the six transactions of the table with their blocks, times and memos, for example for the quote of Pewter Latch Security:

```
6d11f18fdb66260741db40857ff596af4a1e90206145bcc6a9c384598e194b1e
     Mined: 4762031 (2026-12-19 10:09:12.0 +00:00:00)
  Output 0 (Ironwood)
    Value:   0.00010000 TAZ
    Memo: Memo::Text("QP1.B.4m4Cq6qEKDR1vCKlXW6p_nFw1WPVMXBQ7FLtyY5-3E0.eAKof5ALBmBdWaRWSF9F6arQfQOG0KrXwubHGLQPr1o.8Knuyb…")
```

`eAKof5AL…` is the seal that `npm run verify` computes from the original quote.

A receipt normally stays private, because it contains the random salt of the seal and the audit key of the round. These receipts are published on purpose, so that everybody can repeat the checks.

## How it was made

[`build-documents.ts`](build-documents.ts) writes the PDF files. Running it again gives the same bytes. [`record-round.ts`](record-round.ts) plays the buyer and the five suppliers through the same client code as the website, pays for the round like a customer, sends real transactions and saves the receipts. Nothing in `round` was written by hand.

Do not change the documents. The smallest change breaks the seals, which is the point of the whole project.

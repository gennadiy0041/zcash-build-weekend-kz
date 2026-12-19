# The sample round

A complete bidding round that was recorded on Zcash testnet on 19 December 2026. The transactions are real. The organisations, the library "libfarthing" and the documents are invented.

| Folder | Contents |
| --- | --- |
| [`documents/original`](documents/original) | The request for proposals and the quote of Pewter Latch Security, as they were sealed |
| [`documents/modified`](documents/modified) | The same two files with **one byte** changed: 90 instead of 30 days of support, $19,000 instead of $15,000 |
| [`documents/others`](documents/others) | Proposals of the other suppliers |
| [`documents/previews`](documents/previews) | The decisive line of each document as a picture, cut out of the PDF files |
| [`round`](round) | Receipts of all parties, the list of files, and the evidence as it was read from Zcash after the round |
| [`other-wallet`](other-wallet) | The receipt of a record that another wallet software has sent |
| [`review`](review) | A real answer of the AI review, and the proof of the shielded payment for it |

## What happened in the round

The deadline was 19 December 2026, 14:45:00 UTC. Times are the times of the blocks, in UTC.

| Party | Bid | Block | Time | Transaction | Result |
| --- | --- | --- | --- | --- | --- |
| Openwissel Foundation | The requirements | 4,762,673 | 14:22:53 | [`b6c7cab7…`](https://testnet.zecblock.com/tx/b6c7cab77db31bfaf4dde3c1c39fbcfb10613394388d54dc16bdcc51c3f33c88) | Sealed 22 min 7 s before the deadline |
| Pewter Latch Security | $15,000 | 4,762,678 | 14:25:34 | [`bd42efee…`](https://testnet.zecblock.com/tx/bd42efeeb3068de358ea5c5eda2ca153a1e1cd919e30581a0efc88cb0bc49958) | On time |
| Ninth Meadow Cooperative | $15,600, version 1 | 4,762,684 | 14:28:01 | [`624c0574…`](https://testnet.zecblock.com/tx/624c057457e95473b18936d0fa075b7153a8d55a0c9f2cdc7d980a164198430f) | Replaced by version 2 |
| Stilling Well Labs | $17,800 | 4,762,694 | 14:31:35 | [`0f1247ff…`](https://testnet.zecblock.com/tx/0f1247ff647aeeb44f31841f03a1548de22de0bae7fc58929db2082376210fa4) | On time |
| Ninth Meadow Cooperative | $14,200, version 2 | 4,762,703 | 14:35:34 | [`256007bd…`](https://testnet.zecblock.com/tx/256007bd8e242bd7341e1b1b7ec6529c396f662aa10a499a2f604a2ca6ae3998) | On time, this one counts |
| Brass Plummet Engineering | $12,900 | 4,762,739 | 14:52:22 | [`98a1b195…`](https://testnet.zecblock.com/tx/98a1b19557ba0b390fa5894ced37299c895a898d81454947e02205119930681e) | 7 min 22 s late |
| Linseed Row Audits | Accepted the invitation and sent nothing | | | | No record |

The chain closed the round at block 4,762,731. The late supplier had accepted the invitation and prepared the bid before the deadline, but paid for the record from an own wallet only afterwards. No server of ours can prevent that, and the block time shows it.

A block explorer shows only that a shielded transaction took place. The address, the amount and the memo become readable with the audit key of the round.

## Check it with a wallet that is not ours

Wallet software that can import a testnet viewing key sees the same six records. We did it with [zcash-devtool](https://github.com/zcash/zcash-devtool) of the Zcash project, which contains no code of ours. The audit key is the value of `auditKey` in [`round/round-receipt.json`](round/round-receipt.json):

```bash
zcash-devtool wallet -w audit init-fvk --name audit --fvk <audit key> --birthday 4762660
zcash-devtool wallet -w audit sync
zcash-devtool wallet -w audit enhance
zcash-devtool wallet -w audit list-tx
```

It prints the six transactions of the table with their blocks, times and memos, for example for the quote of Pewter Latch Security:

```
bd42efeeb3068de358ea5c5eda2ca153a1e1cd919e30581a0efc88cb0bc49958
     Mined: 4762678 (2026-12-19 14:25:34.0 +00:00:00)
  Output 1 (Ironwood)
    Value:   0.00010000 TAZ
    Memo: Memo::Text("QP1.B.1.p5r_IvDOMa3TZ8ndwCig3cA-UPfoQOYMZ5aGndaiK_E.j1VWKtWqi_QiNAPfYMtDxPovtCA6VUPvsR5meRWZzlI.7SZPy1…")
```

`j1VWKtWq…` is the seal that `npm run verify` computes from the original quote.

A receipt normally stays private, because it contains the random salt of the seal and the audit key of the round. These receipts are published on purpose, so that everybody can repeat the checks.

## A record sent by a wallet that is not ours

Nobody has to let us send a record. A party can choose "I send it from my own wallet" and gets a payment link (ZIP 321). On 19 December 2026 we opened a round this way and paid the link with zcash-devtool:

```bash
zcash-devtool wallet -w <wallet> pay -i <identity> --payment-uri "zcash:utest19nza…?amount=0.0001&memo=UVAxLlIu…"
```

The wallet printed the memo in clear, so a sender can see what is being recorded. The result is transaction [`ed3c9ca1adf198a7a1ac42f994c9b096c41ccd3496f3482626df25414dc756e4`](https://testnet.zecblock.com/tx/ed3c9ca1adf198a7a1ac42f994c9b096c41ccd3496f3482626df25414dc756e4) in block 4,763,331. Its receipt verifies like any other one. Expected: **SEALED ON TIME** and not VERIFIED, because this receipt has a delivery proof and no audit key, so other versions would stay unseen:

```bash
npm run verify -- demo/other-wallet/round-receipt.json demo/documents/original/requirements.pdf
```

Tested with zcash-devtool at commit `8bb1378` and with the wallet of this repository (`npm run wallet`). We have not tested wallets for phones.

## How it was made

[`build-documents.ts`](build-documents.ts) writes the PDF files. Running it again gives the same bytes. [`record-round.ts`](record-round.ts) plays the buyer and the five suppliers through the same client code as the website, sends real transactions and saves the receipts. Nothing in `round` was written by hand.

Do not change the documents. The smallest change breaks the seals, which is the point of the whole project.

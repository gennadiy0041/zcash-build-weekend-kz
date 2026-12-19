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

| Party | Bids | Result |
| --- | --- | --- |
| Openwissel Foundation | Buyer, sealed the requirements | |
| Pewter Latch Security | $15,000 | On time |
| Ninth Meadow Cooperative | $15,600, then $14,200 | The second one counts |
| Stilling Well Labs | $17,800 | On time |
| Brass Plummet Engineering | $12,900 | Reached Zcash after the deadline |
| Linseed Row Audits | Accepted the invitation and sent nothing | No record |

A receipt normally stays private, because it contains the random salt of the seal and the audit key of the round. These receipts are published on purpose, so that everybody can repeat the checks.

## How it was made

[`build-documents.ts`](build-documents.ts) writes the PDF files. Running it again gives the same bytes. [`record-round.ts`](record-round.ts) plays the buyer and the five suppliers through the same client code as the website, pays for the round like a customer, sends real transactions and saves the receipts. Nothing in `round` was written by hand.

Do not change the documents. The smallest change breaks the seals, which is the point of the whole project.

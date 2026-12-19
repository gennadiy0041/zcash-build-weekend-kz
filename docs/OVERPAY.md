# Overpay: an AI review that pays for itself

Entry for the challenge "Open for Business". Qalyp Proof sells two things for shielded ZEC: bidding rounds, and a review of the requirements by an AI model. The model is bought through Overpay's inference API.

## Why a buyer pays for it

After sealing, the requirements cannot change. A vague sentence such as "reasonable support" then becomes a dispute, because two suppliers have priced it differently. The review finds such sentences before the seal exists. The buyer receives

* unclear, missing and risky terms, each with the exact quote and wording to paste,
* a weighted evaluation checklist,
* the questions that a careful supplier would ask.

The feature is optional and works only on text that the buyer pastes and approves. Files and proposals are never sent to a model.

## How the money flows

```mermaid
sequenceDiagram
  participant B as Buyer
  participant Q as Qalyp server
  participant Z as Zcash testnet
  participant O as Overpay
  B->>Q: order a review
  Q-->>B: ZIP 321 payment link, fresh shielded address
  B->>Z: pays in shielded ZEC
  Z-->>Q: payment seen with the billing viewing key
  B->>Q: approved text
  Q->>O: placeAndPay, listing "AI Inference", hold of at most 25 cents
  O-->>Q: structured review, captured cost
  Q-->>B: review, price paid and real model cost
```

1. **Accepting ZEC.** Every order gets its own diversified address of the billing account. The server watches it with a viewing key and cannot spend the income. Partial payments are added up, and a payment is matched by address, not by memo. Code: [`billing.ts`](../src/server/billing.ts).
2. **Using the API.** [`assistant.ts`](../src/server/assistant.ts) calls the listing "AI Inference" with the official SDK (`placeAndPay`, then `wait`). It forces one function call, so the answer is structured data. The answer is checked with a schema before anybody sees it.
3. **Showing the cost.** The buyer sees what the review cost us, taken from `captured_cents` of the order. Attempts that failed are added, because we pay for them too.

## Does it earn more than it costs?

Yes, also at the testnet price of a tenth. On 19 December 2026 a customer wallet paid 0.000298 TAZ for a review ([transaction](https://testnet.zecblock.com/tx/ad7c8baff5779fad8c40420d09d6541e2fb92999145493de977ce06563f1e105)), the server noticed the payment and bought the answer at Overpay. `npm run earnings` compares the income with the real charges:

```
Product         Paid orders    Received, TAZ  Value when paid          AI cost    Left after AI
round                     1         0.007202            $4.90            $0.00           100.0%
review                    1         0.000298          $0.2005          $0.0861            57.1%
```

These $0.0861 contain a lesson. The first attempt was cut off at our limit of 4,000 output tokens, because the model had used half of them for thinking. It cost 5.6 cents and gave nothing. We raised the limit, and the second attempt on the same order worked at no extra price for the customer. All calls that we have made, on the same four pages of requirements:

| Call | Output tokens, with thinking | Charged by Overpay | Result |
| --- | --- | --- | --- |
| 1 | 4,000, cut off | 5.55 cents | Unusable, not charged to the customer |
| 2 | 1,915 | 3.06 cents | Delivered to the customer |
| 3, our own test of better instructions | 5,079 | 6.86 cents | Usable |

| | List price | On testnet |
| --- | --- | --- |
| Price of a review | $2.00 | $0.20 (a tenth, because test coins are scarce) |
| Measured cost of a usable review | $0.03 to $0.07 | the same, Overpay credits are real |
| Left after the AI cost | 97% to 98% | 66% to 85% |
| Hard limit for one attempt | $0.25 | $0.25 |

Three calls are a small sample. [BUSINESS.md](BUSINESS.md) has the complete calculation for a round and the sources.

## What protects the budget

* No call before the payment is in a block.
* Each call holds at most `OVERPAY_MAX_CENTS`, 25 cents by default. Overpay returns the rest.
* At most 24,000 characters go in and 9,000 tokens come out. At the current rates that costs $0.13.
* One order buys one finished review. If a call fails, the order stays valid, for at most three attempts a day.
* The key of the server should have its own spending limit at Overpay.

## Running without hands

Nobody has to do anything for a sale: the order, the detection of the payment, the call, the check of the answer, the delivery and the accounting run without a person. One step is still manual: turning received ZEC into new Overpay credits. The server has no spending key for its income, which we consider more important than closing that loop.

## Try it

1. Claim credits at [overpay.com/zcash-build](https://overpay.com/zcash-build) and create a key with a small limit at [overpay.com/account/api_keys](https://overpay.com/account/api_keys).
2. Put `OVERPAY_TOKEN=...` into `.env` and restart the server.
3. Open a round, choose **Review the requirements**, paste the text of `demo/documents/original/requirements.pdf`, approve it and pay with any testnet wallet. `npm run wallet -- customer create` makes one for the command line.

Without a key the rest of the product works, and the form says that the review is not set up.

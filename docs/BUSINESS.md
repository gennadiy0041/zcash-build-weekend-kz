# Business model

As of 19 December 2026. Prices are in US dollars unless stated. Figures marked as an estimate are our own assumptions. Outside figures link to their source, and section 8 lists all sources.

Qalyp Proof is a web application for sealed bidding rounds. The list price is a flat $49 per round. The buyer and the suppliers seal their documents in the browser, and records on Zcash later show which bids were on time and that nothing has changed. The buyer pays. Suppliers, and anyone who verifies a bid, use it for free. At ten paid rounds a month, we estimate that a round costs us about $15 to serve, mostly support time, which leaves a gross margin of about 70%. We have no customers yet, and nobody has confirmed the price. The product runs on Zcash testnet only, where it charges a tenth of the price in test coins without value.

## 1. The problem in three facts

1. **Portal records can be wrong.** India's national auditor examined the tender portal of the state of Odisha, which had received 1,742,000 bids by March 2022. It found 626,115 bids with an upload time earlier than their creation time. It also found 228 bids recorded after closing time, in most cases by minutes or seconds and in the longest case by more than three days. For the late bids it saw two possible causes: missing controls or manual intervention behind the system [[1]][s1].
2. **Sealed prices can leak.** Two studies of Russian procurement auctions estimate that bids leaked in about 9% [[2]][s2] and more than 10% [[3]][s3] of the auctions. The first estimates that leaks raised prices by about 1.5% overall.
3. **The proof of arrival is in the buyer's hands.** Under US federal rules, acceptable evidence of the arrival time includes the buyer's time stamp, the buyer's records and statements by the buyer's staff [[4]][s4]. In June 2026 a US court rejected the protest of a bidder who had emailed an offer almost a day early. A government mail system had quarantined the message because of a fault in the sender's mail settings, and the buyer never saw it [[5]][s5].

These examples come from public buyers, because auditors and courts publish their findings. The first customers we want are non-government organisations, which have simpler tools and can set their own terms for receiving bids. That matters, because a record on Zcash settles a dispute about the deadline only if those terms accept it as the proof of arrival.

## 2. First customers to approach

We plan to start with organisations that buy fixed-price work several times a year and run the selection themselves: open-source foundations, grants programmes and audit programmes.

**What they do today.** The nonprofit behind Joomla takes proposals by email [[6]][s6]. An Arbitrum tender in 2025 asked for Google Drive links shared with four named addresses [[7]][s7]. ENS published every applicant's requested budget in 2025 [[8]][s8].

**Why them.** Some of them want to keep prices private, although others prefer visible bids (section 7). Arbitrum's audit programme does not publish the prices of individual auditors, because the auditors do not want competitors to learn them [[9]][s9]. In 2026 ENS kept marketplace submissions hidden from other applicants [[10]][s10]. In January 2025 a delegate proposed on the Uniswap forum that a trusted inbox should keep bids private until the deadline and then reveal them together [[11]][s11]. We found no sign that it was adopted. Public buyers in the EU [[12]][s12] and the US [[4]][s4] have their own rules for receiving bids, so they are not a first market.

| Role | Who | Evidence | What we would offer |
|---|---|---|---|
| First pilot | Zcash Community Grants | Chooses contractors after public requests for proposals, for example with a budget of $45,000 [[19]][s19]. It knows shielded ZEC, memos and viewing keys, so less has to be explained, and it can pay in ZEC. | One free round next to the usual process, then the single price. |
| Design partner | Open Source Matters, the nonprofit behind Joomla | Contracts one programme as 20 separate fixed-price milestones. One call closes on 29 March 2027 [[6]][s6]. A hosting tender is planned for January 2027 [[13]][s13]. | A free pilot next to the usual email process. A milestone averages at most about EUR 25,000 (EUR 500,000 [[14]][s14] ÷ 20, our arithmetic), so we expect feedback rather than revenue. |
| Payer | Arbitrum Security Program | Runs for 12 months from 28 September 2026 with about $7.8M at launch prices [[15]][s15]. Its predecessor collected 87 quotes and completed 25 audits. The 24 audits paid from its budget cost $61,575 on average [[16]][s16]. The launch post says that projects are matched with an auditor by scope, technical requirements and availability. It does not mention quotes, so we must ask first whether rounds still take place. | Ten-round packs (planned). Three packs would cover 25 audits for $1,170 a year. |
| Channel | Organisers that run selections for others, such as OSTIF and Giveth | OSTIF had 25 security engagements under way in January 2026 [[17]][s17]. Giveth selects teams for TheDAO Security Fund after a 30-day bid window [[18]][s18]. | Packs (planned) that an organiser can include in its own fee. |

We have not contacted these organisations, and none of them has endorsed the product.

**Is a round worth $49?** The buyer gets a record to show members, voters or funders when a choice is questioned. The fee is 0.11% of the $45,000 budget that Zcash Community Grants approved after one request for proposals [[19]][s19], and 0.08% of the average Arbitrum audit. In a survey by Loopio, which sells proposal software, teams spend 33 hours on an average proposal and smaller companies 27 [[20]][s20], so five suppliers spend about 135 to 165 hours on a round. In December 2021 Compound's grants programme agreed to pay $75,000 in COMP for starting and running its auditor selection [[21]][s21]. That paid for people's work, not for software.

**Kazakhstan.** We plan free pilots only. On the local platform ETS-Tender the basic plan is free for buyers, and the winner pays a standard fee of 0.7% of the amount, up to 4 million tenge [[22]][s22].

## 3. Pricing

### Plans we rejected

We checked two earlier plans against public price lists, not with customers.

- **$9 per round.** This is 9% of the $95 that BiddingSimple charges [[23]][s23] and 14% of the EUR 59 (about $63 [[24]][s24]) at evergabe.de [[25]][s25]. It would not even cover the $10 of support time that we expect per round (section 5).
- **$49 per month, "Professional".** The amount was close to the $59 a month that RFP.wiki charges small teams [[26]][s26], but the unit was wrong. Small buyers seem to run few rounds. RFP.wiki limits that plan to 10 requests a year, and bids&tenders describes its single-bid price as best for one or two projects a year [[27]][s27]. A buyer with two rounds a year would pay $294 per round. The two plans also contradicted each other: the subscription paid off only above 65 rounds a year ($588 ÷ $9).

### Price list

| Plan | Price | What is included | Status |
|---|---|---|---|
| Suppliers | $0 | Open an invitation, seal bids, keep receipts. We pay the network cost by default | In the product, testnet |
| Verification | $0, no account | Check files and a receipt against Zcash | In the product, testnet |
| First round | $0 | Up to 3 suppliers | In the product, testnet |
| Single round | $49 | Up to 10 suppliers | In the product, testnet, at a tenth of the price: $4.90, or 0.007164 TAZ (test coins) at $684 per ZEC |
| AI requirements review | $2 | One review of up to 24,000 characters. The text goes to an external AI provider | In the product, testnet, at a tenth of the price: $0.20. The operator needs an Overpay account |
| Ten-round pack | $390 ($39 per round) | Ten rounds, valid for 12 months. Cheaper than single rounds from the eighth round (8 × $49 = $392) | Planned |
| Teams | $149 per month | 5 rounds a month, then $29 each, with API, team roles and auditor seats. Cheaper than packs from the fourth round in a month (4 × $39 = $156) | Planned |
| Enterprise | From $6,000 per year | Own server and Zcash node, single sign-on, support terms | Planned |

Testnet charges a tenth because test coins come from a faucet in small amounts. Buyers pay in shielded coins, and every order has its own address, so the chain does not show who our customers are.

**Why $49.** Four public prices for one procedure, request, posting or certificate lie between $63 and $95: evergabe.de $63 [[25]][s25], Bernstein $64 [[28]][s28], RFP.wiki $71 (12 × $59 ÷ 10 requests) [[26]][s26] and BiddingSimple $73 to $95 [[23]][s23]. Two others are much higher: $375 to advertise one bid at bids&tenders, whose page does not state the currency [[27]][s27], and about $1,280 per event at Market Dojo (section 4). We start below all six because the product is new and has no scoring or award workflow. The fee is flat, because a percentage would force buyers to tell us the contract value. It is set in dollars, because the daily ZEC price ranged from $197 to $1,653 in the last twelve months [[29]][s29]. The exact amount and the other prices are our own judgement.

## 4. Competitors

| Product | Price and unit | Strengths compared with Qalyp Proof | Where it is weaker for sealed rounds |
|---|---|---|---|
| BiddingSimple [[23]][s23] | $95 per posting, or $730 for 10 | Encrypts each bid in the supplier's browser and creates an audit PDF, as we do. Also covers questions, scoring and award letters. Any two of three keys open the bids, so a buyer can lose one and still open them. | Deadlines run on its own server clock. An independent authority countersigns the fingerprint of its audit record, but no public chain is described. |
| evergabe.de [[25]][s25] | EUR 59 per procedure, before VAT | Built for formal German tenders. Supports the national procurement rules and publishes notices on official portals. | Lists no public proof of the deadline and no read-only key for auditors. |
| Market Dojo [[30]][s30] | GBP 1,000 per event (about $1,280 [[24]][s24]), or GBP 500 per month billed annually | Runs requests for quotes and live auctions, with weighted scoring in a higher tier. | Sealed results are listed only from a higher plan [[31]][s31]. No independent proof is described. |
| RFP.wiki [[26]][s26] | Free for 3 requests a year, $59 per month for 10 a year, $119 per month without a limit | Templates and vendor profiles in every plan, weighted scoring from $59 and an API from $119. Its free plan is larger than ours. | Does not mention sealed bids. |
| OpenTimestamps [[32]][s32] | Free | Open source, no account, anchored in Bitcoin. | Proves that a file existed by the time of a Bitcoin block, but has no round, deadline or list of bids. A full proof usually takes 1 to 6 hours [[33]][s33]. |
| Bernstein [[28]][s28] | $64 per certificate, or $119 per month for 5 | The $119 plan includes EU and Swiss qualified timestamps. EU law presumes an EU qualified timestamp to be accurate [[34]][s34]. Our block times have no such status. | Built for intellectual property. No bidding round is described. |
| Shutter API [[35]][s35] | Free with rate limits, higher limits by contact | A group of key holders releases the decryption key at a set time, so bids open even if a bidder disappears. Its page lists sealed-bid requests for proposals as a use, and counts 634+ DAOs that use shielded voting [[36]][s36]. | An API for developers. Buyers need their own application for invitations, documents and receipts. |
| DarkZec [[37]][s37] | Free, MIT licence | Has a procurement mode and publishes a viewing key for each vault, so anyone can check deposits and payouts. Deadlines are checked on chain. Collateral and settlement are part of the tool. | No hosted service. An offer is a price and a quantity, and documents are not described. Each one locks at least 0.1 ZEC, which would be about $68 on mainnet. Testnet only, like us. |

We compared public pages and did not use the products, so a feature that a page does not describe may still exist.

**We are not the first.** BiddingSimple already sells sealed bidding with encryption in the browser. sealForge [[38]][s38], Tacit [[39]][s39], ShieldBid [[40]][s40] and others have built sealed-bid auctions on Zcash. Tacit and ShieldBid report auctions that were settled on mainnet, which we have not done. The Applied Zcash guide describes sealed bids as an experimental use of shielded memos [[41]][s41]. Our product combines five things: sealed documents instead of prices alone, no deposit, sealed buyer requirements, a record outside the control of the buyer, the suppliers and us, and a read-only key for one round. We did not find this combination in the products we read about, but our search was not complete.

**Where we are behind.** We have no scoring, questions and answers, or award letters. We cannot recover a buyer's lost key. Our clock is the Zcash block time, which can differ from real time by minutes, so we tell suppliers to seal at least 15 minutes before the deadline. A server clock is more precise. With automatic opening, our server holds the encrypted proposal until the round closes, so suppliers must trust us not to pass it to the buyer early. A supplier can keep the file instead and open the bid after the deadline, but could then also refuse to open it.

## 5. Unit economics of one paid round

The base case is an estimate: five suppliers, two sealed versions each, ten paid rounds a month. We calculate with $684 per ZEC, the price on the morning of 19 December 2026 (UTC) [[29]][s29].

```text
records       = 1 + suppliers x versions
network cost  = records x (10,000 + fee) zatoshi / 100,000,000 x ZEC price
hosting share = monthly server cost / paid rounds per month
support       = minutes / 60 x hourly cost
AI review     = (input tokens x $2.50 + output tokens x $10) / 1,000,000 x 1.20
gross margin  = (price - costs) / price
```

| Item | Calculation | Amount |
|---|---|---|
| Network | 1 + 5 × 2 = 11 records. 11 × 20,000 = 220,000 zatoshi = 0.0022 ZEC × $684 | $1.50 |
| Hosting | ($24.00 server + $7.20 daily backups [[42]][s42]) ÷ 10 rounds | $3.12 |
| Support | 20 minutes at $30 per hour (estimate) | $10.00 |
| **Total cost** | $1.50 + $3.12 + $10.00 | **$14.62** |
| **Gross profit** | $49.00 - $14.62 | **$34.38** |
| **Gross margin** | $34.38 ÷ $49.00 | **70.2%** |

**Network.** Each record sends 10,000 zatoshi to the round's own address. We count it as spent, because moving it later would be visible to everyone who holds the round's read-only key. The network fee is another 10,000 zatoshi, measured on our first three testnet records on 19 December 2026. The usual fee today is 2,000 zatoshi [[43]][s43], but our wallet library still pays the older rate. At the new rate the network cost of the base round would fall to $0.90.

**AI review.** It is sold separately for $2. We measured it on 19 December 2026 with four pages of requirements: two delivered reviews cost $0.03 and $0.07, and one unusable answer cost $0.06 ([details](OVERPAY.md#does-it-earn-more-than-it-costs)). The charges agree to the cent with the formula above, which uses the highest rates that Overpay lists for Claude Sonnet, plus its 20% markup [[44]][s44]. The largest possible request has about 8,900 input tokens, estimated with four characters per token plus 30% for the current tokenizer [[45]][s45], and at most 9,000 output tokens. It would cost $0.13. By default the code caps every call at $0.25, which would still leave a margin of 87.5%.

| ZEC price | Base round, 11 records | Gross margin | Largest round, 101 records | Gross margin |
|---|---|---|---|---|
| $200 | $0.44 | 72.3% | $4.04 | 65.0% |
| $684 | $1.50 | 70.2% | $13.82 | 45.0% |
| $1,650 | $3.63 | 65.8% | $33.33 | 5.2% |

The largest round has ten suppliers with ten versions each. At $1,650 per ZEC it still covers its cost, but only with the same 20 minutes of support. Five more minutes would use up almost all of the $2.55 that is left.

**What moves the margin.** Support is 68% of the cost and the network 10%. Every extra ten minutes of support costs $5, or 10 points of margin. With two paid rounds a month instead of ten, the hosting share is $15.60 and the margin falls to about 45%. One customer the size of the Arbitrum programme, with 25 audits a year, would bring about two rounds a month.

**What the discounts cost.** With the costs of the base case, a pack round leaves a margin of 62.5%, a round included in the Teams plan 50.9% and an extra Teams round 49.6%. A 70% margin is possible only if repeat buyers need less help: at most about 14 minutes of support for a pack round and 8 minutes for an extra Teams round.

**Free rounds are our acquisition cost.** Three suppliers with two versions each need seven records ($0.96) and the same support, $10.96 in total without hosting. One paid round earns $34.38, so free rounds pay for themselves when about one in three leads to a paid one.

Development, sales, legal work, taxes and the cost of converting ZEC into dollars are not included.

## 6. Cost risks and limits in the code

| Risk | Limit today | Still open |
|---|---|---|
| Free rounds are used to spend our coins | 3 suppliers with 10 versions each, so at most 31 records or $4.24 per free round. By default the relay pays for at most 200 records in 24 hours, which is $27.36. Rate limits per network address. When the limit is reached or the relay wallet is empty, users can pay for their own records. | A new browser workspace gets a new free round. Paid rounds share the daily limit with free ones, so heavy free use could leave suppliers in a paid round without a sponsored record. |
| The ZEC price moves | A paid round has at most 101 records. Prices are set in dollars and converted when an order is created. | Orders do not expire, so an old quote can be paid after ZEC falls. If no exchange answers and no earlier rate is known, the server uses a fixed $680 per ZEC. Revenue also stays in ZEC until we convert it. |
| AI reviews cost more than planned | Payment first, 24,000 characters in, 9,000 tokens out, $0.25 per call by default, three attempts a day per order. | An answer that we cannot read still costs us, up to $0.75 a day per order. It happened once in our first three calls. |
| The server is broken into | The server works with viewing keys for billing and round addresses. With the spending seed offline, a thief could spend only the relay wallet and the prepaid AI credit. | The operator has to move that seed offline after setup. The code asks for this but does not enforce it. |
| Storage grows | 10 MB per sealed package. While a round is open, every sealed version is kept, which can reach about 1 GB for a paid round. After closing, replaced and late versions are deleted, which leaves at most 11 packages or about 110 MB. | Closed rounds have no deletion date. |

A new installation has 128 round addresses, and an address is never used for two rounds. It can therefore host 128 rounds in total, free and paid together. This limits losses, because the records of 128 free rounds cost at most $543 at $684 per ZEC, but it also limits sales: at ten paid rounds a month, the addresses would last about a year. The operator can add more with one command.

## 7. What is not proven yet

- **Price.** No customer has confirmed any price in section 3. List prices do not prove demand either: of more than 27,000 open bids listed on the home page of BiddingSimple on 19 December 2026, one was marked as posted there by its own buyer [[46]][s46].
- **Frequency.** We found no survey of how many rounds small buyers run, so we infer it from the plan limits in section 3.
- **Market size.** Web3 alone looks too small. A tracker of 87 governance forums listed two open calls with a confirmed deadline and four without one on 21 September 2026 [[47]][s47]. In the same month Compound's foundation proposed to renew its security firms instead of holding a new tender [[48]][s48]. Revenue of $100,000 a year would need about 2,040 single rounds.
- **Secrecy.** Some buyers want visible bids. In 2026 Gitcoin asked bidders to send the proposal by email and also to post a public answer [[49]][s49].
- **Payment.** Buyers can pay only in shielded ZEC, and we do not know how many would. Cards through Paddle would cost 5% plus $0.50 [[50]][s50], which is $2.95 per round and would lower the margin to about 64%.
- **Open source.** The code is under the MIT licence, and a server can run with billing switched off. Anyone can host the product without paying us, so buyers would pay for our hosting, the network cost and support, not for the software.
- **Evidence.** We have no legal opinion on how a court would treat a record on Zcash.
- **Costs.** Support time and hosting share are estimates. The cost of an AI review rests on three calls. No round has run on mainnet.

### The next three experiments

| Experiment | What it tests | Success threshold | If it fails |
|---|---|---|---|
| 1. One free pilot on testnet with a foundation that takes bids by email today, by the end of March 2027. The emailed bids stay the binding ones. | Suppliers can seal without help | At least 3 suppliers are invited and no more than one misses the deadline. Support takes at most 30 minutes, which would still leave a 60% margin. | Fix the supplier steps before selling. |
| 2. Ten buyers who plan another round within 90 days run a free round and then get the $49 offer | Free rounds turn into paid ones | At least 4 of 10 pay for a second round within 90 days. Break-even is about 1 in 3. | Change the unit or the customer. |
| 3. Three organisers are offered the ten-round pack | The channel works | At least 1 pays $390 and starts 3 rounds within 90 days. | Sell to buyers directly. |

Experiments 2 and 3 need real payments, so a security review and a mainnet release come first. Experiment 3 also needs the ten-round pack, which is not built yet. The review is not funded. At the average Arbitrum audit price it would equal the gross profit of about 1,800 rounds.

## 8. Sources

All pages were read on 19 December 2026.

1. [Comptroller and Auditor General of India: IT audit of the e-Procurement System in Odisha, 2025][s1], sections 5.1.1, 5.1.2 and 6.1
2. [Ivanov and Nesterov: Stealed-bid Auctions, detecting bid leakage via semi-supervised learning][s2], 600,000 auctions, 2014 to 2018
3. [Andreyanov, Davidson and Korovkin: Detecting Auctioneer Corruption][s3], 4.3 million auctions, 2011 to 2016
4. [US Federal Acquisition Regulation 52.215-1][s4], paragraph (c)(3)
5. [Fox Rothschild on Rick Aviation v. United States, June 2026][s5]
6. [Open Source Matters: request for proposals, milestone 6b][s6]
7. [Arbitrum DAO: request for treasury management proposals, 2025][s7]
8. [ENS DAO proposal 6.5, table of requested budgets, 2025][s8]
9. [Arbitrum Audit Program: transparency report 1, January 2026][s9]
10. [ENS: marketplace request for proposals, submission format, July 2026][s10]
11. [Uniswap governance forum: DAO tendering procedure, January 2025][s11]
12. [Directive 2014/24/EU on public procurement][s12], Article 22 and Annex IV
13. [Open Source Matters: the future of joomla.com and launch.joomla.org, December 2026][s13]
14. [Sovereign Tech Agency: investment in Joomla, 2026 and 2027][s14]
15. [Arbitrum Foundation: introducing the Arbitrum Security Program, September 2026][s15]
16. [Arbitrum Audit Program: final transparency report, 2026][s16], average over the 24 audits paid from its budget
17. [OSTIF: annual report 2025][s17]
18. [TheDAO Security Fund: submission rules][s18]
19. [Zcash Community Grants: meeting minutes, 1 April 2024][s19]
20. [Loopio: RFP statistics][s20], a survey by a vendor of proposal software
21. [Compound forum: auditing the Compound protocol, December 2021][s21]
22. [ETS-Tender: tariffs][s22], in Russian
23. [BiddingSimple: post a bid, with prices][s23]
24. [Frankfurter: exchange rates of 18 December 2026][s24], EUR 1 = $1.0704 and GBP 1 = $1.2796
25. [evergabe.de: prices for buyers][s25], in German
26. [RFP.wiki: pricing][s26]
27. [bids&tenders: plans for buyers][s27]
28. [Bernstein: pricing][s28]
29. [CoinGecko: daily ZEC price, 365 days][s29], low on 8 March 2026, high on 27 September 2026, about $684 at 08:00 UTC on 19 December 2026 (the link always shows the latest 365 days)
30. [Market Dojo: pricing][s30]
31. [Market Dojo: sourcing features by plan][s31]
32. [OpenTimestamps][s32]
33. [StampThisFile: comparison of timestamp services][s33], written by one of the services compared
34. [eIDAS Regulation (EU) No 910/2014, Article 41(2)][s34], text as adopted by the EU
35. [Shutter API: repository and documentation][s35]
36. [Shutter API: product page][s36]
37. [DarkZec: repository][s37]
38. [sealForge: repository][s38]
39. [Tacit: repository][s39]
40. [ShieldBid: repository][s40]
41. [Applied Zcash: memo stones pattern][s41]
42. [DigitalOcean: Droplet pricing][s42], 4 GiB Basic Droplet, daily backups at 30%
43. [ZEC Guide: Zcash transaction fees][s43]
44. [Overpay: AI Inference listing with rate card][s44]
45. [Anthropic: Claude API pricing and tokenizer note][s45]
46. [BiddingSimple: home page][s46]
47. [CryptoDeep: tracker of open DAO requests for proposals][s47]
48. [Compound forum: renewal of security providers, September 2026][s48]
49. [Gitcoin forum: request for proposals, 2026][s49]
50. [Paddle: pricing][s50]

[s1]: https://cag.gov.in/webroot/uploads/download_audit_report/2025/Report-of-the-CAG_e-Procurement_Government-of-Odisha-068d4e08b303b21.95073538.pdf
[s2]: https://arxiv.org/abs/1903.00261
[s3]: https://www.sioe.org/conference/2019/program/paper/2491
[s4]: https://www.law.cornell.edu/cfr/text/48/52.215-1
[s5]: https://governmentcontracts.foxrothschild.com/2026/06/articles/bid-protests/late-is-late-even-when-a-government-firewall-captures-your-proposal/
[s6]: https://www.opensourcematters.org/projects/363-rfp-milestone-6b-filter-in-administration.html
[s7]: https://forum.arbitrum.foundation/t/rfp-process-request-for-proposals-treasury-management-services-for-arbitrum-dao/28242
[s8]: https://docs.ens.domains/dao/proposals/6.5/
[s9]: https://forum.arbitrum.foundation/t/arbitrum-audit-program-transparency-report-1/30392
[s10]: https://discuss.ens.domains/t/marketplace-rfp-submission-timeline-and-artifacts/22309
[s11]: https://gov.uniswap.org/t/rfc-uniswap-dao-tendering-procedure/25176
[s12]: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32014L0024
[s13]: https://www.opensourcematters.org/news/366-the-future-of-joomla-com-and-launch-joomla-org.html
[s14]: https://www.sovereign.tech/tech/joomla
[s15]: https://blog.arbitrum.foundation/introducing-the-arbitrum-security-program-apply-to-secure-your-smart-contracts/
[s16]: https://forum.arbitrum.foundation/t/arbitrum-audit-program-q4-final-transparency-report/31681
[s17]: https://ostif.org/wp-content/uploads/2026/01/OSTIF-2025-Annual-Report.pdf
[s18]: https://initiatives.thedao.fund/submit.md
[s19]: https://forum.zcashcommunity.com/t/zcash-community-grants-meeting-minutes-4-1-2024/47396
[s20]: https://loopio.com/blog/rfp-statistics-win-rates
[s21]: https://www.comp.xyz/t/auditing-compound-protocol/2543/51
[s22]: https://ets-tender.kz/tariffs
[s23]: https://biddingsimple.com/post
[s24]: https://api.frankfurter.dev/v1/2026-12-18?base=EUR&symbols=USD,GBP
[s25]: https://www.evergabe.de/auftraggeber/preise
[s26]: https://www.rfp.wiki/pricing
[s27]: https://bidsandtenders.com/buyers-plans/
[s28]: https://www.bernstein.io/pricing
[s29]: https://api.coingecko.com/api/v3/coins/zcash/market_chart?vs_currency=usd&days=365&interval=daily
[s30]: https://marketdojo.com/pricing/
[s31]: https://marketdojo.com/sourcing/
[s32]: https://opentimestamps.org/
[s33]: https://stampthisfile.com/compare
[s34]: https://www.legislation.gov.uk/eur/2014/910/article/41/adopted
[s35]: https://github.com/shutter-network/shutter-api
[s36]: https://shutter.network/shutter-api/
[s37]: https://github.com/moltaphet/DarkZec
[s38]: https://github.com/Udoka-AM/sealForge
[s39]: https://github.com/angelraph/tacit
[s40]: https://github.com/Jacksoxx/shieldbid
[s41]: https://appliedzcash.com/patterns/memo-stones/
[s42]: https://www.digitalocean.com/pricing/droplets
[s43]: https://zec.guide/zcash-transaction-fees
[s44]: https://overpay.com/api/v1/listings/7d695e95-6c9c-5a26-a685-57fec7f8bfad
[s45]: https://platform.claude.com/docs/en/about-claude/pricing
[s46]: https://biddingsimple.com/
[s47]: https://www.cryptodeep.io/blog/open-dao-rfps/
[s48]: https://www.comp.xyz/t/8071
[s49]: https://gov.gitcoin.co/t/draft-rfp-reboot-the-gitcoin-community-for-the-3-3-era/25256
[s50]: https://www.paddle.com/pricing

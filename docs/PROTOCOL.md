# Protocol

Version `qalyp-proof/1`, Zcash testnet. This page describes everything that another implementation needs to create and verify records. The code is in [`src/protocol`](../src/protocol) and [`src/disclosure`](../src/disclosure). Both run in the browser, on the command line and in the tests without changes.

## 1. Overview

| Object | Made by | Where it goes |
| --- | --- | --- |
| Manifest | Buyer or supplier | Stays private. Encrypted for the other party |
| Salt, 32 random bytes | Buyer or supplier | Stays private. Part of the receipt |
| Commitment ("seal") | Computed from manifest and salt | Encrypted memo on Zcash |
| Record | Commitment, public key and signature | Encrypted memo on Zcash |
| Receipt | Manifest, salt and record | File of the party that sealed |
| Round seal | The buyer's record with its delivery proof | Part of every bid receipt |
| Delivery proof | Round viewing key | Added to the receipt when the record is in a block |
| Audit key | Viewing key of one round | Released to the suppliers when the round has closed |

## 2. Manifests

A manifest is the exact statement that a party seals. File names, sizes and fingerprints are part of it, and so are the deadline and the keys.

```jsonc
// round
{
  "protocol": "qalyp-proof/1",
  "kind": "round",
  "network": "testnet",
  "title": "Security review of a payments library",
  "buyer": { "name": "…", "signingKey": "<Ed25519>", "sealingKey": "<X25519>" },
  "deadline": 1797700000,              // Unix seconds
  "recordAddress": "utest1…",          // belongs to this round only
  "fromHeight": 4761900,               // the search for records starts here
  "documents": [{ "name": "requirements.pdf", "size": 48213, "sha256": "<hex>" }]
}
// bid
{
  "protocol": "qalyp-proof/1",
  "kind": "bid",
  "round": "<commitment of the round>",
  "supplier": { "name": "…", "signingKey": "<Ed25519>" },
  "documents": [{ "name": "proposal.pdf", "size": 51007, "sha256": "<hex>" }]
}
```

Because a bid contains the commitment of the round, it is tied to one exact version of the requirements and to one deadline.

`fromHeight` only says where the round was opened. It is a hint for a faster search and never a reason to leave a record out, because the party that wrote the receipt also wrote this number.

Names must not contain characters that nobody sees: control codes, which can clear a terminal, and marks that reverse the direction of text. Otherwise a receipt could repaint the result of its own check. The website removes such characters before sealing, and a receipt that contains them is refused.

The signing key of the buyer is derived for each round from its record address. A record that was signed for one round is therefore worthless in another one, and nobody can connect two rounds of a buyer by the key.

## 3. Commitment

```
commitment = HMAC-SHA-256(key = salt, message = "qalyp-proof/1/commitment\n" || JCS(manifest))
```

`JCS` is the canonical JSON form of RFC 8785. The result is written in unpadded base64url, 43 characters.

* **Binding.** A second manifest for the same commitment would need a SHA-256 collision.
* **Hiding.** Without the 256-bit salt nobody can test guesses such as "the price is $15,000". A plain SHA-256 of a short or predictable document would not hide it.

The interface draws the 256 bits as 16 by 16 dots. That is only a picture of the commitment, see [`dots.ts`](../src/protocol/dots.ts).

## 4. Records

A record is the text memo (ZIP 302) of a shielded payment to the address of the round:

```
QP1.R.<deadline>.<commitment>.<buyer key>.<signature>                the buyer seals the round
QP1.B.<version>.<round>.<commitment>.<supplier key>.<signature>      a supplier seals a bid
```

The signature is Ed25519 (strict verification) over `"qalyp-proof/1/record\n" || everything before the last dot`. A bid record takes 226 of the 512 bytes of a memo. It contains no name, title, price or file name.

`<version>` is 1 for the first bid of a supplier and grows with each new one, up to 999. It is part of the signed text, so only the supplier decides which of its bids is the newest.

Each record pays 10,000 zatoshis (0.0001 TAZ). Wallets hide or refuse smaller amounts, and an equal amount for everybody gives nothing away.

## 5. One address and one viewing key per round

The setup derives ZIP 32 accounts from a seed that the server does not need afterwards. Account 0 receives payments for orders. Every other account belongs to one round:

* its **first address** is the record address of the round;
* its **unified full viewing key** is the audit key of the round. It reads the records of this round, nothing else, and it cannot spend.

Whoever has the audit key can scan the chain. This is the basis of `npm run verify -- <receipt> --records`. Nothing in that search depends on the person who hands over the receipt. The key must produce the sealed `recordAddress`, so the key of a tidier account does not help. And the search starts at testnet block 4,762,600 (`FIRST_BLOCK`), because no record of this protocol is older. `--quick` starts at `fromHeight` instead and says what it can miss.

**Why a full viewing key.** Incoming viewing keys would be enough to read a round, and they show less. Our wallet library accepts only full ones. A round account never spends, so the difference has no consequence today: there are no outgoing payments that a full key could show.

## 6. Rules of a round

[`records.ts`](../src/protocol/records.ts) reads every memo at the address in the order of the chain and applies these rules:

1. A memo counts only if it has the exact format and a valid signature, and was paid to the record address itself. The version of the transaction does not matter. The viewing key would also read other addresses of the same account, but a delivery proof shows this one only.
2. The first round record at the address decides whose round it is. If it has the commitment, the deadline and the key of the buyer, the round is sealed. Another round record with the same key shows that the buyer sealed a second version, and the check of the requirements marks this as a conflict. Bids for the first version stay as they are. A bid that answers a **later** version is a conflict too: a buyer who has read the prices could otherwise reopen the round with a new deadline for a friend. Later round records with other keys are ignored, because everybody who knows the address can send one. If such a record came first, the terms in the receipt are not those of this address, and nothing is verified.
3. A bid record counts only if it names the commitment of this round, and only if it is not signed with the key of the buyer.
4. A memo that appears again is ignored. Its first position in the chain counts.
5. A bid is on time when the time in the header of its block is not later than the deadline.
6. Of the on-time bids of a key, the one with the highest version counts. Lower versions are shown as replaced, and bids after the deadline as late. The order of the blocks plays no role here, so neither a miner, nor our relay, nor somebody who sends an old record once more can change which bid counts. Should a key sign two bids with the same version, the first record counts.
7. A bid is never called verified while the record of rule 2 is missing. Otherwise a receipt could claim any deadline.

Our server supports rule 2: it tells suppliers nothing about a round, above all not its address, before the buyer's record is in a block. So nobody can be there first.

## 7. The clock

Neither party and not Qalyp sets the time. Miners write it into each block, and consensus requires it to be later than the median time of the 11 blocks before (protocol specification, section 7.6). Three things follow:

* **The chain closes a round** with the first block at which the median time of 11 blocks has reached the deadline. No later valid block can contain an on-time record. In our first live round this block came 3 min 17 s after the deadline.
* **The closing block must be settled.** The newest blocks can still be replaced, and prices cannot be taken back once they are released. So a round counts as closed when the closing block has 10 confirmations, the same number as for a settled record. Until then the state is "closing". On testnet, with a block every 25 seconds or so, both together take about seven minutes.
* **Nobody has to read the whole chain.** `npm run verify` finds the closing block with a binary search and reads only up to 10 blocks after it. Nothing later can change which bids count, so a check next year takes as long as today. `--all` also looks for late records.
* **A block time is not an exact time.** A miner could move a late record back by some minutes. Results within 15 minutes of the deadline therefore carry a note.

A result is called settled after 10 confirmations. Zcash has no absolute finality, so the number of confirmations is always shown.

## 8. Receipt

```jsonc
{
  "format": "qalyp-proof-receipt/1",
  "kind": "bid",
  "network": "testnet",
  "opening": { "manifest": { … }, "salt": "…" },
  "round": { "manifest": { … }, "salt": "…" },   // bids only
  "roundSeal": { "memo": "QP1.R.…", "delivery": { … } },   // bids only: the buyer's record
  "memo": "QP1.B.…",
  "delivery": { "txid": "…", "pool": "ironwood", "actionIndex": 0, "esk": "…" },
  "auditKey": "uviewtest1…"
}
```

`delivery` is `null` until the record is in a block. `auditKey` is `null` until the round has closed. `roundSeal` lets somebody without a viewing key check that the buyer really sealed the deadline that the bid answers. The receipt contains the salt, so anybody who holds it can confirm the contents. Keep it private until you want to show the bid.

## 9. Delivery proof

A supplier must be able to show that a record reached the buyer's address without publishing the viewing key of the round. The receipt therefore carries the ephemeral secret key `esk` of one single output. With it anybody can

1. fetch the public transaction and check that its bytes give the transaction ID (ZIP 244, with the changes of ZIP 229 for version 6 and of ZIP 248 for version 7);
2. derive the note encryption key from `esk` and the round address, and decrypt this one output;
3. recompute the ephemeral key and the note commitment, and compare them with the transaction;
4. read the amount and the memo.

No other output, address or record becomes visible. A complete check of a bid without a viewing key opens two outputs this way: the record of the bid and the record of the buyer in `roundSeal`. Because anybody can send a known memo again, a proof may also open a later copy of the same record. The first one still decides about the deadline.

Without a viewing key nobody can see whether the supplier sealed another version. Such a result is therefore called "Sealed on time" and not "Verified".

The idea follows ZIP 311 and the draft that extends it to Orchard and Ironwood ([zcash/zips#1406](https://github.com/zcash/zips/pull/1406)). Only the receiver's side is needed for it: the server derives `esk` from the decrypted note, as the Zcash protocol prescribes, so it can issue the proof for a record that somebody else has paid for. It is **not** a complete ZIP 311 payment disclosure, because it does not prove who sent the payment. The TypeScript implementation is new, tested against the official Zcash test vectors and, with `npm run test:live`, against real testnet transactions. It has not been audited.

## 10. Encryption between the parties

| What | How | Who can open it |
| --- | --- | --- |
| Requirements with manifest and salt | AES-256-GCM with a random package key | Holders of the invitation link. The link carries the key material after `#`, which browsers never send |
| Proposal with receipt | HPKE, RFC 9180 (X25519, HKDF-SHA-256, AES-256-GCM), to the key in the sealed round manifest | The buyer |
| Titles, supplier names, links | AES-256-GCM with a key derived from the workspace secret | The buyer's browser |

A proposal opens only together with the receipt of exactly that bid. The buyer's browser compares both with the record that counts on Zcash, so a supplier cannot hand over the receipt of another bid or an older version without the buyer noticing.

All keys are derived with HKDF-SHA-256 from one 32-byte secret per role, with a separate label for each purpose ([`keys.ts`](../src/protocol/keys.ts)). The signing key of a supplier is created in the supplier's browser and does not depend on the invitation. The buyer, who wrote the invitation, cannot sign in the supplier's name. The buyer cannot look at the bids through the link either: once an invitation is accepted, its page needs a second token from the browser that accepted it.

## 11. Verification

[`verify.ts`](../src/protocol/verify.ts) is a pure function of three inputs: the receipt, the fingerprints of the files at hand, and the memos that a viewing key or delivery proofs read from Zcash. It answers four questions separately:

| Check | Question | Inputs |
| --- | --- | --- |
| Document integrity | Are the files byte for byte the sealed ones? Is there a file that was never sealed? | Files, receipt |
| Blockchain inclusion | Is the record in a block, and how deep? Does the delivery proof open it? | Zcash |
| Deadline compliance | Did the buyer seal this deadline? Is the time of the block before it? Is this the version that counts? | Zcash, receipt |
| Identity | Did the key that accepted the invitation sign the record? | Signature, server |

File names are sealed too. A file that carries the name of a sealed one must have exactly its contents, so two sealed prices cannot change places. A copy with a name of its own, such as `proposal (1).pdf`, passes with a note.

Identity never gets more than a note, because nobody has verified which person or company holds the key. The check also shows the fingerprint of the buyer's key. Anybody can open a round in the name of another organisation, and then only a comparison with the fingerprint that the real buyer has published shows the difference. The page Verify has a field for it, and the command line has `--buyer-key`.

The report names who read the blocks. On the website this is the server of the site, which could leave something out. On the command line it is the device of the person who checks, with a light wallet server of their choice.

| Verdict | Meaning |
| --- | --- |
| Verified | All files are the sealed ones, the record is settled, on time, and the one that counts |
| Sealed on time | The same, but only delivery proofs were available, so another version would stay unseen |
| Does not match the seal | A file differs from the sealed one, or was never part of the seal |
| Sealed after the deadline | The block of the record is later than the sealed deadline |
| Replaced by a later bid | The same supplier sealed a newer version in time |
| Conflicting versions | The buyer sealed more than one version of the round, or the bid answers a later version |
| No record on Zcash | The round has no such record |
| Record not shown | Only a delivery proof was available, and it does not open a record |
| Signed by an unexpected key | The key never accepted an invitation, belongs to the buyer, or is not the buyer's key that was entered for comparison |
| Round terms not confirmed | No record shows that the buyer sealed the deadline in this receipt, or another key sealed a round at this address first |
| Waiting for confirmations | Fewer than 10 confirmations |
| Add the files | The record was found, and files are still missing |
| Receipt does not match | The receipt was edited or damaged |

## 12. Related work

* [Memo stones](https://appliedzcash.com/patterns/memo-stones/) (Applied Zcash) describe commitments in shielded memos. Qalyp Proof adds a round as a shared inbox, a closing rule, document manifests, signatures and a portable proof for one output. The same site describes the two other ideas that we build on: [watch-only keys](https://appliedzcash.com/basics/watch-only-keys/reference/) and the disclosure of one note with its `esk` ([Wallet-native orders](https://appliedzcash.com/patterns/wallet-native-orders/), "Record and disclosure"). It describes them in text. The implementation in [`src/disclosure`](../src/disclosure) is ours.
* [OpenTimestamps](https://opentimestamps.org/) anchors hashes in Bitcoin for free. It proves the time of one file. It does not show whether the same party stamped other versions, and it has no notion of a round or a deadline.
* [Shutter](https://www.shutter.network/) keeps bids encrypted until a time with threshold keys. We use a simpler release by our server or by the supplier, and say so.
* Several projects run sealed price auctions on Zcash. DarkZec also has a procurement mode, in which an offer is a price and a quantity, with a deposit. Qalyp Proof seals documents on both sides, and no money moves between the parties.

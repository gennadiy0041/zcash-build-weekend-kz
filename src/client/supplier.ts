import { commit, newSalt } from '../protocol/commitment.ts';
import { fromBase64url } from '../protocol/bytes.ts';
import { decrypt, pack, sealToBuyer } from '../protocol/envelope.ts';
import { invitationKeys, openingToken, supplierKeys, tokenHash } from '../protocol/keys.ts';
import { bidManifestSchema, cleanLabel, PROTOCOL } from '../protocol/manifest.ts';
import type { BidManifest, Opening, RoundManifest } from '../protocol/manifest.ts';
import { parseMemo, signRecord } from '../protocol/memo.ts';
import { makeBidReceipt } from '../protocol/receipt.ts';
import type { BidReceipt } from '../protocol/receipt.ts';
import { compareDocuments } from '../protocol/verify.ts';
import type { InvitationDetail, SealView } from '../shared/api.ts';
import { repeatWhenLost } from './api.ts';
import type { Api } from './api.ts';
import { PROPOSAL_CONTEXT, readPackage, WRAP_CONTEXT } from './buyer.ts';
import { checkFiles, FileProblem, withSealedNames } from './files.ts';
import type { LocalFile } from './files.ts';

export type InvitedRound = {
  detail: InvitationDetail;
  opening: Opening<RoundManifest>;
  requirements: LocalFile[];
  /**
   * False when the requirements in the package do not produce the commitment that the round was
   * sealed with. A supplier must not bid on such a package.
   */
  genuine: boolean;
};

/**
 * Everything a supplier does. `secret` comes from the invitation link. `ownSecret` is made in
 * this browser, so not even the buyer who wrote the link can sign in the supplier's name.
 */
export class Supplier {
  readonly #api: Api;
  readonly #invitation: ReturnType<typeof invitationKeys>;
  readonly #own: ReturnType<typeof supplierKeys>;

  constructor(api: Api, secret: string, ownSecret: string) {
    this.#api = api;
    this.#invitation = invitationKeys(secret);
    this.#own = supplierKeys(ownSecret);
  }

  /** Two parts: the invitation, and the browser that accepted it. */
  get token(): string {
    return `${this.#invitation.accessToken}.${this.#own.ownerToken}`;
  }

  get signingKey(): string {
    return this.#own.signing.publicKey;
  }

  detail(): Promise<InvitationDetail> {
    return this.#api.invitation(this.token);
  }

  /** Downloads and decrypts the requirements, and checks them against the seal. */
  async open(): Promise<InvitedRound> {
    const detail = await this.detail();
    const key = await decrypt(this.#invitation.packageKey, fromBase64url(detail.wrappedKey), WRAP_CONTEXT);
    const { opening, files } = await readPackage(await this.#api.invitationPackage(this.token), key);
    const { manifest } = opening;
    const sameFiles = compareDocuments(
      manifest.documents,
      files.map((file) => file.entry),
    ).every((result) => result.status === 'match');
    const genuine =
      sameFiles &&
      files.length === manifest.documents.length &&
      commit(opening) === detail.commitment &&
      manifest.deadline === detail.deadline &&
      manifest.recordAddress === detail.recordAddress &&
      manifest.fromHeight === detail.fromHeight &&
      manifest.buyer.signingKey === detail.buyerKey;
    return { detail, opening, requirements: files, genuine };
  }

  accept(): Promise<void> {
    return this.#api.accept(this.token, this.signingKey);
  }

  /** The number of the next bid: one more than every version that was prepared or recorded so far. */
  nextVersion(detail: Pick<InvitationDetail, 'seals' | 'evidence'>): number {
    const versions = [...detail.seals, ...detail.evidence.memos].map(({ memo }) => {
      const parsed = parseMemo(memo);
      return parsed.ok && parsed.record.kind === 'bid' && parsed.record.key === this.signingKey
        ? parsed.record.version
        : 0;
    });
    return Math.max(0, ...versions) + 1;
  }

  /** Prepares a bid on this device. Nothing is sent yet, so the receipt can be saved first. */
  prepareBid(input: {
    name: string;
    files: readonly LocalFile[];
    round: Opening<RoundManifest>;
    version: number;
  }): BidReceipt {
    checkFiles(input.files);
    const manifest: BidManifest = bidManifestSchema.parse({
      protocol: PROTOCOL,
      kind: 'bid',
      round: commit(input.round),
      supplier: { name: cleanLabel(input.name), signingKey: this.signingKey },
      documents: input.files.map((file) => file.entry),
    });
    const opening: Opening<BidManifest> = { manifest, salt: newSalt() };
    const memo = signRecord(
      { kind: 'bid', version: input.version, round: manifest.round, commitment: commit(opening), key: this.signingKey },
      this.#own.signing.secretKey,
    );
    return makeBidReceipt(opening, input.round, memo);
  }

  /**
   * Seals a prepared bid. With `automatic`, the proposal is left with the server, encrypted to
   * the buyer, and released when the round closes. Otherwise the supplier opens it later.
   */
  async sealBid(
    receipt: BidReceipt,
    files: readonly LocalFile[],
    options: { method: 'relay' | 'wallet'; automatic: boolean },
  ): Promise<SealView> {
    if (options.automatic) await this.#deliver(receipt, files);
    const openingHash = tokenHash(openingToken(receipt.opening.salt));
    return repeatWhenLost(() => this.#api.sealBid(this.token, { memo: receipt.memo, openingHash, ...options }));
  }

  /**
   * Opens a bid after the round has closed. Accepts exactly the sealed files and nothing more. The
   * receipt is enough for this, also in a browser that did not accept the invitation.
   */
  async openBid(receipt: BidReceipt, files: readonly LocalFile[]): Promise<void> {
    const results = compareDocuments(
      receipt.opening.manifest.documents,
      files.map((file) => file.entry),
    );
    const wrong = results.find(({ status }) => status !== 'match' && status !== 'renamed');
    if (wrong?.status === 'missing') throw new FileProblem(`Add ${wrong.sealed.name}, as you sealed it.`);
    if (wrong?.status === 'unsealed')
      throw new FileProblem(`${wrong.provided.name} is not part of your sealed bid. Remove it.`);
    if (wrong)
      throw new FileProblem(
        `${wrong.sealed.name} is not the file you sealed. The buyer would see that it was changed.`,
      );
    await this.#deliver(receipt, files);
  }

  async #deliver(receipt: BidReceipt, files: readonly LocalFile[]): Promise<void> {
    const content = pack({
      header: receipt,
      files: withSealedNames(receipt.opening.manifest.documents, files).map(({ entry, bytes }) => ({
        name: entry.name,
        bytes,
      })),
    });
    const { sealingKey } = receipt.round.manifest.buyer;
    const sealed = await sealToBuyer(sealingKey, content, PROPOSAL_CONTEXT);
    const own = receipt.opening.manifest.supplier.signingKey === this.signingKey;
    const token = own ? this.token : `${this.#invitation.accessToken}.${openingToken(receipt.opening.salt)}`;
    await this.#api.putProposal(token, commit(receipt.opening), sealed);
  }
}

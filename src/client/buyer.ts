import { z } from 'zod';
import { fromBase64url, randomBytes, sha256Hex, toBase64url } from '../protocol/bytes.ts';
import { commit, newSalt } from '../protocol/commitment.ts';
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  openAsBuyer,
  pack,
  sealingPublicKey,
  unpack,
} from '../protocol/envelope.ts';
import type { Package } from '../protocol/envelope.ts';
import { invitationKeys, newSecret, tokenHash, workspaceKeys } from '../protocol/keys.ts';
import { cleanLabel, key32, PROTOCOL, roundManifestSchema, roundOpeningSchema } from '../protocol/manifest.ts';
import type { Opening, RoundManifest } from '../protocol/manifest.ts';
import { signRecord } from '../protocol/memo.ts';
import { checkReceipt, makeRoundReceipt, receiptSchema } from '../protocol/receipt.ts';
import type { BidReceipt, Receipt, RoundReceipt } from '../protocol/receipt.ts';
import type { InvitationView, RoundDetail, RoundSummary } from '../shared/api.ts';
import { repeatWhenLost } from './api.ts';
import type { Api } from './api.ts';
import { checkFiles, FileProblem, withSealedNames } from './files.ts';
import type { LocalFile } from './files.ts';

/** What the buyer's browser keeps about a round, encrypted before it leaves the browser. */
const roundVaultSchema = z.strictObject({ packageKey: key32, opening: roundOpeningSchema, memo: z.string() });
const invitationVaultSchema = z.strictObject({ name: z.string(), secret: key32 });

export type RoundVault = z.infer<typeof roundVaultSchema>;

/** A supplier's opened bid, as the buyer receives it. */
export const PROPOSAL_CONTEXT = 'proposal';
export const PACKAGE_CONTEXT = 'round-package';
export const WRAP_CONTEXT = 'round-package-key';
const ROUND_VAULT = 'round-vault';
const INVITATION_VAULT = 'invitation-vault';

export type OpenedRound = RoundDetail & { terms: RoundManifest; receipt: RoundReceipt; suppliers: Supplier[] };
export type Supplier = InvitationView & { name: string; link: string };
export type ListedRound = RoundSummary & { terms: RoundManifest };

/** Everything a buyer does. The workspace secret stays in this object and in the browser. */
export class Buyer {
  readonly #api: Api;
  readonly #keys: ReturnType<typeof workspaceKeys>;
  readonly #origin: string;

  constructor(api: Api, secret: string, origin: string) {
    this.#api = api;
    this.#keys = workspaceKeys(secret);
    this.#origin = origin;
  }

  get token(): string {
    return this.#keys.accessToken;
  }

  /**
   * Seals a round. The manifest with the salt, and the files, leave this device encrypted. The
   * record that goes to Zcash contains the commitment, the deadline, the public key and the
   * signature, and nothing else.
   */
  async createRound(input: {
    title: string;
    buyerName: string;
    deadline: number;
    files: readonly LocalFile[];
    method: 'relay' | 'wallet';
    orderId?: string | null;
  }): Promise<string> {
    checkFiles(input.files);
    const { id, recordAddress, fromHeight } = await this.#api.draftRound(this.token);
    const signing = this.#keys.signingFor(recordAddress);
    const manifest = roundManifestSchema.parse({
      protocol: PROTOCOL,
      kind: 'round',
      network: 'testnet',
      title: cleanLabel(input.title),
      buyer: {
        name: cleanLabel(input.buyerName),
        signingKey: signing.publicKey,
        sealingKey: await sealingPublicKey(this.#keys.sealingSeed),
      },
      deadline: input.deadline,
      recordAddress,
      fromHeight,
      documents: input.files.map((file) => file.entry),
    });
    const opening: Opening<RoundManifest> = { manifest, salt: newSalt() };
    const memo = signRecord(
      { kind: 'round', deadline: manifest.deadline, commitment: commit(opening), key: signing.publicKey },
      signing.secretKey,
    );
    const packageKey = randomBytes(32);
    const content = pack({
      header: opening,
      files: input.files.map((file) => ({ name: file.entry.name, bytes: file.bytes })),
    });
    await this.#api.putPackage(this.token, id, await encrypt(packageKey, content, PACKAGE_CONTEXT));
    const vault: RoundVault = { packageKey: toBase64url(packageKey), opening, memo };
    const body = {
      memo,
      vault: await encryptJson(this.#keys.storageKey, vault, ROUND_VAULT),
      method: input.method,
      orderId: input.orderId ?? null,
    };
    await repeatWhenLost(() => this.#api.sealRound(this.token, id, body));
    return id;
  }

  async rounds(): Promise<ListedRound[]> {
    const list = await this.#api.rounds(this.token);
    return Promise.all(list.map(async (round) => ({ ...round, terms: (await this.#vault(round)).opening.manifest })));
  }

  async round(id: string): Promise<OpenedRound> {
    const detail = await this.#api.round(this.token, id);
    const { opening, memo } = await this.#vault(detail);
    const suppliers = await Promise.all(
      detail.invitations.map(async (invitation): Promise<Supplier> => {
        const { name, secret } = await decryptJson(
          this.#keys.storageKey,
          invitation.vault,
          INVITATION_VAULT,
          invitationVaultSchema,
        );
        return { ...invitation, name, link: invitationLink(this.#origin, secret) };
      }),
    );
    const receipt: RoundReceipt = { ...makeRoundReceipt(opening, memo), delivery: detail.seal.delivery };
    return { ...detail, terms: opening.manifest, receipt, suppliers };
  }

  /** The receipt with the audit key, for an auditor or an archive. */
  async completeReceipt(round: OpenedRound): Promise<RoundReceipt> {
    return { ...round.receipt, auditKey: (await this.#api.auditKey(this.token, round.id)).viewingKey };
  }

  async requirements(id: string): Promise<LocalFile[]> {
    const detail = await this.#api.round(this.token, id);
    const { packageKey } = await this.#vault(detail);
    const { files } = await readPackage(await this.#api.package(this.token, id), fromBase64url(packageKey));
    return files;
  }

  /** Creates a private link. The server learns neither the supplier's name nor the secret. */
  async invite(roundId: string, name: string): Promise<{ id: string; link: string }> {
    const detail = await this.#api.round(this.token, roundId);
    const { packageKey } = await this.#vault(detail);
    const secret = newSecret();
    const keys = invitationKeys(secret);
    const { id } = await this.#api.invite(this.token, roundId, {
      accessHash: tokenHash(keys.accessToken),
      wrappedKey: toBase64url(await encrypt(keys.packageKey, fromBase64url(packageKey), WRAP_CONTEXT)),
      vault: await encryptJson(this.#keys.storageKey, { name: name.trim(), secret }, INVITATION_VAULT),
    });
    return { id, link: invitationLink(this.#origin, secret) };
  }

  revoke(roundId: string, invitationId: string): Promise<void> {
    return this.#api.revoke(this.token, roundId, invitationId);
  }

  /**
   * Downloads and decrypts the proposal that counts. Works after the round has closed. The
   * supplier wrote the package, so it is accepted only with the receipt of exactly this bid.
   * Otherwise a supplier could deliver another offer that was sealed elsewhere or later. Proofs
   * and keys in that receipt are dropped, because the buyer reads the round without them.
   */
  async openProposal(roundId: string, commitment: string): Promise<{ receipt: BidReceipt; files: LocalFile[] }> {
    const round = await this.#api.round(this.token, roundId);
    const sealed = await this.#api.proposal(this.token, roundId, commitment);
    const { header, files } = await this.#unseal(sealed);
    const belongs =
      header.kind === 'bid' &&
      checkReceipt(header).ok &&
      commit(header.opening) === commitment &&
      commit(header.round) === round.commitment;
    if (!belongs)
      throw new FileProblem(
        'The delivered proposal does not belong to the sealed bid. Ask the supplier for the sealed files.',
      );
    const receipt: BidReceipt = { ...header, roundSeal: null, delivery: null, auditKey: null };
    const { documents } = receipt.opening.manifest;
    return { receipt, files: withSealedNames(documents, await Promise.all(files.map(toLocalFile))) };
  }

  async #unseal(sealed: Uint8Array): Promise<Package<Receipt>> {
    try {
      return unpack(await openAsBuyer(this.#keys.sealingSeed, sealed, PROPOSAL_CONTEXT), receiptSchema);
    } catch {
      throw new FileProblem(
        'The delivered proposal is damaged and cannot be opened. Ask the supplier for the sealed files.',
      );
    }
  }

  #vault(round: { vault: string }): Promise<RoundVault> {
    return decryptJson(this.#keys.storageKey, round.vault, ROUND_VAULT, roundVaultSchema);
  }
}

export const invitationLink = (origin: string, secret: string): string => `${origin}/invitation#${secret}`;

/** Decrypts the requirements together with the manifest and the salt of the round. */
export async function readPackage(
  sealed: Uint8Array,
  key: Uint8Array,
): Promise<{ opening: Opening<RoundManifest>; files: LocalFile[] }> {
  const { header, files } = unpack(await decrypt(key, sealed, PACKAGE_CONTEXT), roundOpeningSchema);
  return { opening: header, files: await Promise.all(files.map(toLocalFile)) };
}

async function toLocalFile({ name, bytes }: { name: string; bytes: Uint8Array<ArrayBuffer> }): Promise<LocalFile> {
  return { bytes, entry: { name, size: bytes.length, sha256: await sha256Hex(bytes) } };
}

import { createGrpcNodeTransport } from '@zcashlabs/zcash.js/grpc-node';
import type { CustomLightTransport } from '@zcashlabs/zcash.js';
import { readFields, WIRE_BYTES, writeVarint } from './protobuf.ts';

/**
 * lightwalletd 0.7.0 announces light wallet protocol `v0.7.0`. zcash.js 2.0.1 accepts
 * `v0.5.0`, `v0.6.0` and the pre-release `v0.7.0-pq.1` only, so it refuses the server
 * before the first query.
 *
 * Protocol v0.7.0 only adds post-quantum transparent fields to v0.6.0 (see the changelog of
 * https://github.com/zcash/lightwallet-protocol). Qalyp Proof never uses those fields, so the
 * transport reports the older compatible revision. Nothing else in any message is touched.
 */
export const PROTOCOL_ALIASES: Readonly<Record<string, string>> = { 'v0.7.0': 'v0.6.0' };

/** `LightdInfo.lightwalletProtocolVersion` in service.proto. */
const PROTOCOL_VERSION_FIELD = 18;

/** Replaces the protocol revision string in an encoded `LightdInfo` message. */
export function aliasProtocolVersion(
  message: Uint8Array,
  aliases: Readonly<Record<string, string>> = PROTOCOL_ALIASES,
): Uint8Array {
  const out: number[] = [];
  for (const field of readFields(message)) {
    const alias =
      field.number === PROTOCOL_VERSION_FIELD && field.value instanceof Uint8Array
        ? aliases[new TextDecoder().decode(field.value)]
        : undefined;
    if (alias === undefined) {
      out.push(...message.subarray(field.start, field.end));
    } else {
      const encoded = new TextEncoder().encode(alias);
      const tag = field.number * 8 + WIRE_BYTES;
      out.push(...writeVarint(tag), ...writeVarint(encoded.length), ...encoded);
    }
  }
  return Uint8Array.from(out);
}

/** Native gRPC transport to a lightwalletd server, with the protocol alias applied. */
export function lightwalletdTransport(url: string): CustomLightTransport {
  const inner = createGrpcNodeTransport(url, {
    sourceId: new URL(url).host,
    timeoutMs: 30_000,
    channelIdleMs: 60_000,
  });
  return {
    kind: inner.kind,
    sourceId: inner.sourceId,
    protocolRevision: inner.protocolRevision,
    async unary(args) {
      const response = await inner.unary(args);
      return args.method === 'GetLightdInfo' ? aliasProtocolVersion(response) : response;
    },
    stream: (args) => inner.stream(args),
  };
}

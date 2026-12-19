import { createGrpcNodeTransport } from '@zcashlabs/zcash.js/grpc-node';
import type { CustomLightTransport } from '@zcashlabs/zcash.js';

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

const WIRE_VARINT = 0;
const WIRE_LENGTH_DELIMITED = 2;

function readVarint(bytes: Uint8Array, offset: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (let position = offset; position < bytes.length; position++) {
    const byte = bytes[position]!;
    value += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) return [value, position + 1];
    scale *= 128;
  }
  throw new Error('Truncated protobuf varint');
}

function writeVarint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

/** Replaces the protocol revision string in an encoded `LightdInfo` message. */
export function aliasProtocolVersion(
  message: Uint8Array,
  aliases: Readonly<Record<string, string>> = PROTOCOL_ALIASES,
): Uint8Array {
  const out: number[] = [];
  let offset = 0;
  while (offset < message.length) {
    const start = offset;
    const [tag, afterTag] = readVarint(message, offset);
    const field = Math.floor(tag / 8);
    const wireType = tag % 8;
    if (wireType === WIRE_VARINT) {
      offset = readVarint(message, afterTag)[1];
      out.push(...message.subarray(start, offset));
    } else if (wireType === WIRE_LENGTH_DELIMITED) {
      const [length, bodyStart] = readVarint(message, afterTag);
      offset = bodyStart + length;
      if (offset > message.length) throw new Error('Truncated protobuf field');
      const alias =
        field === PROTOCOL_VERSION_FIELD
          ? aliases[new TextDecoder().decode(message.subarray(bodyStart, offset))]
          : undefined;
      if (alias === undefined) {
        out.push(...message.subarray(start, offset));
      } else {
        const encoded = new TextEncoder().encode(alias);
        out.push(...writeVarint(tag), ...writeVarint(encoded.length), ...encoded);
      }
    } else {
      throw new Error(`Unexpected protobuf wire type ${wireType}`);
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

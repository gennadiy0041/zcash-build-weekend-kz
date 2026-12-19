/** Just enough protobuf to read two light wallet messages without a code generator. */
export const WIRE_VARINT = 0;
export const WIRE_BYTES = 2;

export type Field = {
  number: number;
  /** Position of the whole field, tag included. */
  start: number;
  end: number;
  value: number | Uint8Array;
};

export function readVarint(bytes: Uint8Array, offset: number): [value: number, next: number] {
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

export function writeVarint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

/** Walks the top-level fields of a message. Throws on anything malformed. */
export function* readFields(message: Uint8Array): Generator<Field> {
  let offset = 0;
  while (offset < message.length) {
    const start = offset;
    const [tag, afterTag] = readVarint(message, offset);
    const wireType = tag % 8;
    const [first, next] = readVarint(message, afterTag);
    let value: number | Uint8Array;
    if (wireType === WIRE_VARINT) {
      value = first;
      offset = next;
    } else if (wireType === WIRE_BYTES) {
      offset = next + first;
      if (offset > message.length) throw new Error('Truncated protobuf field');
      value = message.subarray(next, offset);
    } else {
      throw new Error(`Unexpected protobuf wire type ${wireType}`);
    }
    yield { number: Math.floor(tag / 8), start, end: offset, value };
  }
}

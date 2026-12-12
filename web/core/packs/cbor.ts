/**
 * web/core/packs/cbor.ts — Minimal RFC 8949 CBOR decoder for MKV1 piece payloads
 * (canonical / Core Deterministic Encoding, SPEC §2.2).
 * Zero Node or DOM imports (safe for browser, Bun, and tests).
 *
 * Byte strings decode as zero-copy `Uint8Array` views into the input; map keys are
 * stringified; semantic tags are unwrapped.
 */

const textDecoder = new TextDecoder("utf-8");

export function decodeCbor(bytes: Uint8Array): unknown {
  let offset = 0;

  function readUint(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) {
      const v = bytes[offset++]!;
      return v;
    }
    if (ai === 25) {
      const v = (bytes[offset]! << 8) | bytes[offset + 1]!;
      offset += 2;
      return v;
    }
    if (ai === 26) {
      const v =
        ((bytes[offset]! << 24) >>> 0) +
        (bytes[offset + 1]! << 16) +
        (bytes[offset + 2]! << 8) +
        bytes[offset + 3]!;
      offset += 4;
      return v;
    }
    if (ai === 27) {
      const hi =
        ((bytes[offset]! << 24) >>> 0) +
        (bytes[offset + 1]! << 16) +
        (bytes[offset + 2]! << 8) +
        bytes[offset + 3]!;
      const lo =
        ((bytes[offset + 4]! << 24) >>> 0) +
        (bytes[offset + 5]! << 16) +
        (bytes[offset + 6]! << 8) +
        bytes[offset + 7]!;
      offset += 8;
      return hi * 4294967296 + lo;
    }
    throw new Error(`Unsupported CBOR additional info ${ai} at offset ${offset - 1}`);
  }

  function decodeHalfFloat(u16: number): number {
    const exp = (u16 >> 10) & 0x1f;
    const mant = u16 & 0x3ff;
    let val: number;
    if (exp === 0) val = mant * Math.pow(2, -24);
    else if (exp !== 31) val = (mant + 1024) * Math.pow(2, exp - 25);
    else val = mant === 0 ? Infinity : NaN;
    return u16 & 0x8000 ? -val : val;
  }

  function readValue(): unknown {
    if (offset >= bytes.length) throw new Error("Unexpected end of CBOR stream");
    const ib = bytes[offset++]!;
    const major = ib >> 5;
    const ai = ib & 0x1f;

    switch (major) {
      case 0: // unsigned int
        return readUint(ai);
      case 1: // negative int
        return -1 - readUint(ai);
      case 2: {
        // byte string
        const len = readUint(ai);
        const slice = bytes.subarray(offset, offset + len);
        offset += len;
        return slice;
      }
      case 3: {
        // text string
        const len = readUint(ai);
        const slice = bytes.subarray(offset, offset + len);
        offset += len;
        return textDecoder.decode(slice);
      }
      case 4: {
        // array
        const len = readUint(ai);
        const arr = new Array(len);
        for (let i = 0; i < len; i++) arr[i] = readValue();
        return arr;
      }
      case 5: {
        // map
        const len = readUint(ai);
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < len; i++) {
          const k = readValue();
          const v = readValue();
          const key = String(k);
          // A "__proto__" key must stay an own property, not replace the prototype.
          if (key === "__proto__") {
            Object.defineProperty(obj, key, { value: v, enumerable: true, writable: true, configurable: true });
          } else {
            obj[key] = v;
          }
        }
        return obj;
      }
      case 6: {
        // semantic tag — unwrap payload
        readUint(ai);
        return readValue();
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 25) {
          const u16 = (bytes[offset]! << 8) | bytes[offset + 1]!;
          offset += 2;
          return decodeHalfFloat(u16);
        }
        if (ai === 26) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
          offset += 4;
          return dv.getFloat32(0, false);
        }
        if (ai === 27) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
          offset += 8;
          return dv.getFloat64(0, false);
        }
        throw new Error(`Unsupported CBOR simple/float ai=${ai}`);
      }
      default:
        throw new Error(`Invalid CBOR major type ${major}`);
    }
  }

  return readValue();
}

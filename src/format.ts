// inf512-v1 envelope layout (FROZEN once pushed).
//
// Header (8 bytes): "INF5" | version(1)=0x01 | alg(1) | kdf(1)=0x01 | flags(1)=0x00
// alg: 0x01 = AES-256-GCM, 0x02 = AES-256-XTS (512-bit key) + HMAC-SHA-512
// kdf: 0x01 = HKDF-SHA-512
//
// GCM: header | salt(32) | nonce(12) | ciphertext | tag(16)
//      AAD = header || utf8(info)
//      key = HKDF-SHA-512(master, salt, info, 32)
// XTS: header | salt(32) | tweak(16) | ciphertext(len>=16) | mac(64)
//      okm = HKDF-SHA-512(master, salt, info, 128): xtsKey=okm[0..64), macKey=okm[64..128)
//      xtsKey halves must differ. mac = HMAC-SHA-512(macKey, header||salt||tweak||ct||utf8(info))
//      verified (constant time) BEFORE decryption.
export const MAGIC = new Uint8Array([0x49, 0x4e, 0x46, 0x35]); // "INF5"
export const VERSION = 1;
export const ALG_GCM = 1;
export const ALG_XTS = 2;
export const KDF_HKDF_SHA512 = 1;
export const HEADER_LEN = 8;
export const SALT_LEN = 32;
export const GCM_NONCE_LEN = 12;
export const GCM_TAG_LEN = 16;
export const XTS_TWEAK_LEN = 16;
export const XTS_MIN_LEN = 16;
/** Largest XTS plaintext: one data unit of 2^20 blocks (NIST SP 800-38E). Node/OpenSSL refuses more. */
export const XTS_MAX_LEN = 16 * 1024 * 1024;
export const MAC_LEN = 64;
export const MASTER_LEN = 64;
export const FORMAT_ID = "inf512-v1";
/** Largest `info` (UTF-8 bytes) every platform can use: Node's HKDF refuses anything longer. */
export const MAX_INFO_BYTES = 1024;

/** Smallest possible envelope per alg: GCM of empty plaintext, XTS of one block. */
export const GCM_MIN_ENVELOPE = HEADER_LEN + SALT_LEN + GCM_NONCE_LEN + GCM_TAG_LEN;
export const XTS_MIN_ENVELOPE = HEADER_LEN + SALT_LEN + XTS_TWEAK_LEN + XTS_MIN_LEN + MAC_LEN;

/**
 * Reject a wrong-sized salt or nonce before sealing: the result could never be opened. The type
 * matters too, because `length` counts elements: a Uint16Array(32) is 64 bytes.
 */
export function assertLen(b: Uint8Array, len: number, name: string): void {
  if (!isBytes(b) || b.length !== len) throw new Inf5Error(`${name} must be ${len} bytes in a Uint8Array`);
}

/** toString rather than instanceof: a Uint8Array from another realm (vm, iframe) is still bytes. */
export const isBytes = (v: unknown): v is Uint8Array => Object.prototype.toString.call(v) === "[object Uint8Array]";

/**
 * Check for all data that is about to be sealed. Untyped callers would otherwise get different
 * results per platform (Node seals strings, WebCrypto seals ArrayBuffers), raw TypeErrors, or slip
 * past the XTS size limits with a DataView or a wider typed array, whose `length` is not in bytes.
 */
export function assertSealPlaintext(pt: Uint8Array): void {
  if (!isBytes(pt)) throw new Inf5Error("plaintext must be a Uint8Array");
}

/**
 * Check for every master key that is about to seal data: a 64-byte Uint8Array (Buffer included).
 * A length check alone lets untyped callers pass a 64-character string (hex text is only 256 bits)
 * or a wider typed array with 64 elements. Open paths do not apply this, so older data stays readable.
 */
export function assertSealMaster(m: Uint8Array): void {
  if (!isBytes(m) || m.length !== MASTER_LEN) {
    throw new Inf5Error(`master key must be ${MASTER_LEN} bytes in a Uint8Array`);
  }
}

/**
 * Master key check for open paths. Looser than the seal check, so data sealed under a string key on
 * Node stays readable, but a missing or non-byte key is an Inf5Error instead of a raw TypeError.
 */
export function assertOpenMaster(m: Uint8Array): void {
  const v: unknown = m;
  if (!(typeof v === "string" || ArrayBuffer.isView(v)) || m.length !== MASTER_LEN) {
    throw new Inf5Error(`master key must be ${MASTER_LEN} bytes`);
  }
}

export function header(alg: number): Uint8Array {
  return Uint8Array.from([...MAGIC, VERSION, alg, KDF_HKDF_SHA512, 0]);
}

/** Reject an `info` that Node could never derive a key for. */
export function assertInfo(info: string): void {
  if (new TextEncoder().encode(info).length > MAX_INFO_BYTES) {
    throw new Inf5Error(`info must be at most ${MAX_INFO_BYTES} UTF-8 bytes`);
  }
}

/**
 * Check for every `info` that is about to seal data: it must be a string, pass `assertInfo`, and
 * have no lone UTF-16 surrogates. UTF-8 encoding turns each of those into U+FFFD, so different strings
 * would share one key and AAD. Non-strings from untyped callers are just as bad: WebCrypto's encoder
 * reads `undefined` as empty, and `Buffer.from(["a"])` is the same byte as `Buffer.from(["b"])`.
 * Open paths do not apply this, so envelopes sealed earlier stay readable.
 */
export function assertSealInfo(info: string): void {
  if (typeof info !== "string") throw new Inf5Error("info must be a string");
  if (/\p{Surrogate}/u.test(info)) throw new Inf5Error("info must not contain lone surrogates");
  assertInfo(info);
}

/**
 * info = "inf512-v1|<product>|<purpose>|<id>". Components must be non-empty strings without
 * '|' so distinct (product, purpose, id) triples can never map to the same info string
 * (domain separation for HKDF and the AAD/MAC binding), and the whole string must be well-formed
 * UTF-16 and fit in MAX_INFO_BYTES. Throws Inf5Error otherwise.
 */
export function infoString(product: string, purpose: string, id: string): string {
  for (const [name, p] of [["product", product], ["purpose", purpose], ["id", id]] as const) {
    if (typeof p !== "string" || p.length === 0) throw new Inf5Error(`info ${name} must be a non-empty string`);
    if (p.includes("|")) throw new Inf5Error("info components must not contain '|'");
  }
  const info = `${FORMAT_ID}|${product}|${purpose}|${id}`;
  assertSealInfo(info);
  return info;
}

export class Inf5Error extends Error {
  override name = "Inf5Error";
}

/**
 * True if `data` has a valid INF5 header and at least the minimum length for its alg. A structural
 * check only, used to skip already-migrated data: it does not authenticate anything. Anything that
 * is not a Uint8Array is false, so migration passes it to the seal checks instead of returning it.
 */
export function isEnvelope(data: Uint8Array): boolean {
  if (!isBytes(data)) return false;
  try {
    const { alg } = parseHeader(data);
    return data.length >= (alg === ALG_GCM ? GCM_MIN_ENVELOPE : XTS_MIN_ENVELOPE);
  } catch { return false; } // legacy/plaintext
}

/** Every open path starts here, so anything that is not a Uint8Array is refused as an Inf5Error. */
export function parseHeader(b: Uint8Array): { alg: number } {
  if (!isBytes(b)) throw new Inf5Error("envelope must be a Uint8Array");
  if (b.length < HEADER_LEN) throw new Inf5Error("short envelope");
  for (let i = 0; i < 4; i++) if (b[i] !== MAGIC[i]) throw new Inf5Error("bad magic");
  if (b[4] !== VERSION) throw new Inf5Error("unsupported version");
  if (b[6] !== KDF_HKDF_SHA512 || b[7] !== 0) throw new Inf5Error("unsupported kdf/flags");
  if (b[5] !== ALG_GCM && b[5] !== ALG_XTS) throw new Inf5Error("unsupported alg");
  return { alg: b[5] };
}

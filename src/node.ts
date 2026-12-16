import * as c from "node:crypto";
import * as F from "./format.js";

const u8 = (b: Buffer | Uint8Array) => new Uint8Array(b.buffer, b.byteOffset, b.length);

/**
 * UTF-8 bytes of `info`. Open paths accept whatever Buffer.from does, so older data stays readable;
 * a missing or numeric info is an Inf5Error instead of a raw TypeError.
 */
function infoBytes(info: string): Buffer {
  try { return Buffer.from(info, "utf8"); }
  catch { throw new F.Inf5Error("info must be a string"); }
}

/** HKDF-SHA-512 (RFC 5869). Throws Inf5Error unless `len` is an integer in 0..16320 (255 blocks). */
export function hkdfSha512(ikm: Uint8Array, salt: Uint8Array, info: string, len: number): Uint8Array {
  F.assertInfo(info);
  if (!Number.isInteger(len) || len < 0 || len > 255 * 64) throw new F.Inf5Error("HKDF length must be 0..16320");
  if (len === 0) return new Uint8Array(0); // hkdfSync refuses it; the Kotlin entry returns nothing too
  return u8(Buffer.from(c.hkdfSync("sha512", ikm, salt, infoBytes(info), len)));
}
export const sha512 = (d: Uint8Array) => u8(c.createHash("sha512").update(d).digest());
export const hmacSha512 = (k: Uint8Array, d: Uint8Array) => u8(c.createHmac("sha512", k).update(d).digest());
export const randomMaster = () => u8(c.randomBytes(F.MASTER_LEN));
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  // byteLength too: timingSafeEqual throws on a mismatch, and rewrap still takes odd old keys.
  return a.length === b.length && a.byteLength === b.byteLength && c.timingSafeEqual(a, b);
}
/**
 * Concatenate into a buffer the result owns. Not Buffer.concat: it places small results in Node's
 * shared pool, so `result.buffer` (and structuredClone/postMessage) would expose other calls' data.
 */
const cat = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((n, x) => n + x.byteLength, 0));
  let i = 0; for (const x of p) { o.set(x, i); i += x.byteLength; }
  return o;
};
/** Run a cipher over `data` and wipe its intermediate chunks (plaintext when decrypting), even on failure. */
function runCipher(x: { update(d: Uint8Array): Buffer; final(): Buffer }, data: Uint8Array): Uint8Array {
  const head = x.update(data);
  try {
    const tail = x.final();
    try { return cat(head, tail); }
    finally { tail.fill(0); }
  } finally {
    head.fill(0);
  }
}

/**
 * Run `use` with a fresh HKDF output and zero it afterwards, even if `use` throws.
 * `use` must not return the key or a view into it. Node's ciphers and HMAC keep their own copies.
 */
function withKey<T>(master: Uint8Array, salt: Uint8Array, info: string, len: number,
  use: (key: Uint8Array) => T): T {
  const key = hkdfSha512(master, salt, info, len);
  try { return use(key); }
  finally { key.fill(0); }
}

export interface TestOverrides { salt?: Uint8Array; nonce?: Uint8Array; tweak?: Uint8Array }

export function sealGcm(master: Uint8Array, info: string, pt: Uint8Array, o: TestOverrides = {}): Uint8Array {
  F.assertSealMaster(master);
  F.assertSealPlaintext(pt);
  const salt = o.salt ?? u8(c.randomBytes(F.SALT_LEN));
  const nonce = o.nonce ?? u8(c.randomBytes(F.GCM_NONCE_LEN));
  F.assertLen(salt, F.SALT_LEN, "salt");
  F.assertLen(nonce, F.GCM_NONCE_LEN, "nonce");
  F.assertSealInfo(info);
  const h = F.header(F.ALG_GCM);
  return withKey(master, salt, info, 32, (key) => {
    const ci = c.createCipheriv("aes-256-gcm", key, nonce);
    ci.setAAD(cat(h, Buffer.from(info, "utf8")));
    const ct = runCipher(ci, pt);
    return cat(h, salt, nonce, ct, ci.getAuthTag());
  });
}

export function openGcm(master: Uint8Array, info: string, env: Uint8Array): Uint8Array {
  F.assertOpenMaster(master);
  F.parseHeader(env);
  if (env[5] !== F.ALG_GCM) throw new F.Inf5Error("not a GCM envelope");
  if (env.length < F.GCM_MIN_ENVELOPE) throw new F.Inf5Error("short envelope");
  let o = F.HEADER_LEN;
  const salt = env.subarray(o, (o += F.SALT_LEN));
  const nonce = env.subarray(o, (o += F.GCM_NONCE_LEN));
  const ct = env.subarray(o, env.length - F.GCM_TAG_LEN);
  const tag = env.subarray(env.length - F.GCM_TAG_LEN);
  return withKey(master, salt, info, 32, (key) => {
    const d = c.createDecipheriv("aes-256-gcm", key, nonce);
    d.setAAD(cat(env.subarray(0, F.HEADER_LEN), Buffer.from(info, "utf8")));
    d.setAuthTag(tag);
    try { return runCipher(d, ct); }
    catch { throw new F.Inf5Error("authentication failed"); }
  });
}

export function assertXtsHalvesDiffer(k: Uint8Array) {
  if (!F.isBytes(k) || k.length !== 64) throw new F.Inf5Error("XTS key must be 64 bytes in a Uint8Array");
  if (c.timingSafeEqual(k.subarray(0, 32), k.subarray(32))) throw new F.Inf5Error("XTS key halves are equal");
}

/**
 * 16-byte little-endian tweak from a sector/offset number (IEEE 1619 convention).
 * Throws Inf5Error unless `sector` is a bigint in 0 .. 2^128-1.
 */
export function tweakFromSector(sector: bigint): Uint8Array {
  if (typeof sector !== "bigint" || sector < 0n || sector >> 128n !== 0n)
    throw new F.Inf5Error("sector must be a bigint in 0 .. 2^128-1");
  const t = Buffer.alloc(16);
  t.writeBigUInt64LE(sector & 0xffffffffffffffffn, 0);
  t.writeBigUInt64LE(sector >> 64n, 8);
  return u8(t);
}

export function xtsRaw(key: Uint8Array, tweak: Uint8Array, data: Uint8Array, enc: boolean): Uint8Array {
  assertXtsHalvesDiffer(key);
  // Node would UTF-8 encode a string, and a wider typed array's `length` is not in bytes.
  if (!F.isBytes(data)) throw new F.Inf5Error("data must be a Uint8Array");
  if (!F.isBytes(tweak) || tweak.length !== 16) throw new F.Inf5Error("tweak must be 16 bytes");
  if (data.length < F.XTS_MIN_LEN) throw new F.Inf5Error("XTS needs >= 16 bytes");
  if (data.length > F.XTS_MAX_LEN) throw new F.Inf5Error(`XTS takes at most ${F.XTS_MAX_LEN} bytes`);
  const x = enc ? c.createCipheriv("aes-256-xts", key, tweak) : c.createDecipheriv("aes-256-xts", key, tweak);
  return runCipher(x, data);
}

export function sealXts(master: Uint8Array, info: string, pt: Uint8Array, tweak: Uint8Array, o: TestOverrides = {}): Uint8Array {
  F.assertSealMaster(master);
  F.assertSealPlaintext(pt);
  const salt = o.salt ?? u8(c.randomBytes(F.SALT_LEN));
  F.assertLen(salt, F.SALT_LEN, "salt");
  F.assertSealInfo(info);
  const h = F.header(F.ALG_XTS);
  return withKey(master, salt, info, 128, (okm) => {
    const ct = xtsRaw(okm.subarray(0, 64), tweak, pt, true);
    const body = cat(h, salt, tweak, ct);
    return cat(body, hmacSha512(okm.subarray(64), cat(body, Buffer.from(info, "utf8"))));
  });
}

export function openXts(master: Uint8Array, info: string, env: Uint8Array): Uint8Array {
  F.assertOpenMaster(master);
  F.parseHeader(env);
  if (env[5] !== F.ALG_XTS) throw new F.Inf5Error("not an XTS envelope");
  if (env.length < F.XTS_MIN_ENVELOPE) throw new F.Inf5Error("short envelope");
  const salt = env.subarray(F.HEADER_LEN, F.HEADER_LEN + F.SALT_LEN);
  return withKey(master, salt, info, 128, (okm) => {
    const body = env.subarray(0, env.length - F.MAC_LEN);
    const want = hmacSha512(okm.subarray(64), cat(body, Buffer.from(info, "utf8")));
    if (!ctEqual(want, env.subarray(env.length - F.MAC_LEN))) throw new F.Inf5Error("authentication failed");
    const t0 = F.HEADER_LEN + F.SALT_LEN;
    return xtsRaw(okm.subarray(0, 64), body.subarray(t0, t0 + 16), body.subarray(t0 + 16), false);
  });
}

/** Minimum Argon2id cost accepted without `unsafeLowCost` (OWASP floor: 19 MiB, 2 passes). */
export const ARGON2_MIN_MEMORY_KIB = 19456;
export const ARGON2_MIN_PASSES = 2;
export const ARGON2_MAX_PARALLELISM = 255;

export interface Argon2Params {
  memory?: number; passes?: number; parallelism?: number;
  /** Skip the cost floor. Only for known-answer vectors and tests; never for real passwords. */
  unsafeLowCost?: boolean;
}

const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** Validate the inputs and build the node:crypto Argon2 parameters (shared by both derivations). */
function argon2Args(password: Uint8Array, salt: Uint8Array, info: string, p: Argon2Params) {
  if (!F.isBytes(password)) throw new F.Inf5Error("password must be bytes");
  if (!F.isBytes(salt) || salt.length < 16) throw new F.Inf5Error("salt must be >= 16 bytes");
  // Type only: this also re-derives masters for existing data, so the other seal checks stay on seal.
  if (typeof info !== "string") throw new F.Inf5Error("info must be a string");
  F.assertInfo(info); // before the expensive step, not after it
  // `=== undefined` (not `??`) so an explicit null is rejected instead of silently defaulted.
  const memory = p.memory === undefined ? 65536 : p.memory;
  const passes = p.passes === undefined ? 3 : p.passes;
  const parallelism = p.parallelism === undefined ? 1 : p.parallelism;
  if (!isPosInt(memory) || !isPosInt(passes) || !isPosInt(parallelism))
    throw new F.Inf5Error("argon2 memory/passes/parallelism must be positive integers");
  if (parallelism > ARGON2_MAX_PARALLELISM) throw new F.Inf5Error("argon2 parallelism must be <= 255");
  if (memory > 0xffffffff || passes > 0xffffffff) throw new F.Inf5Error("argon2 memory/passes must be < 2^32");
  if (memory < 8 * parallelism) throw new F.Inf5Error("argon2 memory must be >= 8 KiB per lane");
  if (!p.unsafeLowCost && (memory < ARGON2_MIN_MEMORY_KIB || passes < ARGON2_MIN_PASSES))
    throw new F.Inf5Error(`argon2 cost below floor (memory >= ${ARGON2_MIN_MEMORY_KIB} KiB, passes >= ${ARGON2_MIN_PASSES})`);
  return { message: password, nonce: salt, parallelism, tagLength: 64, memory, passes };
}

/** HKDF the Argon2 tag into the master, then zero the tag. */
function argon2Finish(tag: Buffer, salt: Uint8Array, info: string): Uint8Array {
  try { return hkdfSha512(u8(tag), salt, info, F.MASTER_LEN); }
  finally { tag.fill(0); }
}

/**
 * Argon2id (RFC 9106) -> 64-byte master via HKDF-SHA-512. Defaults: m=64MiB,t=3,p=1.
 * Rejects (Inf5Error) a non-string or over-long info, non-integer params, memory/passes >= 2^32,
 * parallelism outside 1..255, memory < 8*parallelism,
 * and, unless `unsafeLowCost` is set, memory < 19 MiB or passes < 2.
 * Blocks the thread while it runs; servers should use `argon2idMasterAsync`.
 */
export function argon2idMaster(password: Uint8Array, salt: Uint8Array, info: string,
  p: Argon2Params = {}): Uint8Array {
  return argon2Finish(c.argon2Sync("argon2id", argon2Args(password, salt, info, p)), salt, info);
}

/**
 * Same inputs, checks and result as `argon2idMaster`, but Argon2 runs off the event loop.
 * Invalid input rejects the promise with Inf5Error. `password` and `salt` are copied before this
 * returns, so the caller may wipe or reuse its buffers immediately.
 */
export async function argon2idMasterAsync(password: Uint8Array, salt: Uint8Array, info: string,
  p: Argon2Params = {}): Promise<Uint8Array> {
  const args = argon2Args(password, salt, info, p);
  // A salt changed while Argon2 runs would otherwise reach HKDF and yield a wrong master.
  args.message = new Uint8Array(password);
  args.nonce = new Uint8Array(salt);
  try {
    const tag = await new Promise<Buffer>((resolve, reject) =>
      c.argon2("argon2id", args, (err, key) => (err ? reject(err) : resolve(key))));
    return argon2Finish(tag, args.nonce, info);
  } finally {
    args.message.fill(0);
  }
}

/**
 * Wrap legacy/plaintext data: returns it unchanged if it is already an INF5 envelope
 * (valid header and at least the minimum length for its alg), else seals it.
 * This is a structural check only; it does not authenticate the envelope.
 */
export function migrateToGcm(master: Uint8Array, info: string, data: Uint8Array): Uint8Array {
  return F.isEnvelope(data) ? data : sealGcm(master, info, data);
}

/** Open any inf512-v1 envelope, dispatching on the header alg byte. */
export function openAny(master: Uint8Array, info: string, env: Uint8Array): Uint8Array {
  const { alg } = F.parseHeader(env);
  return alg === F.ALG_GCM ? openGcm(master, info, env) : openXts(master, info, env);
}

/**
 * Key rotation: authenticate+decrypt `env` under `oldMaster`, then re-seal it under
 * `newMaster` with a fresh salt (and fresh nonce for GCM). The alg is preserved; XTS
 * envelopes keep their tweak so sector addressing does not change. `newInfo` defaults
 * to `info`. Throws Inf5Error (and never returns data) if authentication fails.
 * The intermediate plaintext buffer is zeroed before returning.
 */
export function rewrap(oldMaster: Uint8Array, newMaster: Uint8Array, info: string,
  env: Uint8Array, newInfo: string = info): Uint8Array {
  F.assertOpenMaster(oldMaster);
  F.assertSealMaster(newMaster);
  if (ctEqual(oldMaster, newMaster) && newInfo === info) {
    throw new F.Inf5Error("rewrap needs a different master key or info");
  }
  const { alg } = F.parseHeader(env);
  const pt = openAny(oldMaster, info, env);
  try {
    if (alg === F.ALG_GCM) return sealGcm(newMaster, newInfo, pt);
    const t0 = F.HEADER_LEN + F.SALT_LEN;
    const tweak = Uint8Array.from(env.subarray(t0, t0 + F.XTS_TWEAK_LEN));
    return sealXts(newMaster, newInfo, pt, tweak);
  } finally {
    pt.fill(0);
  }
}

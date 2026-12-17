// WebCrypto path (browsers, Workers, Node). No XTS in WebCrypto: GCM only.
// Produces byte-identical GCM envelopes to node.ts.
import * as F from "./format.js";

// Re-exported so browser/Worker code needs only this entry (the root entry imports node:crypto).
export * from "./format.js";
export const randomMaster = (): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(F.MASTER_LEN));

const s = globalThis.crypto.subtle;
const enc = new TextEncoder();
const cat = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let i = 0; for (const x of p) { o.set(x, i); i += x.length; }
  return o;
};
const bs = (u: Uint8Array) => u as unknown as BufferSource;
// The async functions below copy their byte inputs before the first `await`, so a caller that
// reuses or wipes a buffer while the promise is pending cannot change the result. (`importKey` and
// `digest` copy at call time themselves.) `new Uint8Array(x)` always copies; Buffer's slice() does not.

/** WebCrypto cannot import a string key, so unlike Node the web entry refuses one up front. */
function assertMaster(m: Uint8Array): void {
  F.assertOpenMaster(m);
  if (!ArrayBuffer.isView(m)) throw new F.Inf5Error("master key must be 64 bytes");
}

async function deriveKey(master: Uint8Array, salt: Uint8Array, info: string): Promise<CryptoKey> {
  assertMaster(master);
  const ikm = await s.importKey("raw", bs(master), "HKDF", false, ["deriveKey"]);
  return s.deriveKey({ name: "HKDF", hash: "SHA-512", salt: bs(salt), info: bs(enc.encode(info)) },
    ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function sealGcm(master: Uint8Array, info: string, pt: Uint8Array,
  o: { salt?: Uint8Array; nonce?: Uint8Array } = {}): Promise<Uint8Array> {
  F.assertSealMaster(master);
  F.assertSealPlaintext(pt);
  const salt = o.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(F.SALT_LEN));
  const nonce = o.nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(F.GCM_NONCE_LEN));
  F.assertLen(salt, F.SALT_LEN, "salt");
  F.assertLen(nonce, F.GCM_NONCE_LEN, "nonce");
  F.assertSealInfo(info); // browsers may accept a longer info, but Node could never open the result
  const h = F.header(F.ALG_GCM);
  const ownSalt = new Uint8Array(salt), ownNonce = new Uint8Array(nonce), ownPt = new Uint8Array(pt);
  try {
    const key = await deriveKey(master, ownSalt, info);
    const ct = new Uint8Array(await s.encrypt({ name: "AES-GCM", iv: bs(ownNonce),
      additionalData: bs(cat(h, enc.encode(info))), tagLength: 128 }, key, bs(ownPt)));
    return cat(h, ownSalt, ownNonce, ct); // WebCrypto appends the 16-byte tag
  } finally {
    ownPt.fill(0);
  }
}

export async function openGcm(master: Uint8Array, info: string, env: Uint8Array): Promise<Uint8Array> {
  F.parseHeader(env);
  if (env[5] !== F.ALG_GCM) throw new F.Inf5Error("not a GCM envelope");
  if (env.length < F.GCM_MIN_ENVELOPE) throw new F.Inf5Error("short envelope");
  env = new Uint8Array(env);
  let o = F.HEADER_LEN;
  const salt = env.subarray(o, (o += F.SALT_LEN));
  const nonce = env.subarray(o, (o += F.GCM_NONCE_LEN));
  // Not length-checked up front: some runtimes can still open long-info data sealed earlier.
  const key = await deriveKey(master, salt, info).catch((e: unknown) => {
    F.assertInfo(info); // report an over-long info as Inf5Error, not a platform DOMException
    throw e;
  });
  try {
    return new Uint8Array(await s.decrypt({ name: "AES-GCM", iv: bs(nonce), tagLength: 128,
      additionalData: bs(cat(env.subarray(0, F.HEADER_LEN), enc.encode(info))) }, key, bs(env.subarray(o))));
  } catch { throw new F.Inf5Error("authentication failed"); }
}

export async function hmacSha512(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  // Checked because the copy below misreads other input: a string becomes empty, so all would share one MAC.
  if (!F.isBytes(data)) throw new F.Inf5Error("data must be a Uint8Array");
  const own = new Uint8Array(data);
  const k = await s.importKey("raw", bs(key), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  return new Uint8Array(await s.sign("HMAC", k, bs(own)));
}
export async function sha512(d: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await s.digest("SHA-512", bs(d)));
}

/**
 * Wrap legacy/plaintext data (parity with node.ts `migrateToGcm`): resolves to `data` itself if it
 * is already an INF5 envelope (GCM or XTS), else to a new GCM envelope. This is a structural check
 * only; it does not authenticate an existing envelope.
 */
export async function migrateToGcm(master: Uint8Array, info: string, data: Uint8Array): Promise<Uint8Array> {
  // sealGcm is reached without an await, so it still copies the inputs at call time.
  return F.isEnvelope(data) ? data : sealGcm(master, info, data);
}

/**
 * Open any inf512-v1 envelope by header (parity with node.ts `openAny`). WebCrypto has no
 * AES-XTS, so XTS envelopes throw a clear Inf5Error instead of a confusing GCM failure;
 * open those with node.ts (or a native client). Malformed headers throw Inf5Error.
 */
export async function openAny(master: Uint8Array, info: string, env: Uint8Array): Promise<Uint8Array> {
  const { alg } = F.parseHeader(env);
  if (alg === F.ALG_XTS) throw new F.Inf5Error("XTS envelopes are not supported by the web entry; use node.ts");
  return openGcm(master, info, env);
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
};

/**
 * Key rotation (WebCrypto, GCM only): authenticate+decrypt `env` under `oldMaster`, then
 * re-seal under `newMaster` with a fresh salt and nonce. Output is a standard GCM envelope
 * readable by node.ts. XTS envelopes are rejected (WebCrypto has no XTS; use node.ts).
 * The intermediate plaintext buffer is zeroed before returning.
 */
export async function rewrap(oldMaster: Uint8Array, newMaster: Uint8Array, info: string,
  env: Uint8Array, newInfo: string = info): Promise<Uint8Array> {
  assertMaster(oldMaster);
  F.assertSealMaster(newMaster);
  if (sameBytes(oldMaster, newMaster) && newInfo === info) {
    throw new F.Inf5Error("rewrap needs a different master key or info");
  }
  const { alg } = F.parseHeader(env);
  if (alg !== F.ALG_GCM) throw new F.Inf5Error("web rewrap supports GCM envelopes only");
  // Used after an await: a caller wiping its new key meanwhile must not get data sealed under zeros.
  const ownNew = new Uint8Array(newMaster);
  try {
    const pt = await openGcm(oldMaster, info, env);
    try {
      return await sealGcm(ownNew, newInfo, pt);
    } finally {
      pt.fill(0);
    }
  } finally {
    ownNew.fill(0);
  }
}

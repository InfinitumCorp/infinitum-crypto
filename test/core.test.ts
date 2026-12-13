import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as N from "../src/node.js";
import * as W from "../src/web.js";
import * as F from "../src/format.js";

const V = JSON.parse(readFileSync("vectors/inf512-v1.json", "utf8"));
const h = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const x = (b: Uint8Array) => Buffer.from(b).toString("hex");
const master = N.randomMaster();
const info = F.infoString("t", "p", "1");
const pt = new TextEncoder().encode("hello world, this is plaintext");

test("known answers: sha512/hmac/hkdf", () => {
  for (const v of V.sha512) assert.equal(x(N.sha512(h(v.input))), v.digest);
  for (const v of V.hmacSha512) assert.equal(x(N.hmacSha512(h(v.key), h(v.data))), v.mac);
  for (const v of V.hkdfSha512) assert.equal(x(N.hkdfSha512(h(v.master), h(v.salt), v.info, v.length)), v.okm);
});
test("independent HKDF cross-check (RFC 5869 construction)", () => {
  const v = V.hkdfSha512[1];
  const prk = N.hmacSha512(h(v.salt), h(v.master));
  let t: Uint8Array = new Uint8Array(0); const out: number[] = [];
  for (let i = 1; out.length < v.length; i++) {
    t = N.hmacSha512(prk, Uint8Array.from([...t, ...Buffer.from(v.info), i]));
    out.push(...t);
  }
  assert.equal(x(Uint8Array.from(out.slice(0, v.length))), v.okm);
});
test("gcm vectors + web path identical", async () => {
  for (const v of V.gcm) {
    const o = { salt: h(v.salt), nonce: h(v.nonce) };
    assert.equal(x(N.sealGcm(h(v.master), v.info, h(v.plaintext), o)), v.envelope);
    assert.equal(x(await W.sealGcm(h(v.master), v.info, h(v.plaintext), o)), v.envelope);
    assert.equal(x(N.openGcm(h(v.master), v.info, h(v.envelope))), v.plaintext);
    assert.equal(x(await W.openGcm(h(v.master), v.info, h(v.envelope))), v.plaintext);
  }
});
test("xts raw + envelope vectors", () => {
  const r = V.xtsRaw[0];
  assert.equal(x(N.xtsRaw(h(r.key), h(r.tweak), h(r.plaintext), true)), r.ciphertext);
  assert.equal(x(N.xtsRaw(h(r.key), h(r.tweak), h(r.ciphertext), false)), r.plaintext);
  for (const v of V.xtsEnvelope) {
    assert.equal(x(N.sealXts(h(v.master), v.info, h(v.plaintext), h(v.tweak), { salt: h(v.salt) })), v.envelope);
    assert.equal(x(N.openXts(h(v.master), v.info, h(v.envelope))), v.plaintext);
  }
});
test("IEEE 1619 XTS-AES-256 vector 10 prefix", () => {
  const k = h("2718281828459045235360287471352662497757247093699959574966967627" +
    "3141592653589793238462643383279502884197169399375105820974944592");
  const p = Uint8Array.from({ length: 512 }, (_, i) => i & 255);
  const c = N.xtsRaw(k, h("ff000000000000000000000000000000"), p, true);
  assert.equal(x(c.subarray(0, 16)), "1c3b3a102f770386e4836c99e370cf9b");
});
test("argon2id RFC 9106 vector", () => {
  const { argon2Sync } = require_crypto();
  const tag = argon2Sync("argon2id", { message: new Uint8Array(32).fill(1), nonce: new Uint8Array(16).fill(2),
    secret: new Uint8Array(8).fill(3), associatedData: new Uint8Array(12).fill(4),
    parallelism: 4, tagLength: 32, memory: 32, passes: 3 });
  assert.equal(tag.toString("hex"), "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659");
  const a = V.argon2idMaster[0];
  const m = N.argon2idMaster(h(a.password), h(a.salt), a.info, { memory: a.memoryKiB, passes: a.passes, parallelism: a.parallelism, unsafeLowCost: true });
  assert.equal(x(m), a.master);
});
test("tamper, wrong key, wrong info fail", () => {
  for (const [seal, open] of [
    [() => N.sealGcm(master, info, pt), N.openGcm],
    [() => N.sealXts(master, info, pt, N.tweakFromSector(9n)), N.openXts]] as const) {
    const e = seal();
    assert.deepEqual(open(master, info, e), pt);
    for (const i of [0, 5, 10, 45, e.length - 1]) {
      const t = e.slice(); t[i] ^= 1;
      assert.throws(() => open(master, info, t));
    }
    assert.throws(() => open(N.randomMaster(), info, e));
    assert.throws(() => open(master, info + "x", e));
  }
});
test("equal XTS halves rejected; short master rejected", () => {
  const k = h(V.negative.xtsEqualHalvesKey);
  assert.throws(() => N.xtsRaw(k, new Uint8Array(16), new Uint8Array(32), true), /equal/);
  assert.throws(() => N.sealGcm(new Uint8Array(32), info, pt));
});
test("nonce/salt uniqueness", () => {
  const s = new Set<string>();
  for (let i = 0; i < 500; i++) s.add(x(N.sealGcm(master, info, pt).subarray(8, 52)));
  assert.equal(s.size, 500);
});
test("migration wraps plaintext, leaves INF5 alone", () => {
  const e = N.migrateToGcm(master, info, pt);
  assert.deepEqual(N.openGcm(master, info, e), pt);
  assert.deepEqual(N.migrateToGcm(master, info, e), e);
});
test("seal rejects wrong-sized salt/nonce instead of emitting unopenable envelopes", async () => {
  for (const n of [0, 16, 33]) {
    const salt = new Uint8Array(n);
    assert.throws(() => N.sealGcm(master, info, pt, { salt }), /salt must be 32/);
    assert.throws(() => N.sealXts(master, info, pt, N.tweakFromSector(1n), { salt }), /salt must be 32/);
    await assert.rejects(W.sealGcm(master, info, pt, { salt }), /salt must be 32/);
  }
  const nonce = new Uint8Array(16);
  assert.throws(() => N.sealGcm(master, info, pt, { nonce }), /nonce must be 12/);
  await assert.rejects(W.sealGcm(master, info, pt, { nonce }), /nonce must be 12/);
});
test("migration seals truncated header-only data, keeps minimum-size envelopes", () => {
  for (const [alg, min] of [[F.ALG_GCM, F.GCM_MIN_ENVELOPE], [F.ALG_XTS, F.XTS_MIN_ENVELOPE]]) {
    const short = new Uint8Array(min - 1);
    short.set(F.header(alg));
    const e = N.migrateToGcm(master, info, short);
    assert.deepEqual(N.openGcm(master, info, e), short);
  }
  const g = N.sealGcm(master, info, new Uint8Array(0));
  const x2 = N.sealXts(master, info, new Uint8Array(16), N.tweakFromSector(0n));
  assert.equal(g.length, F.GCM_MIN_ENVELOPE);
  assert.equal(x2.length, F.XTS_MIN_ENVELOPE);
  for (const e of [g, x2]) assert.equal(N.migrateToGcm(master, info, e), e);
});
test("web entry is self-contained (format helpers, no node: imports)", async () => {
  const i = W.infoString("app", "purpose", "1");
  const m = W.randomMaster();
  assert.equal(m.length, W.MASTER_LEN);
  assert.deepEqual(await W.openGcm(m, i, await W.sealGcm(m, i, pt)), pt);
  await assert.rejects(W.openGcm(W.randomMaster(), i, await W.sealGcm(m, i, pt)), W.Inf5Error);
  for (const f of ["web.js", "format.js"]) {
    assert.doesNotMatch(readFileSync(`dist/src/${f}`, "utf8"), /from ["']node:/);
  }
});
test("web hmac/sha512 match node", async () => {
  assert.equal(x(await W.sha512(pt)), x(N.sha512(pt)));
  assert.equal(x(await W.hmacSha512(master, pt)), x(N.hmacSha512(master, pt)));
});
import { argon2Sync } from "node:crypto";
function require_crypto() { return { argon2Sync }; }

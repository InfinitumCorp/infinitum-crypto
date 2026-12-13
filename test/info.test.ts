// infoString domain separation: distinct triples must never collide, bad components throw Inf5Error.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as N from "../src/node.js";
import * as W from "../src/web.js";

const isInf5 = (e: unknown) => e instanceof F.Inf5Error;

test("infoString formats the frozen inf512-v1 layout", () => {
  assert.equal(F.infoString("demo", "records", "id-1"), "inf512-v1|demo|records|id-1");
  assert.equal(W.infoString, F.infoString);
});

test("infoString rejects empty components with Inf5Error", () => {
  assert.throws(() => F.infoString("", "p", "1"), isInf5);
  assert.throws(() => F.infoString("a", "", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p", ""), isInf5);
});

test("infoString rejects '|' in any component with Inf5Error (no ambiguous splits)", () => {
  assert.throws(() => F.infoString("a|b", "p", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p|q", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p", "1|2"), isInf5);
});

test("infoString rejects non-string components from untyped callers", () => {
  const bad = F.infoString as unknown as (...a: unknown[]) => string;
  assert.throws(() => bad(undefined, "p", "1"), isInf5);
  assert.throws(() => bad("a", 42, "1"), isInf5);
  assert.throws(() => bad("a", "p", null), isInf5);
});

test("distinct triples give distinct info strings", () => {
  const triples: [string, string, string][] = [
    ["a", "b", "c"], ["a", "bc", "x"], ["ab", "c", "x"], ["a", "b", "cx"], ["x", "a", "bc"],
  ];
  const seen = new Set(triples.map((t) => F.infoString(...t)));
  assert.equal(seen.size, triples.length);
});

test("Inf5Error has a stable name and is still an Error", () => {
  const e = new F.Inf5Error("x");
  assert.equal(e.name, "Inf5Error");
  assert.ok(e instanceof Error);
  assert.match(String(e), /^Inf5Error: x$/);
});

// Node's HKDF caps info at 1024 bytes, so nothing may seal with more (it could not be opened there).
const prefix = "inf512-v1|p|q|".length;
const longInfo = "x".repeat(F.MAX_INFO_BYTES + 1);

test("infoString allows exactly MAX_INFO_BYTES of UTF-8 and rejects one more", () => {
  const max = F.MAX_INFO_BYTES - prefix;
  assert.equal(F.infoString("p", "q", "x".repeat(max)).length, F.MAX_INFO_BYTES);
  assert.throws(() => F.infoString("p", "q", "x".repeat(max + 1)), isInf5);
  // counted in bytes, not UTF-16 code units
  assert.throws(() => F.infoString("p", "q", "é".repeat(Math.floor(max / 2) + 1)), isInf5);
});

test("a maximum-length info interoperates between web and node", async () => {
  const m = N.randomMaster();
  const info = "x".repeat(F.MAX_INFO_BYTES);
  const pt = new Uint8Array(32).fill(7);
  assert.deepEqual(N.openGcm(m, info, await W.sealGcm(m, info, pt)), pt);
  assert.deepEqual(await W.openGcm(m, info, N.sealGcm(m, info, pt)), pt);
});

test("node and web throw Inf5Error for an over-long info on seal, open and rewrap", async () => {
  const m = N.randomMaster();
  const m2 = N.randomMaster();
  const pt = new Uint8Array(32);
  const gcm = N.sealGcm(m, "ok", pt);
  const xts = N.sealXts(m, "ok", pt, N.tweakFromSector(1n));
  assert.throws(() => N.sealGcm(m, longInfo, pt), isInf5);
  assert.throws(() => N.sealXts(m, longInfo, pt, N.tweakFromSector(1n)), isInf5);
  assert.throws(() => N.openGcm(m, longInfo, gcm), isInf5);
  assert.throws(() => N.openXts(m, longInfo, xts), isInf5);
  assert.throws(() => N.rewrap(m, m2, "ok", gcm, longInfo), isInf5);
  await assert.rejects(W.sealGcm(m, longInfo, pt), isInf5);
  await assert.rejects(W.openGcm(m, longInfo, gcm), isInf5);
  await assert.rejects(W.rewrap(m, m2, "ok", gcm, longInfo), isInf5);
});

// UTF-8 encoding maps every lone surrogate to U+FFFD, so such strings would share keys and AAD.
const loneSurrogates = ["a\uD800", "a\uD801", "\uDC00a", "a\uDC00\uD800"];

test("infoString rejects lone surrogates in any component but allows surrogate pairs", () => {
  for (const bad of loneSurrogates) {
    assert.throws(() => F.infoString(bad, "p", "1"), isInf5);
    assert.throws(() => F.infoString("a", bad, "1"), isInf5);
    assert.throws(() => F.infoString("a", "p", bad), isInf5);
  }
  assert.equal(F.infoString("a", "p", "\u{1F600}"), "inf512-v1|a|p|\u{1F600}");
  assert.equal(F.infoString("a", "p", "\uFFFD"), "inf512-v1|a|p|\uFFFD");
});

test("node and web refuse to seal under an info with a lone surrogate", async () => {
  const m = N.randomMaster();
  const m2 = N.randomMaster();
  const pt = new Uint8Array(32);
  const gcm = N.sealGcm(m, "ok", pt);
  for (const bad of loneSurrogates) {
    assert.throws(() => N.sealGcm(m, bad, pt), isInf5);
    assert.throws(() => N.sealXts(m, bad, pt, N.tweakFromSector(1n)), isInf5);
    assert.throws(() => N.migrateToGcm(m, bad, pt), isInf5);
    assert.throws(() => N.rewrap(m, m2, "ok", gcm, bad), isInf5);
    await assert.rejects(W.sealGcm(m, bad, pt), isInf5);
    await assert.rejects(W.rewrap(m, m2, "ok", gcm, bad), isInf5);
  }
});

test("data sealed earlier under a lone surrogate still opens and can be moved to a clean info", async () => {
  const m = N.randomMaster();
  const m2 = N.randomMaster();
  const pt = new Uint8Array(32).fill(3);
  // Same bytes an older build produced for "a\uD800".
  const old = N.sealGcm(m, "a\uFFFD", pt);
  assert.deepEqual(N.openGcm(m, "a\uD800", old), pt);
  assert.deepEqual(await W.openGcm(m, "a\uD800", old), pt);
  assert.deepEqual(N.openGcm(m2, "clean", N.rewrap(m, m2, "a\uD800", old, "clean")), pt);
});

// Untyped (JavaScript) callers: these used to seal, with `info` coerced to empty, "null" or zero bytes.
const nonStrings: unknown[] = [undefined, null, 42, ["a"], {}, new String("a"), new Uint8Array([97])];

test("node and web refuse to seal under a non-string info", async () => {
  const m = N.randomMaster();
  const m2 = N.randomMaster();
  const pt = new Uint8Array(32);
  const gcm = N.sealGcm(m, "ok", pt);
  for (const value of nonStrings) {
    const bad = value as string;
    assert.throws(() => N.sealGcm(m, bad, pt), isInf5);
    assert.throws(() => N.sealXts(m, bad, pt, N.tweakFromSector(1n)), isInf5);
    assert.throws(() => N.migrateToGcm(m, bad, pt), isInf5);
    await assert.rejects(W.sealGcm(m, bad, pt), isInf5);
    if (value === undefined) continue; // as newInfo, undefined means "keep info"
    assert.throws(() => N.rewrap(m, m2, "ok", gcm, bad), isInf5);
    await assert.rejects(W.rewrap(m, m2, "ok", gcm, bad), isInf5);
  }
});

test("data web sealed earlier under a missing info still opens and can be moved to a real info", async () => {
  const m = N.randomMaster();
  const m2 = N.randomMaster();
  const pt = new Uint8Array(32).fill(5);
  // An older web build turned an undefined info into empty bytes.
  const old = await W.sealGcm(m, "", pt);
  assert.deepEqual(await W.openGcm(m, undefined as unknown as string, old), pt);
  assert.deepEqual(N.openGcm(m2, "clean", N.rewrap(m, m2, "", old, "clean")), pt);
});

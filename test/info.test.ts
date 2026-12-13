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

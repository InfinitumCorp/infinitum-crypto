// Seal paths accept only a 64-byte Uint8Array as master key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import * as F from "../src/format.js";
import * as N from "../src/node.js";
import * as W from "../src/web.js";

const isInf5 = (e: unknown) => e instanceof F.Inf5Error;
const pt = new Uint8Array(32).fill(7);
const tweak = new Uint8Array(16);
const good = N.randomMaster();
const bad: [string, unknown][] = [
  ["64-char string", "a".repeat(64)],
  ["Uint16Array", new Uint16Array(64)],
  ["Uint32Array", new Uint32Array(64)],
  ["plain array", Array(64).fill(1)],
  ["short bytes", new Uint8Array(32)],
  ["undefined", undefined],
];

test("every seal path rejects a master that is not a 64-byte Uint8Array", async () => {
  const env = N.sealGcm(good, "i", pt);
  for (const [name, value] of bad) {
    const m = value as Uint8Array;
    assert.throws(() => N.sealGcm(m, "i", pt), isInf5, name);
    assert.throws(() => N.sealXts(m, "i", pt, tweak), isInf5, name);
    assert.throws(() => N.migrateToGcm(m, "i", pt), isInf5, name);
    assert.throws(() => N.rewrap(good, m, "i", env), isInf5, name);
    await assert.rejects(W.sealGcm(m, "i", pt), isInf5, name);
    await assert.rejects(W.rewrap(good, m, "i", env), isInf5, name);
  }
});

test("Buffer and cross-realm Uint8Array masters still seal", async () => {
  const foreign = runInNewContext("new Uint8Array(64).fill(3)") as Uint8Array;
  for (const m of [Buffer.alloc(64, 3), foreign]) {
    assert.deepEqual(N.openGcm(m, "i", N.sealGcm(m, "i", pt)), pt);
    assert.deepEqual(await W.openGcm(m, "i", await W.sealGcm(m, "i", pt)), pt);
  }
});

test("Node rewrap still recovers data sealed under a string master", () => {
  // An earlier build sealed with the string itself; HKDF saw its UTF-8 bytes.
  const text = "k".repeat(64);
  const env = N.sealGcm(Buffer.from(text, "utf8"), "i", pt);
  const moved = N.rewrap(text as unknown as Uint8Array, good, "i", env);
  assert.deepEqual(N.openGcm(good, "i", moved), pt);
});

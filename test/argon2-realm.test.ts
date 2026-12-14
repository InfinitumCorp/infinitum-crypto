// Bytes from another realm (vm, iframe, jsdom-based test runners) are bytes to the Argon2 path too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import * as F from "../src/format.js";
import * as N from "../src/node.js";

const info = F.infoString("demo", "argon2", "1");
const p = { memory: 64, passes: 1, parallelism: 1, unsafeLowCost: true };
const foreign = (b: Uint8Array): Uint8Array => runInNewContext(`Uint8Array.from([${b.join(",")}])`);
const pw = new TextEncoder().encode("correct horse");
const salt = new Uint8Array(16).fill(0x10);

test("cross-realm password and salt derive the same master, sync and async", async () => {
  const fpw = foreign(pw), fsalt = foreign(salt);
  assert.equal(fpw instanceof Uint8Array, false); // the case under test
  const want = N.argon2idMaster(pw, salt, info, p);
  assert.deepEqual(N.argon2idMaster(fpw, fsalt, info, p), want);
  assert.deepEqual(await N.argon2idMasterAsync(fpw, fsalt, info, p), want);
});

test("non-byte password or salt still throws Inf5Error", async () => {
  const wide = new Uint16Array(16) as unknown as Uint8Array;
  for (const [a, b] of [[wide, salt], [pw, wide], ["pw", salt], [pw, Array(16).fill(1)]] as [Uint8Array, Uint8Array][]) {
    assert.throws(() => N.argon2idMaster(a, b, info, p), F.Inf5Error);
    await assert.rejects(N.argon2idMasterAsync(a, b, info, p), F.Inf5Error);
  }
});

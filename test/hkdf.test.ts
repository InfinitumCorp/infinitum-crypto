// hkdfSha512 length handling: parity with Kotlin (0..16320, Inf5Error otherwise, never a raw Node error).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as N from "../src/node.js";

const ikm = new Uint8Array(64).fill(1), salt = new Uint8Array(32).fill(2);

test("hkdfSha512 accepts lengths 0..16320", () => {
  assert.deepEqual(N.hkdfSha512(ikm, salt, "i", 0), new Uint8Array(0));
  const max = N.hkdfSha512(ikm, salt, "i", 255 * 64);
  assert.equal(max.length, 16320);
  assert.deepEqual(max.subarray(0, 32), N.hkdfSha512(ikm, salt, "i", 32));
});

test("hkdfSha512 rejects other lengths with Inf5Error", () => {
  for (const len of [-1, 16321, 1.5, NaN, Infinity, "32", undefined]) {
    assert.throws(() => N.hkdfSha512(ikm, salt, "i", len as number), F.Inf5Error, String(len));
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../src/web.js";
import * as N from "../src/node.js";

const key = new Uint8Array(64).fill(7);

test("web hmacSha512 matches Node for bytes, views included", async () => {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6]);
  for (const d of [data, data.subarray(2, 5), Buffer.from("abc"), new Uint8Array(0)]) {
    assert.deepEqual(await W.hmacSha512(key, d), N.hmacSha512(key, d));
  }
});

test("web hmacSha512 refuses data it would silently misread", async () => {
  // new Uint8Array(x) turns a string into nothing, a number into zeros and truncates wider elements.
  const bad: unknown[] = ["pay 1", undefined, null, 5, [1, 2], new Uint16Array([256]),
    new DataView(new ArrayBuffer(4)), new ArrayBuffer(4)];
  for (const d of bad) {
    await assert.rejects(W.hmacSha512(key, d as Uint8Array), W.Inf5Error, String(d));
  }
});

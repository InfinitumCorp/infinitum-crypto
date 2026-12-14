// tweakFromSector: the 128-bit range is encoded little-endian; anything else is an Inf5Error.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as N from "../src/node.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("tweakFromSector encodes the whole 128-bit range little-endian", () => {
  assert.equal(hex(N.tweakFromSector(0n)), "00".repeat(16));
  assert.equal(hex(N.tweakFromSector(0x0102n)), "0201" + "00".repeat(14));
  assert.equal(hex(N.tweakFromSector(1n << 64n)), "00".repeat(8) + "01" + "00".repeat(7));
  assert.equal(hex(N.tweakFromSector((1n << 128n) - 1n)), "ff".repeat(16));
});

test("tweakFromSector rejects out-of-range and non-bigint sectors with Inf5Error", () => {
  for (const bad of [-1n, -(1n << 70n), 1n << 128n, 1n << 200n, 5, "5", undefined, null]) {
    assert.throws(() => N.tweakFromSector(bad as bigint), F.Inf5Error, String(bad));
  }
});

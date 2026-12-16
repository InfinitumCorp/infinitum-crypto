import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { xtsRaw } from "../src/node.js";

// Shared with android VectorsTest.xtsMatchesOpenSslAcrossLengths: same inputs and digest. The vector file
// has only a few XTS lengths, so this pins every ciphertext-stealing remainder and a long tweak chain.
const LENGTHS = [...Array.from({ length: 65 }, (_, i) => 16 + i), 511, 512, 4095, 4096, 4097, 4111];
const DIGEST = "930e8b150330785f2786284de965ee84c0d249bf9638e2aea1dd3e6671eca1cd";

test("XTS ciphertext matches the cross-platform digest across lengths and round-trips", () => {
  const key = Uint8Array.from({ length: 64 }, (_, i) => i);
  const tweak = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 + i);
  const all = createHash("sha256");
  for (const n of LENGTHS) {
    const pt = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255);
    const ct = xtsRaw(key, tweak, pt, true);
    assert.equal(ct.length, n);
    assert.deepEqual(xtsRaw(key, tweak, ct, false), pt);
    all.update(ct);
  }
  assert.equal(all.digest("hex"), DIGEST);
});

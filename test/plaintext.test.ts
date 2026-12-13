import { test } from "node:test";
import assert from "node:assert/strict";
import * as n from "../src/node.js";
import * as w from "../src/web.js";

const m = n.randomMaster();
const tweak = new Uint8Array(16);
const bad: [string, unknown][] = [
  ["string", "x".repeat(32)],
  ["ArrayBuffer", new ArrayBuffer(32)],
  ["DataView", new DataView(new ArrayBuffer(32))],
  ["Uint32Array", new Uint32Array(8)],
  ["over-limit Uint32Array", new Uint32Array(w.XTS_MAX_LEN / 4 + 4)],
  ["array", new Array(32).fill(0)],
  ["undefined", undefined],
  ["null", null],
];
const rejected = { name: "Inf5Error", message: /plaintext must be a Uint8Array/ };

test("every TypeScript seal path rejects plaintext that is not a Uint8Array", async () => {
  for (const [label, value] of bad) {
    const pt = value as Uint8Array;
    assert.throws(() => n.sealGcm(m, "i", pt), rejected, `node gcm ${label}`);
    assert.throws(() => n.sealXts(m, "i", pt, tweak), rejected, `node xts ${label}`);
    assert.throws(() => n.migrateToGcm(m, "i", pt), rejected, `migrate ${label}`);
    await assert.rejects(w.sealGcm(m, "i", pt), rejected, `web gcm ${label}`);
  }
});

test("Buffer plaintext is still accepted", async () => {
  const pt = Buffer.alloc(32, 7);
  assert.deepEqual(n.openGcm(m, "i", n.sealGcm(m, "i", pt)), new Uint8Array(pt));
  assert.deepEqual(n.openXts(m, "i", n.sealXts(m, "i", pt, tweak)), new Uint8Array(pt));
  assert.deepEqual(n.openGcm(m, "i", await w.sealGcm(m, "i", pt)), new Uint8Array(pt));
});

test("XTS rejects a tweak that is not a Uint8Array with Inf5Error", () => {
  for (const t of ["a".repeat(16), new Array(16).fill(0), new ArrayBuffer(16), undefined]) {
    assert.throws(() => n.sealXts(m, "i", new Uint8Array(32), t as unknown as Uint8Array),
      { name: "Inf5Error", message: /tweak must be 16 bytes/ });
  }
});

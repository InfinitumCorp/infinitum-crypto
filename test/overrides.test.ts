import { test } from "node:test";
import assert from "node:assert/strict";
import * as n from "../src/node.js";
import * as w from "../src/web.js";
import { SALT_LEN, GCM_NONCE_LEN } from "../src/format.js";

// A value with the right `length` but the wrong type used to pass the salt/nonce check.
// Node then wrote envelopes that could never be opened (Uint16Array(32) is 64 bytes).
const m = n.randomMaster();
const pt = new Uint8Array(32);
const bad = (len: number): [string, unknown][] => [
  ["string", "x".repeat(len)],
  ["Uint16Array", new Uint16Array(len).fill(300)],
  ["Uint32Array", new Uint32Array(len).fill(300)],
  ["array", new Array(len).fill(1)],
];

test("every TypeScript seal path rejects a salt that is not a Uint8Array", async () => {
  const rejected = { name: "Inf5Error", message: /salt must be 32 bytes/ };
  for (const [label, value] of bad(SALT_LEN)) {
    const o = { salt: value as Uint8Array };
    assert.throws(() => n.sealGcm(m, "i", pt, o), rejected, `node gcm ${label}`);
    assert.throws(() => n.sealXts(m, "i", pt, new Uint8Array(16), o), rejected, `node xts ${label}`);
    await assert.rejects(w.sealGcm(m, "i", pt, o), rejected, `web gcm ${label}`);
  }
});

test("every TypeScript seal path rejects a nonce that is not a Uint8Array", async () => {
  const rejected = { name: "Inf5Error", message: /nonce must be 12 bytes/ };
  for (const [label, value] of bad(GCM_NONCE_LEN)) {
    const o = { nonce: value as Uint8Array };
    assert.throws(() => n.sealGcm(m, "i", pt, o), rejected, `node gcm ${label}`);
    await assert.rejects(w.sealGcm(m, "i", pt, o), rejected, `web gcm ${label}`);
  }
});

test("Buffer salt and nonce are still accepted", async () => {
  const o = { salt: Buffer.alloc(32, 1), nonce: Buffer.alloc(12, 2) };
  const env = n.sealGcm(m, "i", pt, o);
  assert.deepEqual(await w.sealGcm(m, "i", pt, o), env);
  assert.deepEqual(n.openGcm(m, "i", env), pt);
});

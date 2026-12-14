import { test } from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/node.js";
import { infoString } from "../src/format.js";

const master = new Uint8Array(64).fill(7);
const info = infoString("p", "buffers", "1");
const secret = new TextEncoder().encode("another caller's secret plaintext");

/** A result must be the only thing in its ArrayBuffer: structuredClone and postMessage copy all of it. */
function assertOwnBuffer(name: string, b: Uint8Array) {
  assert.equal(b.byteOffset, 0, `${name}: byteOffset`);
  assert.equal(b.buffer.byteLength, b.byteLength, `${name}: backing buffer size`);
}

test("Node results never share Node's Buffer pool", () => {
  const tweak = N.tweakFromSector(1n);
  const gcm = N.sealGcm(master, info, secret);
  const xts = N.sealXts(master, info, secret, tweak);
  const results: Record<string, Uint8Array> = {
    sealGcm: gcm,
    sealXts: xts,
    openGcm: N.openGcm(master, info, gcm),
    openXts: N.openXts(master, info, xts),
    emptyPlaintext: N.openGcm(master, info, N.sealGcm(master, info, new Uint8Array(0))),
    rewrapGcm: N.rewrap(master, new Uint8Array(64).fill(8), info, gcm),
    rewrapXts: N.rewrap(master, new Uint8Array(64).fill(8), info, xts),
    migrateToGcm: N.migrateToGcm(master, info, secret),
    xtsRaw: N.xtsRaw(N.hkdfSha512(master, new Uint8Array(32), info, 64), tweak, secret, true),
    hkdfSha512: N.hkdfSha512(master, new Uint8Array(32), info, 64),
    sha512: N.sha512(secret),
    hmacSha512: N.hmacSha512(master, secret),
    randomMaster: N.randomMaster(),
    tweakFromSector: tweak,
  };
  for (const [name, b] of Object.entries(results)) assertOwnBuffer(name, b);
  assert.deepEqual(results.openGcm, secret);
  assert.deepEqual(results.openXts, secret);
});

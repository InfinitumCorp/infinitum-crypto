import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import * as N from "../src/node.js";
import { infoString } from "../src/format.js";

const master = new Uint8Array(64).fill(7);
const other = new Uint8Array(64).fill(8);
const info = infoString("p", "keywipe", "1");
const pt = new TextEncoder().encode("sixteen bytes or more of plaintext");

/** Run `f` while recording every HKDF output node.ts obtains from node:crypto. */
function captureDerived(f: () => void): Uint8Array[] {
  const real = crypto.hkdfSync;
  const seen: Uint8Array[] = [];
  crypto.hkdfSync = ((...a: Parameters<typeof real>) => {
    const out = real(...a);
    seen.push(new Uint8Array(out));
    return out;
  }) as typeof real;
  syncBuiltinESMExports();
  try { f(); }
  finally { crypto.hkdfSync = real; syncBuiltinESMExports(); }
  return seen;
}

function assertWiped(name: string, keys: number, f: () => void) {
  const seen = captureDerived(f);
  assert.equal(seen.length, keys, `${name}: derivations`);
  for (const k of seen) assert.ok(k.every((b) => b === 0), `${name}: derived key left in memory`);
}

test("Node seal/open/rewrap zero their HKDF keys, also when they fail", () => {
  const tweak = N.tweakFromSector(3n);
  const gcm = N.sealGcm(master, info, pt);
  const xts = N.sealXts(master, info, pt, tweak);
  const tampered = (e: Uint8Array) => { const t = e.slice(); t[t.length - 1] ^= 1; return t; };

  assertWiped("sealGcm", 1, () => N.sealGcm(master, info, pt));
  assertWiped("sealXts", 1, () => N.sealXts(master, info, pt, tweak));
  assertWiped("openGcm", 1, () => assert.deepEqual(N.openGcm(master, info, gcm), pt));
  assertWiped("openXts", 1, () => assert.deepEqual(N.openXts(master, info, xts), pt));
  assertWiped("rewrap GCM", 2, () => N.rewrap(master, other, info, gcm));
  assertWiped("rewrap XTS", 2, () => N.rewrap(master, other, info, xts));
  assertWiped("openGcm tampered", 1, () => assert.throws(() => N.openGcm(master, info, tampered(gcm)), /authentication/));
  assertWiped("openXts tampered", 1, () => assert.throws(() => N.openXts(master, info, tampered(xts)), /authentication/));
  assertWiped("sealXts short plaintext", 1, () => assert.throws(() => N.sealXts(master, info, new Uint8Array(1), tweak), /16 bytes/));
});

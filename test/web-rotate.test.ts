import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../src/web.js";
import * as N from "../src/node.js";

const oldM = W.randomMaster();
const newM = W.randomMaster();
const info = W.infoString("t", "web-rotate", "1");
const pt = new TextEncoder().encode("web rotate payload, more than 32 bytes");

test("web rewrap: GCM re-sealed under new key, fresh salt", async () => {
  const env = await W.sealGcm(oldM, info, pt);
  const re = await W.rewrap(oldM, newM, info, env);
  assert.equal(re[5], W.ALG_GCM);
  assert.deepEqual(await W.openGcm(newM, info, re), pt);
  await assert.rejects(W.openGcm(oldM, info, re), W.Inf5Error);
  assert.notDeepEqual(re.subarray(8, 8 + W.SALT_LEN), env.subarray(8, 8 + W.SALT_LEN));
});

test("web rewrap interops with node.ts both ways", async () => {
  const re = await W.rewrap(oldM, newM, info, N.sealGcm(oldM, info, pt));
  assert.deepEqual(N.openGcm(newM, info, re), pt);
  const back = N.rewrap(newM, oldM, info, re);
  assert.deepEqual(await W.openGcm(oldM, info, back), pt);
});

test("web rewrap supports info change and rejects no-op", async () => {
  const env = await W.sealGcm(oldM, info, pt);
  const info2 = W.infoString("t", "web-rotate", "2");
  const re = await W.rewrap(oldM, oldM, info, env, info2);
  assert.deepEqual(await W.openGcm(oldM, info2, re), pt);
  await assert.rejects(W.rewrap(oldM, Uint8Array.from(oldM), info, env), /different master key or info/);
});

test("web rewrap rejects XTS, wrong key, tampering, bad key length", async () => {
  const xts = N.sealXts(oldM, info, pt, N.tweakFromSector(1n));
  await assert.rejects(W.rewrap(oldM, newM, info, xts), /GCM envelopes only/);
  const env = await W.sealGcm(oldM, info, pt);
  await assert.rejects(W.rewrap(newM, oldM, info, env), /authentication failed/);
  const bad = Uint8Array.from(env); bad[bad.length - 1] ^= 1;
  await assert.rejects(W.rewrap(oldM, newM, info, bad), /authentication failed/);
  await assert.rejects(W.rewrap(oldM, new Uint8Array(32), info, env), /64 bytes/);
});

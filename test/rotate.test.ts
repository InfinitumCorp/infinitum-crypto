import test from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/node.js";
import * as F from "../src/format.js";

const oldM = N.randomMaster();
const newM = N.randomMaster();
const info = F.infoString("t", "rotate", "1");
const pt = new TextEncoder().encode("rotate me please, 32+ bytes of data");

test("openAny dispatches on alg", () => {
  assert.deepEqual(N.openAny(oldM, info, N.sealGcm(oldM, info, pt)), pt);
  const tw = N.tweakFromSector(7n);
  assert.deepEqual(N.openAny(oldM, info, N.sealXts(oldM, info, pt, tw)), pt);
  assert.throws(() => N.openAny(oldM, info, pt), F.Inf5Error);
});

test("rewrap GCM: opens under new key only, fresh salt/nonce", () => {
  const env = N.sealGcm(oldM, info, pt);
  const re = N.rewrap(oldM, newM, info, env);
  assert.equal(re[5], F.ALG_GCM);
  assert.deepEqual(N.openGcm(newM, info, re), pt);
  assert.throws(() => N.openGcm(oldM, info, re), F.Inf5Error);
  assert.notDeepEqual(re.subarray(8, 8 + F.SALT_LEN), env.subarray(8, 8 + F.SALT_LEN));
});

test("rewrap XTS keeps alg and tweak", () => {
  const tw = N.tweakFromSector(123456789n);
  const env = N.sealXts(oldM, info, pt, tw);
  const re = N.rewrap(oldM, newM, info, env);
  assert.equal(re[5], F.ALG_XTS);
  const t0 = F.HEADER_LEN + F.SALT_LEN;
  assert.deepEqual(re.subarray(t0, t0 + 16), tw);
  assert.deepEqual(N.openXts(newM, info, re), pt);
  assert.throws(() => N.openXts(oldM, info, re), F.Inf5Error);
});

test("rewrap can rebind info under the same key", () => {
  const info2 = F.infoString("t", "rotate", "2");
  const re = N.rewrap(oldM, oldM, info, N.sealGcm(oldM, info, pt), info2);
  assert.deepEqual(N.openGcm(oldM, info2, re), pt);
  assert.throws(() => N.openGcm(oldM, info, re), F.Inf5Error);
});

test("rewrap rejects tampered input, wrong old key, no-op and bad key sizes", () => {
  const env = N.sealGcm(oldM, info, pt);
  const bad = Uint8Array.from(env); bad[bad.length - 1] ^= 1;
  assert.throws(() => N.rewrap(oldM, newM, info, bad), /authentication failed/);
  assert.throws(() => N.rewrap(newM, oldM, info, env), /authentication failed/);
  assert.throws(() => N.rewrap(oldM, oldM, info, env), /different master/);
  assert.throws(() => N.rewrap(oldM.subarray(0, 32), newM, info, env), /64 bytes/);
  assert.throws(() => N.rewrap(oldM, newM, info, pt), F.Inf5Error);
});

import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../src/web.js";
import * as N from "../src/node.js";

const m = W.randomMaster();
const info = W.infoString("t", "web-openany", "1");
const pt = new TextEncoder().encode("web openAny payload, longer than one block");

test("web openAny opens web and node GCM envelopes", async () => {
  assert.deepEqual(await W.openAny(m, info, await W.sealGcm(m, info, pt)), pt);
  assert.deepEqual(await W.openAny(m, info, N.sealGcm(m, info, pt)), pt);
});

test("web openAny rejects XTS with a clear Inf5Error (node still opens it)", async () => {
  const xts = N.sealXts(m, info, pt, new Uint8Array(W.XTS_TWEAK_LEN));
  await assert.rejects(W.openAny(m, info, xts), (e: unknown) =>
    e instanceof W.Inf5Error && /XTS/.test((e as Error).message));
  assert.deepEqual(N.openAny(m, info, xts), pt);
});

test("web openAny: tamper, wrong key, wrong info and bad headers throw Inf5Error", async () => {
  const env = await W.sealGcm(m, info, pt);
  const flipped = Uint8Array.from(env); flipped[flipped.length - 1] ^= 1;
  await assert.rejects(W.openAny(m, info, flipped), W.Inf5Error);
  await assert.rejects(W.openAny(W.randomMaster(), info, env), W.Inf5Error);
  await assert.rejects(W.openAny(m, info + "x", env), W.Inf5Error);
  await assert.rejects(W.openAny(m, info, env.subarray(0, 5)), W.Inf5Error);
  const badAlg = Uint8Array.from(env); badAlg[5] = 9;
  await assert.rejects(W.openAny(m, info, badAlg), W.Inf5Error);
  await assert.rejects(W.openAny(m, info, env.subarray(0, W.GCM_MIN_ENVELOPE - 1)), W.Inf5Error);
});

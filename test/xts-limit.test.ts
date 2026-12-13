// XTS data-unit limit: the advertised maximum round-trips, anything larger fails with Inf5Error.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as N from "../src/node.js";

const master = N.randomMaster();
const tweak = N.tweakFromSector(1n);

test("XTS seals and opens exactly XTS_MAX_LEN bytes", () => {
  const pt = new Uint8Array(F.XTS_MAX_LEN);
  pt[pt.length - 1] = 7;
  const back = N.openXts(master, "i", N.sealXts(master, "i", pt, tweak));
  assert.equal(Buffer.compare(back, pt), 0);
});

test("XTS refuses more than XTS_MAX_LEN bytes with Inf5Error", () => {
  const pt = new Uint8Array(F.XTS_MAX_LEN + 1);
  assert.throws(() => N.sealXts(master, "i", pt, tweak), F.Inf5Error);
  const key = new Uint8Array(64).map((_, i) => i);
  assert.throws(() => N.xtsRaw(key, tweak, pt, true), F.Inf5Error);
  assert.throws(() => N.xtsRaw(key, tweak, pt, false), F.Inf5Error);
});

test("openXts reports an authentic but over-size envelope as Inf5Error", () => {
  // What a native client without the limit could have written: valid MAC, body over the limit.
  const salt = new Uint8Array(F.SALT_LEN);
  const macKey = N.hkdfSha512(master, salt, "i", 128).subarray(64);
  const body = Buffer.concat([F.header(F.ALG_XTS), salt, tweak, new Uint8Array(F.XTS_MAX_LEN + 1)]);
  const mac = N.hmacSha512(macKey, Buffer.concat([body, Buffer.from("i")]));
  assert.throws(() => N.openXts(master, "i", Buffer.concat([body, mac])), { name: "Inf5Error", message: /at most/ });
});

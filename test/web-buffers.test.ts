// The web entry is async, so callers can reuse or wipe their buffers before the promise settles.
import test from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/node.js";
import * as web from "../src/web.js";

const bytes = (len: number, v: number) => new Uint8Array(len).fill(v);
const INFO = "inf512-v1|p|q|id";

test("web sealGcm uses the inputs as they were at call time", async () => {
  const master = bytes(64, 1), salt = bytes(32, 2), nonce = bytes(12, 3);
  const pt = Buffer.from("do not lose me"); // Buffer: its slice() would not copy
  const want = node.sealGcm(master, INFO, pt, { salt, nonce });
  const pending = web.sealGcm(master, INFO, pt, { salt, nonce });
  for (const b of [master, salt, nonce, pt]) b.fill(0);
  assert.deepEqual(await pending, want);
});

test("web openGcm and openAny tolerate the envelope buffer being reused", async () => {
  const master = bytes(64, 1), pt = bytes(40, 7);
  for (const open of [web.openGcm, web.openAny]) {
    const env = node.sealGcm(master, INFO, pt);
    const m = Uint8Array.from(master);
    const pending = open(m, INFO, env);
    env.fill(0);
    m.fill(0);
    assert.deepEqual(await pending, pt);
  }
});

test("web rewrap never seals under a new master wiped after the call", async () => {
  const oldMaster = bytes(64, 1), newMaster = bytes(64, 2), pt = bytes(40, 7);
  const env = node.sealGcm(oldMaster, INFO, pt);
  const wipedOld = Uint8Array.from(oldMaster), wipedNew = Uint8Array.from(newMaster);
  const pending = web.rewrap(wipedOld, wipedNew, INFO, env);
  for (const b of [wipedOld, wipedNew, env]) b.fill(0);
  const out = await pending;
  assert.deepEqual(node.openGcm(newMaster, INFO, out), pt);
  assert.throws(() => node.openGcm(bytes(64, 0), INFO, out), /authentication failed/);
});

test("web hmacSha512 reads key and data at call time", async () => {
  const key = bytes(64, 4), data = bytes(100, 5);
  const want = node.hmacSha512(key, data);
  const pending = web.hmacSha512(key, data);
  key.fill(0);
  data.fill(0);
  assert.deepEqual(await pending, want);
});

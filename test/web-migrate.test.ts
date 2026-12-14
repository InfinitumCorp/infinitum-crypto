// The web entry migrates legacy data to GCM envelopes with the same rules as node.ts.
import test from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/node.js";
import * as web from "../src/web.js";

const bytes = (len: number, v: number) => new Uint8Array(len).fill(v);
const INFO = "inf512-v1|p|q|id";
const master = bytes(64, 1);

test("web migrateToGcm seals legacy data into an envelope node.ts opens", async () => {
  for (const pt of [bytes(0, 0), bytes(40, 7), new TextEncoder().encode("INF5 but only text")]) {
    const env = await web.migrateToGcm(master, INFO, pt);
    assert.deepEqual(node.openGcm(master, INFO, env), pt);
  }
});

test("web migrateToGcm returns existing GCM and XTS envelopes unchanged", async () => {
  const gcm = node.sealGcm(master, INFO, bytes(0, 0));
  const xts = node.sealXts(master, INFO, bytes(16, 0), node.tweakFromSector(0n));
  for (const env of [gcm, xts]) assert.equal(await web.migrateToGcm(master, INFO, env), env);
});

test("web migrateToGcm seals header-only data one byte short of the minimum, like node", async () => {
  for (const [alg, min] of [[web.ALG_GCM, web.GCM_MIN_ENVELOPE], [web.ALG_XTS, web.XTS_MIN_ENVELOPE]]) {
    const short = new Uint8Array(min - 1);
    short.set(web.header(alg));
    const env = await web.migrateToGcm(master, INFO, short);
    assert.deepEqual(node.openGcm(master, INFO, env), short);
  }
});

test("web migrateToGcm uses the inputs as they were at call time", async () => {
  const m = Uint8Array.from(master), data = bytes(40, 7);
  const pending = web.migrateToGcm(m, INFO, data);
  m.fill(0);
  data.fill(0);
  assert.deepEqual(node.openGcm(master, INFO, await pending), bytes(40, 7));
});

test("web migrateToGcm rejects bad data and keys with Inf5Error", async () => {
  for (const data of ["legacy text", new ArrayBuffer(8), null, undefined]) {
    await assert.rejects(web.migrateToGcm(master, INFO, data as unknown as Uint8Array), { name: "Inf5Error" });
  }
  await assert.rejects(web.migrateToGcm(bytes(32, 1), INFO, bytes(8, 1)), { name: "Inf5Error" });
});

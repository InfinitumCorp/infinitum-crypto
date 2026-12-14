import test from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/index.js";
import * as web from "../src/web.js";

const master = node.randomMaster();
const info = node.infoString("p", "migrate", "1");
const envelope = node.sealGcm(master, info, new Uint8Array(16));
// Envelope-shaped values that are not bytes, as an untyped caller might pass them.
const lookalikes: [string, any][] = [
  ["number array", Array.from(envelope)],
  ["Uint16Array", Uint16Array.from(envelope)],
  ["array-like object", { ...Array.from(envelope), length: envelope.length }],
];

test("isEnvelope is true only for bytes", () => {
  assert.equal(node.isEnvelope(envelope), true);
  assert.equal(node.isEnvelope(Buffer.from(envelope)), true);
  for (const [name, v] of lookalikes) assert.equal(node.isEnvelope(v), false, name);
});

test("migrateToGcm never passes a non-bytes lookalike through as already sealed", async () => {
  for (const [name, v] of lookalikes) {
    assert.throws(() => node.migrateToGcm(master, info, v), node.Inf5Error, name);
    await assert.rejects(web.migrateToGcm(master, info, v), web.Inf5Error, name);
  }
});

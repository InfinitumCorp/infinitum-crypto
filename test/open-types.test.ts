import { test } from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/index.js";
import * as web from "../src/web.js";

const master = new Uint8Array(64).fill(7);
const next = new Uint8Array(64).fill(9);
const info = node.infoString("p", "u", "1");

// What untyped callers can pass in place of an envelope.
const bad = (env: Uint8Array): unknown[] => [
  undefined, null, "INF5", env.buffer, Array.from(env), new Uint16Array(env), new DataView(env.buffer),
];

test("open and rewrap reject a non-Uint8Array envelope with Inf5Error (node)", () => {
  const env = node.sealGcm(master, info, new Uint8Array(4));
  for (const v of bad(env)) {
    const x = v as Uint8Array;
    for (const f of [
      () => node.openGcm(master, info, x),
      () => node.openXts(master, info, x),
      () => node.openAny(master, info, x),
      () => node.rewrap(master, next, info, x),
    ]) assert.throws(f, node.Inf5Error);
  }
});

test("open and rewrap reject a non-Uint8Array envelope with Inf5Error (web)", async () => {
  const env = await web.sealGcm(master, info, new Uint8Array(4));
  for (const v of bad(env)) {
    const x = v as Uint8Array;
    for (const f of [
      () => web.openGcm(master, info, x),
      () => web.openAny(master, info, x),
      () => web.rewrap(master, next, info, x),
    ]) await assert.rejects(f, web.Inf5Error);
  }
});

test("xtsRaw rejects data that is not a Uint8Array", () => {
  const key = Uint8Array.from({ length: 64 }, (_, i) => i);
  const tweak = node.tweakFromSector(1n);
  for (const v of [undefined, "a".repeat(32), new Uint32Array(16), new Array(16).fill(0)]) {
    for (const enc of [true, false]) {
      assert.throws(() => node.xtsRaw(key, tweak, v as unknown as Uint8Array, enc), node.Inf5Error);
    }
  }
});

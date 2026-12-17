import { test } from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/index.js";
import * as web from "../src/web.js";

const master = new Uint8Array(64).map((_, i) => i);
const next = new Uint8Array(64).map((_, i) => 255 - i);
const info = node.infoString("test", "open-master", "1");
const pt = new Uint8Array(16).fill(7);
const gcm = node.sealGcm(master, info, pt);
const xts = node.sealXts(master, info, pt, node.tweakFromSector(1n));
const bad: unknown[] = [undefined, null, 64, {}, new Array(64).fill(1), new ArrayBuffer(64), new Uint8Array(32)];

test("Node open paths, rewrap and xtsRaw throw Inf5Error for a missing or non-byte key", () => {
  for (const v of bad) {
    const k = v as Uint8Array;
    assert.throws(() => node.openGcm(k, info, gcm), node.Inf5Error);
    assert.throws(() => node.openXts(k, info, xts), node.Inf5Error);
    assert.throws(() => node.openAny(k, info, gcm), node.Inf5Error);
    assert.throws(() => node.rewrap(k, next, info, gcm), node.Inf5Error);
    assert.throws(() => node.xtsRaw(k, new Uint8Array(16), pt, true), node.Inf5Error);
  }
});

test("web open paths and rewrap throw Inf5Error for a missing or non-byte key", async () => {
  for (const v of [...bad, "k".repeat(64)]) {
    const k = v as Uint8Array;
    await assert.rejects(web.openGcm(k, info, gcm), web.Inf5Error);
    await assert.rejects(web.openAny(k, info, gcm), web.Inf5Error);
    await assert.rejects(web.rewrap(k, next, info, gcm), web.Inf5Error);
  }
});

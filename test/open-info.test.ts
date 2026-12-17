import { test } from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/index.js";

const master = new Uint8Array(64).map((_, i) => i);
const next = new Uint8Array(64).map((_, i) => 255 - i);
const info = node.infoString("test", "open-info", "1");
const pt = new Uint8Array(16).fill(7);
const gcm = node.sealGcm(master, info, pt);
const xts = node.sealXts(master, info, pt, node.tweakFromSector(1n));

test("Node open paths, rewrap and hkdfSha512 throw Inf5Error for a missing or non-text info", () => {
  for (const v of [undefined, null, 42, {}]) {
    const i = v as string;
    assert.throws(() => node.openGcm(master, i, gcm), node.Inf5Error);
    assert.throws(() => node.openXts(master, i, xts), node.Inf5Error);
    assert.throws(() => node.openAny(master, i, gcm), node.Inf5Error);
    assert.throws(() => node.hkdfSha512(master, master, i, 32), node.Inf5Error);
    assert.throws(() => node.rewrap(master, next, i, gcm, info), node.Inf5Error);
  }
});

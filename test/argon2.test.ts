// argon2idMaster parameter hardening: cost floor, integer/range validation, Inf5Error everywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as N from "../src/node.js";

const isInf5 = (e: unknown) => e instanceof F.Inf5Error;
const pw = new TextEncoder().encode("correct horse");
const salt = new Uint8Array(16).fill(0x10);
const info = F.infoString("demo", "argon2", "1");

test("cost floor constants match the documented OWASP minimum", () => {
  assert.equal(N.ARGON2_MIN_MEMORY_KIB, 19456);
  assert.equal(N.ARGON2_MIN_PASSES, 2);
  assert.equal(N.ARGON2_MAX_PARALLELISM, 255);
});

test("params at the floor derive a 64-byte master deterministically", () => {
  const p = { memory: N.ARGON2_MIN_MEMORY_KIB, passes: N.ARGON2_MIN_PASSES, parallelism: 1 };
  const a = N.argon2idMaster(pw, salt, info, p);
  assert.equal(a.length, F.MASTER_LEN);
  assert.deepEqual(N.argon2idMaster(pw, salt, info, p), a);
  assert.notDeepEqual(N.argon2idMaster(pw, salt, F.infoString("demo", "argon2", "2"), p), a);
});

test("below-floor memory or passes is rejected unless unsafeLowCost is set", () => {
  assert.throws(() => N.argon2idMaster(pw, salt, info, { memory: N.ARGON2_MIN_MEMORY_KIB - 1 }), isInf5);
  assert.throws(() => N.argon2idMaster(pw, salt, info, { memory: 64, passes: 2 }), isInf5);
  assert.throws(() => N.argon2idMaster(pw, salt, info, { passes: 1 }), isInf5);
  const weak = N.argon2idMaster(pw, salt, info, { memory: 64, passes: 1, unsafeLowCost: true });
  assert.equal(weak.length, F.MASTER_LEN);
});

test("non-integer, zero, negative or non-number params throw Inf5Error (even with unsafeLowCost)", () => {
  // null is not undefined: it must not silently fall back to the default.
  const bad: unknown[] = [0, -1, 1.5, NaN, Infinity, "64", null];
  for (const v of bad) {
    for (const k of ["memory", "passes", "parallelism"]) {
      const p = { memory: 64, passes: 2, parallelism: 1, unsafeLowCost: true, [k]: v } as unknown as N.Argon2Params;
      assert.throws(() => N.argon2idMaster(pw, salt, info, p), isInf5, `${k}=${String(v)}`);
    }
  }
});

test("parallelism range and per-lane memory minimum", () => {
  assert.throws(() => N.argon2idMaster(pw, salt, info, { parallelism: 256 }), isInf5);
  assert.throws(() => N.argon2idMaster(pw, salt, info, { memory: 31, passes: 2, parallelism: 4, unsafeLowCost: true }), isInf5);
  const ok = N.argon2idMaster(pw, salt, info, { memory: 32, passes: 2, parallelism: 4, unsafeLowCost: true });
  assert.equal(ok.length, F.MASTER_LEN);
});

test("short or non-byte salt and non-byte password throw Inf5Error", () => {
  assert.throws(() => N.argon2idMaster(pw, new Uint8Array(15), info), isInf5);
  const loose = N.argon2idMaster as unknown as (...a: unknown[]) => Uint8Array;
  assert.throws(() => loose("password", salt, info), isInf5);
  assert.throws(() => loose(pw, "0123456789abcdef0123", info), isInf5);
});

test("non-string info throws Inf5Error (arrays would otherwise derive one shared master)", () => {
  const loose = N.argon2idMaster as unknown as (...a: unknown[]) => Uint8Array;
  const p = { memory: 64, passes: 2, unsafeLowCost: true };
  for (const v of [["a"], ["b"], undefined, null, 1, {}]) {
    assert.throws(() => loose(pw, salt, v, p), isInf5, `info=${JSON.stringify(v)}`);
  }
});

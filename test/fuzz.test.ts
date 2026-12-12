// Envelope fuzz: every truncation, bit flip, splice or garbage input must throw
// Inf5Error (never return data, never throw a different error type).
// Deterministic PRNG so failures are reproducible.
import test from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/node.js";
import * as W from "../src/web.js";
import * as F from "../src/format.js";

function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = prng(0x1f5);
const int = (n: number) => Math.floor(rnd() * n);
const bytes = (n: number) => Uint8Array.from({ length: n }, () => int(256));

const M = N.randomMaster();
const info = F.infoString("t", "fuzz", "1");
const pt = bytes(77);
const tw = N.tweakFromSector(42n);
const gcm = N.sealGcm(M, info, pt);
const xts = N.sealXts(M, info, pt, tw);

function rejects(fn: () => unknown, what: string) {
  assert.throws(fn, (e: unknown) => e instanceof F.Inf5Error, what);
}
async function rejectsAsync(fn: () => Promise<unknown>, what: string) {
  await assert.rejects(fn, (e: unknown) => e instanceof F.Inf5Error, what);
}
function flip(env: Uint8Array, bit: number): Uint8Array {
  const out = env.slice();
  out[bit >> 3] ^= 1 << (bit & 7);
  return out;
}

const cases: Array<[string, Uint8Array, (e: Uint8Array) => Uint8Array]> = [
  ["gcm", gcm, (e) => N.openGcm(M, info, e)],
  ["xts", xts, (e) => N.openXts(M, info, e)],
];

for (const [name, env, open] of cases) {
  test(`${name}: sanity, untouched envelope opens`, () => {
    assert.deepEqual(open(env), pt);
    assert.deepEqual(N.openAny(M, info, env), pt);
  });

  test(`${name}: every truncation is rejected`, () => {
    for (let n = 0; n < env.length; n++) {
      rejects(() => open(env.subarray(0, n)), `${name} truncated to ${n}`);
      rejects(() => N.openAny(M, info, env.subarray(0, n)), `${name} openAny truncated to ${n}`);
    }
  });

  test(`${name}: every single-bit flip is rejected`, () => {
    for (let bit = 0; bit < env.length * 8; bit++) {
      rejects(() => open(flip(env, bit)), `${name} bit ${bit}`);
    }
  });

  test(`${name}: random multi-byte corruption, appended bytes, and prefix drops are rejected`, () => {
    for (let i = 0; i < 300; i++) {
      const e = env.slice();
      const k = 1 + int(8);
      for (let j = 0; j < k; j++) e[int(e.length)] ^= 1 + int(255);
      rejects(() => open(e), `${name} corrupt #${i}`);
      const grown = new Uint8Array(env.length + 1 + int(32));
      grown.set(env);
      grown.set(bytes(grown.length - env.length), env.length);
      rejects(() => open(grown), `${name} appended #${i}`);
      rejects(() => open(env.subarray(1 + int(env.length - 1))), `${name} prefix drop #${i}`);
    }
  });

  test(`${name}: wrong key or info is rejected`, () => {
    rejects(() => N.openAny(N.randomMaster(), info, env), `${name} wrong key`);
    rejects(() => N.openAny(M, F.infoString("t", "fuzz", "2"), env), `${name} wrong info`);
  });
}

test("garbage inputs with and without a valid header are rejected", () => {
  for (let i = 0; i < 300; i++) {
    const g = bytes(int(256));
    rejects(() => N.openAny(M, info, g), `garbage #${i}`);
    for (const alg of [F.ALG_GCM, F.ALG_XTS]) {
      const h = new Uint8Array(F.HEADER_LEN + int(256));
      h.set(F.header(alg));
      h.set(bytes(h.length - F.HEADER_LEN), F.HEADER_LEN);
      rejects(() => N.openAny(M, info, h), `alg ${alg} garbage #${i}`);
    }
  }
});

test("splicing the GCM body under an XTS header (and vice versa) is rejected", () => {
  const a = gcm.slice(); a[5] = F.ALG_XTS;
  const b = xts.slice(); b[5] = F.ALG_GCM;
  rejects(() => N.openAny(M, info, a), "gcm->xts");
  rejects(() => N.openAny(M, info, b), "xts->gcm");
  rejects(() => N.openGcm(M, info, xts), "openGcm on xts");
  rejects(() => N.openXts(M, info, gcm), "openXts on gcm");
});

test("web openGcm: truncations, bit flips, and garbage reject with Inf5Error", async () => {
  assert.deepEqual(await W.openGcm(M, info, gcm), pt);
  for (let n = 0; n < gcm.length; n += 3) {
    await rejectsAsync(() => W.openGcm(M, info, gcm.subarray(0, n)), `web truncated to ${n}`);
  }
  for (let bit = 0; bit < gcm.length * 8; bit += 5) {
    await rejectsAsync(() => W.openGcm(M, info, flip(gcm, bit)), `web bit ${bit}`);
  }
  for (let i = 0; i < 50; i++) {
    await rejectsAsync(() => W.openGcm(M, info, bytes(int(200))), `web garbage #${i}`);
  }
  await rejectsAsync(() => W.openGcm(M, info, xts), "web openGcm on xts");
});

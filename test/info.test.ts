// infoString domain separation: distinct triples must never collide, bad components throw Inf5Error.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/format.js";
import * as W from "../src/web.js";

const isInf5 = (e: unknown) => e instanceof F.Inf5Error;

test("infoString formats the frozen inf512-v1 layout", () => {
  assert.equal(F.infoString("demo", "records", "id-1"), "inf512-v1|demo|records|id-1");
  assert.equal(W.infoString, F.infoString);
});

test("infoString rejects empty components with Inf5Error", () => {
  assert.throws(() => F.infoString("", "p", "1"), isInf5);
  assert.throws(() => F.infoString("a", "", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p", ""), isInf5);
});

test("infoString rejects '|' in any component with Inf5Error (no ambiguous splits)", () => {
  assert.throws(() => F.infoString("a|b", "p", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p|q", "1"), isInf5);
  assert.throws(() => F.infoString("a", "p", "1|2"), isInf5);
});

test("infoString rejects non-string components from untyped callers", () => {
  const bad = F.infoString as unknown as (...a: unknown[]) => string;
  assert.throws(() => bad(undefined, "p", "1"), isInf5);
  assert.throws(() => bad("a", 42, "1"), isInf5);
  assert.throws(() => bad("a", "p", null), isInf5);
});

test("distinct triples give distinct info strings", () => {
  const triples: [string, string, string][] = [
    ["a", "b", "c"], ["a", "bc", "x"], ["ab", "c", "x"], ["a", "b", "cx"], ["x", "a", "bc"],
  ];
  const seen = new Set(triples.map((t) => F.infoString(...t)));
  assert.equal(seen.size, triples.length);
});

test("Inf5Error has a stable name and is still an Error", () => {
  const e = new F.Inf5Error("x");
  assert.equal(e.name, "Inf5Error");
  assert.ok(e instanceof Error);
  assert.match(String(e), /^Inf5Error: x$/);
});

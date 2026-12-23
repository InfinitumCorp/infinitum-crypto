import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '../src/ontology.js';

test('canonicalJson: key order independent, drops undefined, rejects non-finite', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(canonicalJson(undefined), 'null');
  assert.throws(() => canonicalJson({ x: Infinity }));
  assert.throws(() => canonicalJson(NaN));
});

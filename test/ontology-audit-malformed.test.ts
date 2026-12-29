import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyAuditChain } from '../src/ontology.js';

test('verifyAuditChain accepts an empty log', () => {
  assert.deepEqual(verifyAuditChain([]), { valid: true });
});

test('verifyAuditChain rejects non-array input', () => {
  for (const bad of [null, undefined, {}, 'x', 5]) {
    const r = verifyAuditChain(bad as any);
    assert.equal(r.valid, false);
    assert.equal(r.brokenAt, 0);
  }
});

test('verifyAuditChain rejects malformed entries without throwing', () => {
  for (const bad of [null, 7, 'e', [] as any]) {
    const r = verifyAuditChain([bad as any]);
    assert.equal(r.valid, false);
    assert.equal(r.brokenAt, 0);
    assert.equal(r.reason, 'entry is not an object');
  }
});

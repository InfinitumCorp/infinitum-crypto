import test from 'node:test';
import assert from 'node:assert/strict';
import { createCryptoOntology } from '../src/ontology-domain.js';

test('unknown tool names fail cleanly without auditing', () => {
  const { api, context } = createCryptoOntology() as any;
  const before = context.auditLog.length;
  const res = api.handleToolCall({ tool: 'ontology_does_not_exist', arguments: {} });
  assert.equal(res.success, false);
  assert.match(String(res.error), /ontology_does_not_exist/);
  assert.equal(context.auditLog.length, before);
});

test('prototype-polluting tool names are not dispatched', () => {
  const { api } = createCryptoOntology() as any;
  for (const tool of ['__proto__', 'constructor', 'toString']) {
    const res = api.handleToolCall({ tool, arguments: {} });
    assert.equal(res.success, false);
  }
});

test('traverse over an unknown link type returns a failure or empty result, never throws', () => {
  const { api } = createCryptoOntology() as any;
  const res = api.handleToolCall({ tool: 'ontology_traverse', arguments: { startId: 'x', linkTypeName: 'nope' } });
  assert.equal(typeof res.success, 'boolean');
});

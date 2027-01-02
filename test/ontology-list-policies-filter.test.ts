import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { OntologyApiServer } from '../src/ontology-api.js';
import { createCryptoOntology } from '../src/ontology-domain.js';

test('ontology_list_policies returns [] when no policy engine is installed', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const res = api.handleToolCall({ tool: 'ontology_list_policies', arguments: {} });
  assert.equal(res.success, true);
  assert.deepEqual(res.data, []);
});

test('ontology_list_policies filters by objectType and unknown type yields empty', () => {
  const { api } = createCryptoOntology() as any;
  const all = api.handleToolCall({ tool: 'ontology_list_policies', arguments: {} }).data;
  assert.ok(all.length > 0);
  const wallet = api.handleToolCall({ tool: 'ontology_list_policies', arguments: { objectType: 'Wallet' } }).data;
  assert.ok(wallet.length > 0 && wallet.length <= all.length);
  assert.ok(wallet.every((p: any) => p.objectType === 'Wallet'));
  const none = api.handleToolCall({ tool: 'ontology_list_policies', arguments: { objectType: 'Nope' } }).data;
  assert.deepEqual(none, []);
});

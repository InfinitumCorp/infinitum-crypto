import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { reachable, findPaths, MAX_TRAVERSAL_DEPTH } from '../src/ontology-query.js';

function ctx(): OntologyContext {
  const c = new OntologyContext();
  c.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  c.putObject('Asset', { symbol: 'BTC' });
  return c;
}

test('reachable: rejects depth outside 1..MAX_TRAVERSAL_DEPTH', () => {
  const c = ctx();
  const start = { type: 'Asset', id: 'BTC' };
  for (const d of [0, -1, 1.5, MAX_TRAVERSAL_DEPTH + 1, NaN]) {
    assert.throws(() => reachable(c, start, d), /maxDepth must be/);
  }
  assert.deepEqual(reachable(c, start, MAX_TRAVERSAL_DEPTH), []);
});

test('reachable: unknown start node is an error, not an empty result', () => {
  assert.throws(() => reachable(ctx(), { type: 'Asset', id: 'NOPE' }, 2), /not found/);
});

test('findPaths: rejects out-of-range depth', () => {
  const c = ctx();
  const a = { type: 'Asset', id: 'BTC' };
  assert.throws(() => findPaths(c, a, a, 0), /maxDepth must be/);
});

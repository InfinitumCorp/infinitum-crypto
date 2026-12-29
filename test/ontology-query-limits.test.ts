import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { queryObjects, MAX_QUERY_LIMIT } from '../src/ontology-query.js';

function ctxWithAssets(n: number): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  for (let i = 0; i < n; i++) ctx.putObject('Asset', { symbol: `A${String(i).padStart(3, '0')}` });
  return ctx;
}

test('queryObjects: rejects out-of-range limit and offset', () => {
  const ctx = ctxWithAssets(3);
  assert.throws(() => queryObjects(ctx, 'Asset', { limit: MAX_QUERY_LIMIT + 1 }), /limit must be/);
  assert.throws(() => queryObjects(ctx, 'Asset', { limit: -1 }), /limit must be/);
  assert.throws(() => queryObjects(ctx, 'Asset', { limit: 1.5 }), /limit must be/);
  assert.throws(() => queryObjects(ctx, 'Asset', { offset: -1 }), /offset must be/);
});

test('queryObjects: limit 0 returns total but no items; offset pages deterministically', () => {
  const ctx = ctxWithAssets(5);
  const none = queryObjects(ctx, 'Asset', { limit: 0 });
  assert.equal(none.total, 5);
  assert.equal(none.items.length, 0);
  const page = queryObjects(ctx, 'Asset', { limit: 2, offset: 3 });
  assert.deepEqual(page.items.map(i => i.symbol), ['A003', 'A004']);
  assert.equal(queryObjects(ctx, 'Asset', { offset: 99 }).items.length, 0);
});

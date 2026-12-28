import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { queryObjects, MAX_QUERY_LIMIT } from '../src/ontology-query.js';

function ctxWith(n: number): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  for (let i = 0; i < n; i++) ctx.putObject('Asset', { symbol: `A${String(i).padStart(2, '0')}` });
  return ctx;
}

test('pagination: pages are disjoint, ordered and total is unaffected by limit/offset', () => {
  const ctx = ctxWith(5);
  const p1 = queryObjects(ctx, 'Asset', { limit: 2, offset: 0 });
  const p2 = queryObjects(ctx, 'Asset', { limit: 2, offset: 2 });
  const p3 = queryObjects(ctx, 'Asset', { limit: 2, offset: 4 });
  assert.deepEqual([p1, p2, p3].map(p => p.total), [5, 5, 5]);
  assert.deepEqual([...p1.items, ...p2.items, ...p3.items].map(o => o.symbol), ['A00', 'A01', 'A02', 'A03', 'A04']);
  assert.equal(queryObjects(ctx, 'Asset', { offset: 99 }).items.length, 0);
  assert.equal(queryObjects(ctx, 'Asset', { limit: 0 }).items.length, 0);
});

test('pagination: invalid limit/offset are rejected', () => {
  const ctx = ctxWith(1);
  for (const limit of [-1, 1.5, NaN, MAX_QUERY_LIMIT + 1]) {
    assert.throws(() => queryObjects(ctx, 'Asset', { limit }), /limit must be/);
  }
  for (const offset of [-1, 0.5, NaN]) {
    assert.throws(() => queryObjects(ctx, 'Asset', { offset }), /offset must be/);
  }
  assert.equal(queryObjects(ctx, 'Asset', { limit: MAX_QUERY_LIMIT }).total, 1);
});

test('pagination: returned items are copies, not live store references', () => {
  const ctx = ctxWith(1);
  const r = queryObjects(ctx, 'Asset');
  (r.items[0] as any).symbol = 'MUTATED';
  assert.equal(queryObjects(ctx, 'Asset').items[0].symbol, 'A00');
});

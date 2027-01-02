import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { aggregateMetric } from '../src/ontology-query.js';

function ctxWithMetric(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Portfolio', primaryKey: 'id', version: 1,
    properties: {
      id: { name: 'id', type: 'string', required: true },
      valueUsd: { name: 'valueUsd', type: 'number' }
    }
  });
  ctx.registerMetric({
    name: 'portfolio_value', targetObjectType: 'Portfolio', description: 'USD value',
    computation: (o: Record<string, any>) => o.valueUsd
  } as any);
  return ctx;
}

test('aggregateMetric: no objects yields no groups; no filter match yields no groups', () => {
  const ctx = ctxWithMetric();
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_value'), []);
  ctx.putObject('Portfolio', { id: 'p1', valueUsd: 10 });
  assert.deepEqual(
    aggregateMetric(ctx, 'portfolio_value', { filters: [{ property: 'valueUsd', op: 'gt', value: 99 }] }),
    []
  );
});

test('aggregateMetric: rejects non-array filters', () => {
  const ctx = ctxWithMetric();
  assert.throws(() => aggregateMetric(ctx, 'portfolio_value', { filters: {} as any }), /filters must be an array/);
});

test('aggregateMetric: non-numeric metric value rejects for sum but count still works', () => {
  const ctx = ctxWithMetric();
  ctx.registerMetric({
    name: 'portfolio_label', targetObjectType: 'Portfolio', description: 'text',
    computation: () => 'abc'
  } as any);
  ctx.putObject('Portfolio', { id: 'p1', valueUsd: 1 });
  assert.throws(() => aggregateMetric(ctx, 'portfolio_label', { fn: 'sum' }), /non-numeric/);
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_label', { fn: 'count' }), [{ key: null, count: 1, value: 1 }]);
});

test('aggregateMetric: objects missing the groupBy property form a trailing null group', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Portfolio', primaryKey: 'id', version: 1,
    properties: {
      id: { name: 'id', type: 'string', required: true },
      valueUsd: { name: 'valueUsd', type: 'number' },
      owner: { name: 'owner', type: 'string' }
    }
  });
  ctx.registerMetric({
    name: 'portfolio_value', targetObjectType: 'Portfolio', description: 'USD',
    computation: (o: Record<string, any>) => o.valueUsd
  } as any);
  ctx.putObject('Portfolio', { id: 'a', valueUsd: 5, owner: 'z' });
  ctx.putObject('Portfolio', { id: 'b', valueUsd: 7 });
  const res = aggregateMetric(ctx, 'portfolio_value', { groupBy: 'owner' });
  assert.deepEqual(res, [{ key: 'z', count: 1, value: 5 }, { key: null, count: 1, value: 7 }]);
});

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

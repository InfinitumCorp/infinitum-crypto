import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { OntologyApiServer } from '../src/ontology-api.js';
import { queryObjects, neighbours, reachable, findPaths, aggregateMetric, MAX_TRAVERSAL_DEPTH } from '../src/ontology-query.js';

/** Deterministic fixture: Wallets, Assets, Chains, Transactions, Portfolios. */
function fixture(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Wallet', primaryKey: 'address', version: 1,
    properties: {
      address: { name: 'address', type: 'address', required: true },
      label: { name: 'label', type: 'string' },
      riskScore: { name: 'riskScore', type: 'number' }
    }
  });
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true }, priceUsd: { name: 'priceUsd', type: 'number' } }
  });
  ctx.registerObjectType({
    name: 'Chain', primaryKey: 'chainId', version: 1,
    properties: { chainId: { name: 'chainId', type: 'number', required: true }, name: { name: 'name', type: 'string' } }
  });
  ctx.registerObjectType({
    name: 'Transaction', primaryKey: 'txHash', version: 1,
    properties: { txHash: { name: 'txHash', type: 'string', required: true }, valueUsd: { name: 'valueUsd', type: 'number' } }
  });
  ctx.registerObjectType({
    name: 'Portfolio', primaryKey: 'id', version: 1,
    properties: {
      id: { name: 'id', type: 'string', required: true },
      owner: { name: 'owner', type: 'string' },
      valueUsd: { name: 'valueUsd', type: 'number' }
    }
  });
  ctx.registerLinkType({ name: 'Wallet-holds-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many' });
  ctx.registerLinkType({ name: 'Asset-on-Chain', sourceType: 'Asset', targetType: 'Chain', cardinality: 'many-to-one' });
  ctx.registerLinkType({ name: 'Transaction-from-Wallet', sourceType: 'Transaction', targetType: 'Wallet', cardinality: 'many-to-one' });
  ctx.registerLinkType({ name: 'Transaction-to-Wallet', sourceType: 'Transaction', targetType: 'Wallet', cardinality: 'many-to-one' });
  ctx.registerMetric({ name: 'portfolio_value', targetObjectType: 'Portfolio', computation: o => o.valueUsd ?? 0 });

  ctx.putObject('Wallet', { address: '0xaaa', label: 'Treasury', riskScore: 10 });
  ctx.putObject('Wallet', { address: '0xbbb', label: 'Hot wallet', riskScore: 70 });
  ctx.putObject('Wallet', { address: '0xccc', riskScore: 40 });
  ctx.putObject('Asset', { symbol: 'ETH', priceUsd: 3000 });
  ctx.putObject('Asset', { symbol: 'USDC', priceUsd: 1 });
  ctx.putObject('Chain', { chainId: 1, name: 'Ethereum' });
  ctx.putObject('Chain', { chainId: 10, name: 'Optimism' });
  ctx.putObject('Transaction', { txHash: '0xt1', valueUsd: 500 });
  ctx.putObject('Transaction', { txHash: '0xt2', valueUsd: 50 });
  ctx.putObject('Portfolio', { id: 'p1', owner: 'alice', valueUsd: 1000 });
  ctx.putObject('Portfolio', { id: 'p2', owner: 'alice', valueUsd: 250 });
  ctx.putObject('Portfolio', { id: 'p3', owner: 'bob', valueUsd: 4000 });
  ctx.putObject('Portfolio', { id: 'p4', valueUsd: 7 });

  ctx.addLink('Wallet-holds-Asset', '0xaaa', 'ETH');
  ctx.addLink('Wallet-holds-Asset', '0xaaa', 'USDC');
  ctx.addLink('Wallet-holds-Asset', '0xbbb', 'USDC');
  ctx.addLink('Asset-on-Chain', 'ETH', '1');
  ctx.addLink('Asset-on-Chain', 'USDC', '1');
  ctx.addLink('Transaction-from-Wallet', '0xt1', '0xaaa');
  ctx.addLink('Transaction-to-Wallet', '0xt1', '0xbbb');
  ctx.addLink('Transaction-from-Wallet', '0xt2', '0xbbb');
  ctx.addLink('Transaction-to-Wallet', '0xt2', '0xccc');
  return ctx;
}

test('queryObjects: declarative filters, sort, pagination', () => {
  const ctx = fixture();
  const risky = queryObjects(ctx, 'Wallet', { filters: [{ property: 'riskScore', op: 'gte', value: 40 }], sortBy: 'riskScore', sortDir: 'desc' });
  assert.equal(risky.total, 2);
  assert.deepEqual(risky.items.map(w => w.address), ['0xbbb', '0xccc']);

  assert.deepEqual(queryObjects(ctx, 'Wallet', { filters: [{ property: 'label', op: 'contains', value: 'TREAS' }] }).items.map(w => w.address), ['0xaaa']);
  assert.equal(queryObjects(ctx, 'Wallet', { filters: [{ property: 'label', op: 'exists' }] }).total, 2);
  assert.equal(queryObjects(ctx, 'Wallet', { filters: [{ property: 'label', op: 'exists', value: false }] }).total, 1);
  assert.deepEqual(queryObjects(ctx, 'Asset', { filters: [{ property: 'symbol', op: 'in', value: ['ETH', 'BTC'] }] }).items.map(a => a.symbol), ['ETH']);
  assert.equal(queryObjects(ctx, 'Wallet', { filters: [{ property: 'address', op: 'prefix', value: '0xb' }] }).total, 1);
  assert.equal(queryObjects(ctx, 'Wallet', { filters: [{ property: 'riskScore', op: 'neq', value: 10 }] }).total, 2);
  // type-mismatched range comparisons never match
  assert.equal(queryObjects(ctx, 'Wallet', { filters: [{ property: 'riskScore', op: 'gt', value: '5' }] }).total, 0);

  const page = queryObjects(ctx, 'Portfolio', { limit: 2, offset: 1 });
  assert.equal(page.total, 4);
  assert.deepEqual(page.items.map(p => p.id), ['p2', 'p3']);

  // results are copies; mutating them doesn't touch the store
  page.items[0].valueUsd = -1;
  assert.equal(ctx.getObject('Portfolio', 'p2')!.valueUsd, 250);
});

test('queryObjects: rejects bad filters and limits', () => {
  const ctx = fixture();
  assert.throws(() => queryObjects(ctx, 'Nope'), /not registered/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { filters: [{ property: 'x', op: 'like' as any, value: 1 }] }), /Unknown filter op/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { filters: [{ property: 'x', op: 'in', value: 1 }] }), /array/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { filters: [{ property: 'x', op: 'contains', value: 1 }] }), /string/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { limit: 5000 }), /limit/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { offset: -1 }), /offset/);
});

test('neighbours: direction and link type filtering, typed endpoints', () => {
  const ctx = fixture();
  const out = neighbours(ctx, { type: 'Wallet', id: '0xaaa' }, { direction: 'out' });
  assert.deepEqual(out.map(n => n.node.id).sort(), ['ETH', 'USDC']);
  assert.ok(out.every(n => n.node.type === 'Asset' && n.direction === 'out'));

  const incoming = neighbours(ctx, { type: 'Wallet', id: '0xbbb' }, { direction: 'in' });
  assert.deepEqual(incoming.map(n => `${n.linkTypeName}:${n.node.id}`).sort(), ['Transaction-from-Wallet:0xt2', 'Transaction-to-Wallet:0xt1']);

  const onlyTo = neighbours(ctx, { type: 'Wallet', id: '0xbbb' }, { linkTypes: ['Transaction-to-Wallet'] });
  assert.deepEqual(onlyTo.map(n => n.node.id), ['0xt1']);

  // Chain 1 is only an Asset-on-Chain target
  assert.deepEqual(neighbours(ctx, { type: 'Chain', id: '1' }).map(n => n.node.id).sort(), ['ETH', 'USDC']);
});

test('reachable and findPaths: multi-hop with depth limits and cycle safety', () => {
  const ctx = fixture();
  const r1 = reachable(ctx, { type: 'Wallet', id: '0xaaa' }, 1, { direction: 'out' });
  assert.deepEqual(r1.map(r => r.node.id).sort(), ['ETH', 'USDC']);
  const r2 = reachable(ctx, { type: 'Wallet', id: '0xaaa' }, 2, { direction: 'out' });
  assert.deepEqual(r2.find(r => r.node.type === 'Chain'), { node: { type: 'Chain', id: '1' }, depth: 2 });

  // Undirected: 0xaaa -> t1 -> 0xbbb -> t2 -> 0xccc is 4 hops
  const both = reachable(ctx, { type: 'Wallet', id: '0xaaa' }, MAX_TRAVERSAL_DEPTH);
  const ccc = both.find(r => r.node.id === '0xccc')!;
  assert.equal(ccc.depth, 4);
  assert.equal(new Set(both.map(r => `${r.node.type}:${r.node.id}`)).size, both.length);

  const paths = findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xbbb' }, 3);
  assert.ok(paths.length >= 2);
  // shortest first: via t1 (2 hops) and via shared USDC (2 hops)
  assert.equal(paths[0].steps.length, 2);
  for (let i = 1; i < paths.length; i++) assert.ok(paths[i].steps.length >= paths[i - 1].steps.length);
  assert.ok(paths.every(p => p.steps.length <= 3));
  assert.ok(paths.some(p => p.steps.map(s => s.node.id).join('>') === '0xt1>0xbbb'));

  assert.deepEqual(findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xccc' }, 3), []);
  assert.equal(findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xccc' }, 4)[0].steps.length, 4);
  assert.equal(findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xbbb' }, 3, { maxPaths: 1 }).length, 1);

  assert.throws(() => reachable(ctx, { type: 'Wallet', id: '0xaaa' }, 0), /maxDepth/);
  assert.throws(() => findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xbbb' }, MAX_TRAVERSAL_DEPTH + 1), /maxDepth/);
  assert.throws(() => findPaths(ctx, { type: 'Wallet', id: '0xzzz' }, { type: 'Wallet', id: '0xbbb' }, 2), /not found/);
});

test('aggregateMetric: group-by over a governed metric', () => {
  const ctx = fixture();
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_value', { groupBy: 'owner' }), [
    { key: 'alice', count: 2, value: 1250 },
    { key: 'bob', count: 1, value: 4000 },
    { key: null, count: 1, value: 7 }
  ]);
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_value'), [{ key: null, count: 4, value: 5257 }]);
  assert.equal(aggregateMetric(ctx, 'portfolio_value', { groupBy: 'owner', fn: 'avg' })[0].value, 625);
  assert.equal(aggregateMetric(ctx, 'portfolio_value', { fn: 'max' })[0].value, 4000);
  assert.equal(aggregateMetric(ctx, 'portfolio_value', { fn: 'min' })[0].value, 7);
  assert.deepEqual(
    aggregateMetric(ctx, 'portfolio_value', { fn: 'count', filters: [{ property: 'valueUsd', op: 'gt', value: 100 }] }),
    [{ key: null, count: 3, value: 3 }]
  );
  assert.throws(() => aggregateMetric(ctx, 'nope'), /not registered/);
  assert.throws(() => aggregateMetric(ctx, 'portfolio_value', { fn: 'median' as any }), /Unknown aggregate/);

  ctx.registerMetric({ name: 'bad', targetObjectType: 'Portfolio', computation: () => 'n/a' });
  assert.throws(() => aggregateMetric(ctx, 'bad'), /non-numeric/);
});

test('agent API: query, neighbours, paths and aggregation tools', () => {
  const api = new OntologyApiServer(fixture());
  const q = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Wallet', filters: [{ property: 'riskScore', op: 'lt', value: 50 }] } });
  assert.equal(q.success, true);
  assert.deepEqual(q.data.items.map((w: any) => w.address), ['0xaaa', '0xccc']);

  const nb = api.handleToolCall({ tool: 'ontology_neighbours', arguments: { type: 'Asset', id: 'USDC', direction: 'in' } });
  assert.deepEqual(nb.data.map((n: any) => n.node.id).sort(), ['0xaaa', '0xbbb']);

  const reach = api.handleToolCall({ tool: 'ontology_reachable', arguments: { type: 'Wallet', id: '0xbbb', maxDepth: 1 } });
  assert.equal(reach.success, true);
  assert.ok(reach.data.every((r: any) => r.depth === 1));

  const paths = api.handleToolCall({ tool: 'ontology_find_paths', arguments: { from: { type: 'Wallet', id: '0xaaa' }, to: { type: 'Chain', id: '1' }, maxDepth: 2, direction: 'out' } });
  assert.equal(paths.data.length, 2);

  const agg = api.handleToolCall({ tool: 'ontology_aggregate_metric', arguments: { metricName: 'portfolio_value', groupBy: 'owner' } });
  assert.equal(agg.data[0].value, 1250);

  const bad = api.handleToolCall({ tool: 'ontology_reachable', arguments: { type: 'Wallet', id: '0xbbb', maxDepth: 99 } });
  assert.equal(bad.success, false);
  assert.match(bad.error!, /maxDepth/);
  assert.equal(api.handleToolCall({ tool: 'ontology_find_paths', arguments: {} }).success, false);
});

test('groupBy and sortBy ignore inherited Object.prototype names', () => {
  const ctx = fixture();
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_value', { groupBy: 'constructor' }), [{ key: null, count: 4, value: 5257 }]);
  const plain = queryObjects(ctx, 'Wallet', {}).items.map(o => o.address);
  const sorted = queryObjects(ctx, 'Wallet', { sortBy: 'toString' }).items.map(o => o.address);
  assert.deepEqual(sorted, plain);
});

test('traversal rejects non-integer depth, bad maxPaths and unknown endpoints', () => {
  const ctx = fixture();
  const w = { type: 'Wallet', id: '0xaaa' };
  for (const bad of [1.5, NaN, -1, Infinity]) {
    assert.throws(() => reachable(ctx, w, bad), /maxDepth/);
  }
  assert.throws(() => findPaths(ctx, w, w, 2, { maxPaths: 0 }), /maxPaths/);
  assert.throws(() => findPaths(ctx, w, w, 2, { maxPaths: 1.5 }), /maxPaths/);
  assert.throws(() => reachable(ctx, { type: 'Wallet', id: 'nope' }, 1), /not found/);
  assert.throws(() => findPaths(ctx, w, { type: 'Chain', id: '999' }, 2), /not found/);
});

test('aggregateMetric: filters matching nothing yield no groups', () => {
  const ctx = fixture();
  for (const fn of ['sum', 'avg', 'min', 'max', 'count'] as const) {
    assert.deepEqual(
      aggregateMetric(ctx, 'portfolio_value', { fn, groupBy: 'owner', filters: [{ property: 'valueUsd', op: 'gt', value: 1e12 }] }),
      []
    );
  }
});

test('queryObjects: limit/offset bounds and limit 0 returns total only', () => {
  const ctx = fixture();
  assert.throws(() => queryObjects(ctx, 'Wallet', { limit: 1001 }), /limit/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { limit: -1 }), /limit/);
  assert.throws(() => queryObjects(ctx, 'Wallet', { offset: -1 }), /offset/);
  const r = queryObjects(ctx, 'Wallet', { limit: 0 });
  assert.equal(r.items.length, 0);
  assert.ok(r.total > 0);
});

test('reachable/findPaths reject bad depth and maxPaths, and missing endpoints', () => {
  const ctx = fixture();
  const w = { type: 'Wallet', id: 'x' };
  for (const d of [0, -1, 1.5, MAX_TRAVERSAL_DEPTH + 1]) {
    assert.throws(() => reachable(ctx, w, d), /maxDepth must be/);
    assert.throws(() => findPaths(ctx, w, w, d), /maxDepth must be/);
  }
  assert.throws(() => findPaths(ctx, w, w, 1, { maxPaths: 0 }), /maxPaths must be/);
  assert.throws(() => reachable(ctx, { type: 'Wallet', id: 'nope' }, 1), /not found/);
});

test('aggregateMetric rejects unknown metric and unknown aggregate fn; filter matching nothing yields no groups', () => {
  const ctx = fixture();
  assert.throws(() => aggregateMetric(ctx, 'nope'), /not registered/);
  assert.throws(() => aggregateMetric(ctx, 'portfolio_value', { fn: 'median' as any }), /Unknown aggregate fn/);
  const none = aggregateMetric(ctx, 'portfolio_value', { filters: [{ property: 'owner', op: 'eq', value: '__nobody__' }] });
  assert.ok(none.every(g => g.count === 0) || none.length === 0);
});

test('queryObjects: multiple filters combine with AND', () => {
  const ctx = fixture();
  const r = queryObjects(ctx, 'Wallet', {
    filters: [{ property: 'riskScore', op: 'gte', value: 40 }, { property: 'label', op: 'exists' }]
  });
  assert.deepEqual(r.items.map(w => w.address), ['0xbbb']);
  assert.equal(queryObjects(ctx, 'Wallet', {
    filters: [{ property: 'riskScore', op: 'lt', value: 20 }, { property: 'riskScore', op: 'gt', value: 50 }]
  }).total, 0);
});

test('aggregateMetric: view hides rows from aggregation and filters narrow groups', () => {
  const ctx = fixture();
  const all = aggregateMetric(ctx, 'portfolio_value', { fn: 'count' })[0];
  const hidden = aggregateMetric(ctx, 'portfolio_value', { fn: 'count', view: () => null });
  assert.deepEqual(hidden, []);
  const some = aggregateMetric(ctx, 'portfolio_value', {
    fn: 'count',
    view: (_t, o) => (o.owner === undefined ? null : o)
  });
  assert.ok(some.reduce((n, g) => n + g.count, 0) <= all.count);
});

test('queryObjects: limit and offset page results while total stays full', () => {
  const ctx = fixture();
  const all = queryObjects(ctx, 'Wallet', {});
  const page = queryObjects(ctx, 'Wallet', { limit: 1, offset: 1 });
  assert.equal(page.total, all.total);
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0], all.items[1]);
});

test('queryObjects: offset beyond total returns empty items with full total', () => {
  const ctx = fixture();
  const all = queryObjects(ctx, 'Wallet', {});
  const page = queryObjects(ctx, 'Wallet', { offset: 1000 });
  assert.equal(page.total, all.total);
  assert.deepEqual(page.items, []);
});

test('queryObjects: ascending string sort and empty-result filter', () => {
  const ctx = fixture();
  const asc = queryObjects(ctx, 'Wallet', { sortBy: 'address', sortDir: 'asc' });
  assert.deepEqual(asc.items.map(w => w.address), ['0xaaa', '0xbbb', '0xccc']);
  const none = queryObjects(ctx, 'Wallet', { filters: [{ property: 'riskScore', op: 'gt', value: 1000 }] });
  assert.equal(none.total, 0);
  assert.deepEqual(none.items, []);
});

test('queryObjects: rejects invalid limit and offset values', () => {
  const ctx = fixture();
  for (const limit of [-1, 1.5, Number.NaN, 1001]) {
    assert.throws(() => queryObjects(ctx, 'Wallet', { limit }), /limit must be/);
  }
  for (const offset of [-1, 0.5, Number.NaN]) {
    assert.throws(() => queryObjects(ctx, 'Wallet', { offset }), /offset must be/);
  }
  assert.deepEqual(queryObjects(ctx, 'Wallet', { limit: 0 }).items, []);
});

test('aggregateMetric: filters matching nothing yield no groups; non-array filters are rejected', () => {
  const ctx = fixture();
  assert.deepEqual(aggregateMetric(ctx, 'portfolio_value', { filters: [{ property: 'valueUsd', op: 'gt', value: 1e12 }] }), []);
  assert.throws(() => aggregateMetric(ctx, 'portfolio_value', { filters: 'x' as any }), /filters must be an array/);
});

test('findPaths returns only simple paths and direction "in" follows links backwards', () => {
  const ctx = fixture();
  const paths = findPaths(ctx, { type: 'Wallet', id: '0xaaa' }, { type: 'Wallet', id: '0xccc' }, MAX_TRAVERSAL_DEPTH);
  assert.ok(paths.length >= 1);
  for (const p of paths) {
    const ids = ['Wallet:0xaaa', ...p.steps.map(s => `${s.node.type}:${s.node.id}`)];
    assert.equal(new Set(ids).size, ids.length, 'no node repeated within a path');
    assert.equal(p.steps[p.steps.length - 1].node.id, '0xccc');
  }
  const incoming = reachable(ctx, { type: 'Chain', id: '1' }, 1, { direction: 'in' });
  assert.deepEqual(incoming.map(r => r.node.id).sort(), ['ETH', 'USDC']);
  assert.deepEqual(reachable(ctx, { type: 'Chain', id: '1' }, 1, { direction: 'out' }), []);
});

test('findPaths: dense graphs hit the partial-path cap instead of exhausting memory', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({ name: 'N', primaryKey: 'id', version: 1, properties: { id: { name: 'id', type: 'string', required: true } } });
  ctx.registerLinkType({ name: 'N-to-N', sourceType: 'N', targetType: 'N', cardinality: 'many-to-many' });
  const n = 40;
  for (let i = 0; i < n; i++) ctx.putObject('N', { id: `n${i}` });
  ctx.putObject('N', { id: 'unreachable' });
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) ctx.addLink('N-to-N', `n${i}`, `n${j}`);
  assert.throws(
    () => findPaths(ctx, { type: 'N', id: 'n0' }, { type: 'N', id: 'unreachable' }, MAX_TRAVERSAL_DEPTH),
    /too broad/
  );
  // Shallow searches on the same graph still work.
  assert.equal(findPaths(ctx, { type: 'N', id: 'n0' }, { type: 'N', id: 'n1' }, 1)[0].steps.length, 1);
});

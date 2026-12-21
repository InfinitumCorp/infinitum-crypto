import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OntologyContext } from '../src/ontology.js';
import { OntologyApiServer } from '../src/ontology-api.js';

function makeCtx(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Wallet',
    primaryKey: 'address',
    strict: true,
    version: 1,
    properties: {
      address: { name: 'address', type: 'address', required: true },
      balance: { name: 'balance', type: 'number' },
      label: { name: 'label', type: 'string' }
    }
  });
  // source.rpc.balance -> etl -> Wallet.balance -> metric -> dashboard/agent
  ctx.addLineage({ upstreamId: 'rpc:eth', upstreamType: 'source', upstreamField: 'eth_getBalance', downstreamId: 'Wallet', downstreamType: 'Wallet', downstreamField: 'balance', transformation: 'ingest_balance', timestamp: 1 });
  ctx.addLineage({ upstreamId: 'labels.csv', upstreamType: 'source', upstreamField: 'name', downstreamId: 'Wallet', downstreamType: 'Wallet', downstreamField: 'label', transformation: 'ingest_labels', timestamp: 2 });
  ctx.registerMetric({
    name: 'wallet_value',
    targetObjectType: 'Wallet',
    inputs: ['balance'],
    computation: obj => Number(obj.balance ?? 0)
  });
  ctx.addLineage({ upstreamId: 'metric:wallet_value', upstreamType: 'metric', downstreamId: 'risk-dashboard', downstreamType: 'consumer', transformation: 'render', timestamp: 3 });
  ctx.addLineage({ upstreamId: 'metric:wallet_value', upstreamType: 'metric', downstreamId: 'agent:portfolio-bot', downstreamType: 'agent', transformation: 'tool_read', timestamp: 4 });
  // a whole-object consumer of Wallet
  ctx.addLineage({ upstreamId: 'Wallet', upstreamType: 'Wallet', downstreamId: 'wallet-export', downstreamType: 'consumer', transformation: 'export', timestamp: 5 });
  return ctx;
}

test('field lineage: metric inputs create field-level edges', () => {
  const ctx = makeCtx();
  const e = ctx.lineageEdges.find(x => x.downstreamId === 'metric:wallet_value');
  assert.ok(e);
  assert.equal(e.upstreamId, 'Wallet');
  assert.equal(e.upstreamField, 'balance');
  assert.throws(() => ctx.registerMetric({ name: 'bad', targetObjectType: 'Wallet', inputs: ['nope'], computation: () => 0 }), /not a property/);
  assert.equal(ctx.metricDefinitions.has('bad'), false);
});

test('field lineage: impact follows only the changed column', () => {
  const ctx = makeCtx();
  const balance = ctx.impactSummary('rpc:eth', 'eth_getBalance');
  const ids = balance.nodes.map(n => n.id).sort();
  assert.deepEqual(ids, ['Wallet', 'agent:portfolio-bot', 'metric:wallet_value', 'risk-dashboard', 'wallet-export']);
  assert.deepEqual(balance.nodes.find(n => n.id === 'Wallet')!.fields, ['balance']);
  assert.deepEqual(balance.consumers.sort(), ['agent:portfolio-bot', 'risk-dashboard', 'wallet-export']);

  // Changing the label column must NOT reach the value metric or its consumers.
  const label = ctx.impactSummary('labels.csv', 'name');
  assert.deepEqual(label.nodes.map(n => n.id).sort(), ['Wallet', 'wallet-export']);

  // A source field that feeds nothing has no impact.
  assert.equal(ctx.getFieldImpact('rpc:eth', 'eth_call').length, 0);
  // Whole-object start reaches everything downstream.
  assert.equal(ctx.getFieldImpact('rpc:eth').length, 5);
  // Depth limit.
  const shallow = ctx.getFieldImpact('rpc:eth', 'eth_getBalance', 1);
  assert.equal(shallow.length, 1);
  assert.equal(shallow[0].depth, 1);
  assert.throws(() => ctx.getFieldImpact('rpc:eth', undefined, 0), /maxDepth/);
});

test('field lineage: upstream provenance of a metric', () => {
  const ctx = makeCtx();
  const up = ctx.getUpstream('agent:portfolio-bot');
  const sources = up.map(h => `${h.edge.upstreamId}${h.edge.upstreamField ? '.' + h.edge.upstreamField : ''}`);
  assert.deepEqual(sources, ['metric:wallet_value', 'Wallet.balance', 'rpc:eth.eth_getBalance']);
  assert.deepEqual(up.map(h => h.depth), [1, 2, 3]);
  // Provenance of the label column does not include the RPC balance feed.
  const labelUp = ctx.getUpstream('Wallet', 'label');
  assert.deepEqual(labelUp.map(h => h.edge.upstreamId), ['labels.csv']);
});

test('field lineage: validation, dedupe and cycle rejection', () => {
  const ctx = makeCtx();
  const n = ctx.lineageEdges.length;
  assert.equal(ctx.addLineage({ upstreamId: 'Wallet', upstreamType: 'Wallet', downstreamId: 'wallet-export', downstreamType: 'consumer', transformation: 'export', timestamp: 99 }), false);
  assert.equal(ctx.lineageEdges.length, n);
  assert.throws(() => ctx.addLineage({ upstreamId: 'risk-dashboard', upstreamType: 'consumer', downstreamId: 'rpc:eth', downstreamType: 'source', transformation: 'loop', timestamp: 1 }), /cycle/);
  assert.throws(() => ctx.addLineage({ upstreamId: 'a', upstreamType: 'source', downstreamId: 'a', downstreamType: 'source', transformation: 'x', timestamp: 1 }), /self-loop/);
  assert.throws(() => ctx.addLineage({ upstreamId: '', upstreamType: 'source', downstreamId: 'b', downstreamType: 'source', transformation: 'x', timestamp: 1 }), /upstreamId/);
  assert.throws(() => ctx.addLineage({ upstreamId: 'a', upstreamType: 'source', downstreamId: 'b', downstreamType: 'source', transformation: 'x', timestamp: NaN }), /timestamp/);
  assert.throws(() => ctx.addLineage({ upstreamId: 'x', upstreamType: 'source', downstreamId: 'Wallet', downstreamType: 'Wallet', downstreamField: 'secret', transformation: 'x', timestamp: 1 }), /strict type/);
  assert.equal(ctx.lineageEdges.length, n);
});

test('field lineage: persists through snapshot/file round-trip and rejects tampered cyclic lineage', () => {
  const ctx = makeCtx();
  const dir = mkdtempSync(join(tmpdir(), 'onto-lineage-'));
  try {
    const path = join(dir, 'o.json');
    ctx.saveToFile(path);
    const fresh = new OntologyContext();
    fresh.registerObjectType(ctx.objectTypes.get('Wallet')!);
    fresh.registerMetric(ctx.metricDefinitions.get('wallet_value')!);
    fresh.loadFromFile(path);
    assert.equal(fresh.lineageEdges.length, ctx.lineageEdges.length);
    assert.deepEqual(fresh.impactSummary('rpc:eth', 'eth_getBalance'), ctx.impactSummary('rpc:eth', 'eth_getBalance'));

    const snap = ctx.toSnapshot();
    snap.lineageEdges.push({ upstreamId: 'risk-dashboard', upstreamType: 'consumer', downstreamId: 'rpc:eth', downstreamType: 'source', transformation: 'loop', timestamp: 9 });
    const before = fresh.lineageEdges.length;
    assert.throws(() => fresh.loadSnapshot(snap), /cycle/);
    assert.equal(fresh.lineageEdges.length, before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('field lineage: agent tools ontology_field_impact and ontology_upstream', () => {
  const api = new OntologyApiServer(makeCtx());
  const impact = api.handleToolCall({ tool: 'ontology_field_impact', arguments: { id: 'Wallet', field: 'balance' } });
  assert.equal(impact.success, true);
  assert.deepEqual(impact.data.summary.consumers.sort(), ['agent:portfolio-bot', 'risk-dashboard', 'wallet-export']);
  const up = api.handleToolCall({ tool: 'ontology_upstream', arguments: { id: 'metric:wallet_value' } });
  assert.equal(up.success, true);
  assert.equal(up.data.length, 2);
  const bad = api.handleToolCall({ tool: 'ontology_upstream', arguments: { id: '' } });
  assert.equal(bad.success, false);
});

test('loadSnapshot: a failing lineage edge leaves existing objects untouched', () => {
  const src = makeCtx();
  const addrA = '0x' + 'a'.repeat(40);
  src.putObject('Wallet', { address: addrA, balance: 1, label: 'x' });
  const snap = src.toSnapshot();
  snap.lineageEdges.push({ upstreamId: 'risk-dashboard', upstreamType: 'consumer', downstreamId: 'rpc:eth', downstreamType: 'source', transformation: 'loop', timestamp: 9 });

  const target = new OntologyContext();
  target.registerObjectType(src.objectTypes.get('Wallet')!);
  assert.throws(() => target.loadSnapshot(snap), /cycle/);
  assert.equal(target.getObject('Wallet', addrA), undefined);
});

test('loadSnapshot: malformed object/link entries are rejected with clear errors', () => {
  const src = makeCtx();
  const addrA = '0x' + 'a'.repeat(40);
  src.putObject('Wallet', { address: addrA, balance: 1, label: 'x' });
  const mk = () => src.toSnapshot() as any;

  const s1 = mk(); s1.objects.Wallet[addrA] = null;
  assert.throws(() => src.loadSnapshot(s1), /must be an object/);
  const s2 = mk(); s2.objects.Wallet = [];
  assert.throws(() => src.loadSnapshot(s2), /id-keyed object/);
  const s3 = mk(); s3.links = [null];
  assert.throws(() => src.loadSnapshot(s3), /link must be an object/);
  assert.ok(src.getObject('Wallet', addrA));
});

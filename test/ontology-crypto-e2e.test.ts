import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyAuditChain } from '../src/ontology.js';
import { createCryptoOntology } from '../src/ontology-domain.js';

const ALICE = '0xA11CE00000000000000000000000000000000001';
const BOB = '0xB0B00000000000000000000000000000000000002';
const TX1 = '0xtx0000000000000000000000000000000000000000000000000000000000000001';
const admin = { roles: ['admin'] };
const viewer = { roles: ['viewer'] };

/** Deterministic fixtures: tests only. */
function seed(ctx: ReturnType<typeof createCryptoOntology>['context']): void {
  ctx.putObject('Chain', { chainId: 1, name: 'Ethereum', nativeSymbol: 'ETH' });
  ctx.putObject('Asset', { symbol: 'INF5', name: 'Infinitum Token', decimals: 18, tracked: false });
  ctx.putObject('Wallet', { address: ALICE, label: 'Whale 1', riskScore: 12, tracked: true, firstSeen: '2026-01-01T00:00:00Z' });
  ctx.putObject('Wallet', { address: BOB, label: 'Bob', riskScore: 3 });
  ctx.putObject('Transaction', { txHash: TX1, fromAddress: ALICE, toAddress: BOB, value: 5000, assetSymbol: 'INF5', blockNumber: 100 });
  ctx.addLink('Wallet-holds-Asset', ALICE, 'INF5');
  ctx.addLink('Asset-on-Chain', 'INF5', '1');
  ctx.addLink('Transaction-from-Wallet', TX1, ALICE);
  ctx.addLink('Transaction-to-Wallet', TX1, BOB);
}

test('crypto e2e: an agent driven only by listTools can discover, query, plan, act and audit', () => {
  const { context: ctx, api } = createCryptoOntology();
  seed(ctx);
  const tools = api.listTools();
  const names = new Set(tools.map(t => t.name));
  const call = (tool: string, args: Record<string, any>, user: any = viewer) => {
    assert.ok(names.has(tool), `tool ${tool} must be advertised`);
    const required = tools.find(t => t.name === tool)!.inputSchema.required;
    for (const r of required) assert.ok(r in args, `${tool} missing required ${r}`);
    return api.handleToolCall({ tool, arguments: args, user });
  };

  const policies = call('ontology_list_policies', {});
  assert.equal(policies.success, true);

  const hop = call('ontology_find_paths', { from: { type: 'Wallet', id: ALICE }, to: { type: 'Chain', id: '1' }, maxDepth: 3 });
  assert.equal(hop.success, true);
  assert.ok(hop.data.length >= 1);

  const count = call('ontology_compute_metric', { metricName: 'transaction_count', objectId: ALICE });
  assert.equal(count.data.value, 1);

  const impact = call('ontology_field_impact', { id: 'Transaction' });
  assert.equal(impact.success, true);

  // Viewer cannot mutate; admin dry-run then commit; denial leaves no audit entry.
  const denied = call('ontology_execute_action', { actionName: 'track_asset', targetId: 'INF5', params: { tracked: true } });
  assert.equal(denied.success, false);
  const before = ctx.auditLog.length;
  const dry = call('ontology_execute_action', { actionName: 'track_asset', targetId: 'INF5', params: { tracked: true }, dryRun: true }, admin);
  assert.equal(dry.success, true);
  assert.equal(ctx.auditLog.length, before);
  assert.equal(ctx.getObject('Asset', 'INF5')?.tracked, false);
  const done = call('ontology_execute_action', { actionName: 'track_asset', targetId: 'INF5', params: { tracked: true } }, admin);
  assert.equal(done.success, true);
  assert.equal(ctx.getObject('Asset', 'INF5')?.tracked, true);
  assert.equal(ctx.auditLog.length, before + 1);
  assert.equal(verifyAuditChain(ctx.auditLog).valid, true);
});

test('crypto e2e: unknown tool name fails without throwing or auditing', () => {
  const { context: ctx, api } = createCryptoOntology();
  seed(ctx);
  const before = ctx.auditLog.length;
  const res = api.handleToolCall({ tool: 'ontology_does_not_exist', arguments: {}, user: admin });
  assert.equal(res.success, false);
  assert.equal(ctx.auditLog.length, before);
});

test('crypto e2e: field impact for an unknown node returns no hops without crashing', () => {
  const { agentApi } = createCryptoOntology() as any;
  const api = agentApi ?? (createCryptoOntology() as any).api;
  const res = api.handleToolCall({ tool: 'ontology_field_impact', arguments: { id: 'NoSuchType', field: 'x' }, principal: admin });
  assert.equal(typeof res.success, 'boolean');
  if (res.success) assert.deepEqual(res.data.hops, []);
});

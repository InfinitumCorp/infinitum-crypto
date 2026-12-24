import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OntologyContext, verifyAuditChain, GENESIS_HASH } from '../src/ontology.js';
import { PolicyDeniedError } from '../src/ontology-policy.js';
import { aggregateMetric, neighbours, reachable, findPaths } from '../src/ontology-query.js';
import {
  createCryptoOntology,
  registerCryptoOntology,
  installCryptoPolicies,
  cryptoDefaultPolicies,
  CRYPTO_OBJECT_TYPES,
  CRYPTO_LINK_TYPES,
  CRYPTO_ONTOLOGY_METADATA
} from '../src/ontology-domain.js';

const ALICE = '0xA11CE00000000000000000000000000000000001';
const BOB = '0xB0B00000000000000000000000000000000000002';
const CONTRACT = '0xC0DE000000000000000000000000000000000003';
const TX1 = '0xtx0000000000000000000000000000000000000000000000000000000000000001';
const TX2 = '0xtx0000000000000000000000000000000000000000000000000000000000000002';

const admin = { roles: ['admin'] };
const analyst = { roles: ['analyst'] };
const viewer = { roles: ['viewer'] };

/** Deterministic fixtures: real rows for tests only, never shipped as data. */
function seedRows(ctx: OntologyContext): void {
  ctx.putObject('Chain', { chainId: 1, name: 'Ethereum', nativeSymbol: 'ETH' });
  ctx.putObject('Asset', { symbol: 'INF5', name: 'Infinitum Token', decimals: 18, tracked: false });
  ctx.putObject('Asset', { symbol: 'USDC', name: 'USD Coin', decimals: 6, tracked: false });
  ctx.putObject('Wallet', { address: ALICE, label: 'Whale 1', riskScore: 12, tracked: true, firstSeen: '2026-01-01T00:00:00Z' });
  ctx.putObject('Wallet', { address: BOB, label: 'Bob', riskScore: 3 });
  ctx.putObject('Transaction', { txHash: TX1, fromAddress: ALICE, toAddress: BOB, value: 5000, assetSymbol: 'INF5', blockNumber: 100 });
  ctx.putObject('Transaction', { txHash: TX2, fromAddress: BOB, toAddress: ALICE, value: 1500, assetSymbol: 'USDC', blockNumber: 101 });
  ctx.putObject('Contract', { contractAddress: CONTRACT, name: 'InfinitumBridge', chainId: 1, verified: true });
  ctx.putObject('Portfolio', { portfolioId: 'port-alice', ownerAddress: ALICE, totalValueUSD: 1250000 });
  ctx.putObject('Portfolio', { portfolioId: 'port-bob', ownerAddress: BOB, totalValueUSD: 250000 });

  ctx.addLink('Wallet-holds-Asset', ALICE, 'INF5');
  ctx.addLink('Wallet-holds-Asset', BOB, 'USDC');
  ctx.addLink('Transaction-from-Wallet', TX1, ALICE);
  ctx.addLink('Transaction-to-Wallet', TX1, BOB);
  ctx.addLink('Transaction-from-Wallet', TX2, BOB);
  ctx.addLink('Transaction-to-Wallet', TX2, ALICE);
  ctx.addLink('Asset-on-Chain', 'INF5', '1');
  ctx.addLink('Asset-on-Chain', 'USDC', '1');
  ctx.addLink('Contract-on-Chain', CONTRACT, '1');
  ctx.addLink('Portfolio-owned-by-Wallet', 'port-alice', ALICE);
  ctx.addLink('Portfolio-owned-by-Wallet', 'port-bob', BOB);
}

test('crypto domain: registers the six object types, typed links, metrics, actions and default policies idempotently', () => {
  const ctx = new OntologyContext();
  registerCryptoOntology(ctx);
  registerCryptoOntology(ctx); // idempotent: same definitions, same edges

  assert.deepEqual([...ctx.objectTypes.keys()].sort(), ['Asset', 'Chain', 'Contract', 'Portfolio', 'Transaction', 'Wallet']);
  for (const def of CRYPTO_OBJECT_TYPES) {
    const reg = ctx.objectTypes.get(def.name)!;
    assert.equal(reg.version, 1);
    assert.equal(reg.strict, true);
    assert.equal(reg.metadata?.catalog, CRYPTO_ONTOLOGY_METADATA.catalog);
    assert.ok(reg.properties[reg.primaryKey], `${def.name} has a declared primary key`);
  }
  assert.equal(ctx.objectTypes.get('Wallet')!.primaryKey, 'address');
  assert.equal(ctx.objectTypes.get('Wallet')!.properties.address.type, 'address');
  assert.equal(ctx.objectTypes.get('Transaction')!.properties.fromAddress.type, 'address');
  assert.equal(ctx.objectTypes.get('Portfolio')!.properties.ownerAddress.type, 'address');

  assert.deepEqual(
    CRYPTO_LINK_TYPES.map(l => l.name).sort(),
    ['Asset-on-Chain', 'Contract-on-Chain', 'Portfolio-owned-by-Wallet', 'Transaction-from-Wallet', 'Transaction-to-Wallet', 'Wallet-holds-Asset']
  );
  assert.deepEqual(ctx.linkTypes.get('Wallet-holds-Asset'), { name: 'Wallet-holds-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many', description: ctx.linkTypes.get('Wallet-holds-Asset')!.description });
  assert.equal(ctx.linkTypes.get('Asset-on-Chain')!.sourceType, 'Asset');
  assert.equal(ctx.linkTypes.get('Asset-on-Chain')!.targetType, 'Chain');
  assert.equal(ctx.linkTypes.get('Contract-on-Chain')!.targetType, 'Chain');
  assert.equal(ctx.linkTypes.get('Transaction-from-Wallet')!.sourceType, 'Transaction');
  assert.equal(ctx.linkTypes.get('Transaction-from-Wallet')!.targetType, 'Wallet');
  assert.equal(ctx.linkTypes.get('Transaction-to-Wallet')!.targetType, 'Wallet');

  assert.equal(ctx.metricDefinitions.get('portfolio_value')!.targetObjectType, 'Portfolio');
  assert.deepEqual(ctx.metricDefinitions.get('portfolio_value')!.inputs, ['totalValueUSD']);
  assert.equal(ctx.metricDefinitions.get('transaction_count')!.targetObjectType, 'Wallet');
  assert.deepEqual(ctx.metricDefinitions.get('transaction_count')!.inputs, ['address']);
  // Declared metric inputs become field-level lineage edges.
  assert.ok(ctx.lineageEdges.some(e => e.upstreamId === 'Portfolio' && e.upstreamField === 'totalValueUSD' && e.downstreamId === 'metric:portfolio_value'));
  assert.ok(ctx.lineageEdges.some(e => e.upstreamId === 'Wallet' && e.upstreamField === 'address' && e.downstreamId === 'metric:transaction_count'));

  assert.deepEqual(ctx.actionDefinitions.get('label_wallet')!.parameters, { newLabel: 'string' });
  assert.equal(ctx.actionDefinitions.get('label_wallet')!.targetObjectType, 'Wallet');
  assert.deepEqual(ctx.actionDefinitions.get('track_asset')!.parameters, { tracked: 'boolean' });
  assert.equal(ctx.actionDefinitions.get('track_asset')!.targetObjectType, 'Asset');

  const engine = installCryptoPolicies(ctx);
  assert.equal(ctx.accessGuard, engine);
  assert.equal(engine.list().length, cryptoDefaultPolicies().length);
  assert.ok(engine.governs('Wallet') && engine.governs('Portfolio') && engine.governs('Asset'));
  assert.deepEqual(engine.list('Portfolio').map(p => p.name).sort(), ['portfolio-admin', 'portfolio-owner']);
  assert.ok(cryptoDefaultPolicies().some(p => p.name === 'wallet-label-admin' && p.actions?.includes('label_wallet')));

  assert.throws(() => createCryptoOntology().save(), /No filePath/);
});

test('crypto domain seed: public-address-only writes, strict schemas, cardinality, metrics and traversal', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);

  // Seed phrases and private-key-shaped values are never accepted as addresses.
  assert.throws(() => ctx.putObject('Wallet', { address: 'abandon abandon abandon abandon about', label: 'x' }), /seed phrases are never accepted/);
  assert.throws(() => ctx.putObject('Wallet', { address: 'a'.repeat(64), label: 'x' }), /looks like a private key/);
  // Strict types reject undeclared properties.
  assert.throws(() => ctx.putObject('Wallet', { address: ALICE, secretKey: 'nope' }), /not declared on strict object type Wallet/);
  // Typed properties are validated on write.
  assert.throws(() => ctx.putObject('Transaction', { txHash: 't', fromAddress: ALICE, toAddress: BOB, value: 'lots' }), /expected finite number/);

  // Link cardinality: a transaction has exactly one sender wallet.
  assert.throws(() => ctx.addLink('Transaction-from-Wallet', TX1, BOB), /already has a target/);
  // Link endpoints must exist with the right types.
  assert.throws(() => ctx.addLink('Asset-on-Chain', 'INF5', '999'), /Chain 999 not found/);

  // Governed metrics.
  assert.equal(ctx.computeMetric('portfolio_value', 'port-alice'), 1250000);
  assert.equal(ctx.computeMetric('transaction_count', ALICE), 2);
  assert.equal(ctx.computeMetric('transaction_count', BOB), 2);

  // Group-by aggregation over a governed metric.
  const byOwner = aggregateMetric(ctx, 'portfolio_value', { groupBy: 'ownerAddress', fn: 'sum' });
  assert.deepEqual(byOwner.map(g => [g.key, g.value, g.count]), [[ALICE, 1250000, 1], [BOB, 250000, 1]]);
  const totals = aggregateMetric(ctx, 'portfolio_value', { fn: 'sum' });
  assert.deepEqual(totals, [{ key: null, count: 2, value: 1500000 }]);

  // Typed one-hop traversal.
  const held = neighbours(ctx, { type: 'Wallet', id: ALICE }, { direction: 'out', linkTypes: ['Wallet-holds-Asset'] });
  assert.deepEqual(held.map(n => n.node), [{ type: 'Asset', id: 'INF5' }]);

  // Multi-hop reachability with a depth limit: tx -> wallets -> portfolios.
  const fromTx = reachable(ctx, { type: 'Transaction', id: TX1 }, 2);
  const atDepth2 = fromTx.filter(r => r.depth === 2).map(r => `${r.node.type}:${r.node.id}`).sort();
  assert.ok(atDepth2.includes('Portfolio:port-bob'), 'tx1 reaches the recipient portfolio in two hops');
  assert.ok(!fromTx.some(r => r.node.type === 'Chain'), 'depth limit stops before the third hop');

  // Multi-hop path: wallet -> asset -> chain.
  const paths = findPaths(ctx, { type: 'Wallet', id: ALICE }, { type: 'Chain', id: '1' }, 3);
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0].steps.map(s => `${s.linkTypeName}:${s.node.type}:${s.node.id}`), [
    'Wallet-holds-Asset:Asset:INF5',
    'Asset-on-Chain:Chain:1'
  ]);
});

test('crypto domain lineage: seeded provenance supports field-level impact and upstream lookups', () => {
  const { context: ctx } = createCryptoOntology();

  const walletAddr = ctx.impactSummary('Wallet', 'address');
  assert.deepEqual(walletAddr.consumers, ['consumer:wallet-activity-dashboard']);
  const portfolioNode = walletAddr.nodes.find(n => n.id === 'Portfolio');
  assert.deepEqual(portfolioNode?.fields, ['ownerAddress']);
  assert.ok(walletAddr.nodes.some(n => n.id === 'metric:transaction_count'));

  const valueImpact = ctx.impactSummary('Portfolio', 'totalValueUSD');
  assert.deepEqual(valueImpact.consumers, ['agent:portfolio-assistant']);
  assert.ok(valueImpact.nodes.some(n => n.id === 'metric:portfolio_value'));

  const txImpact = ctx.impactSummary('Transaction');
  assert.deepEqual(txImpact.consumers, ['consumer:wallet-activity-dashboard']);

  const upstream = ctx.getUpstream('Portfolio', 'ownerAddress');
  assert.ok(upstream.some(h => h.edge.upstreamId === 'Wallet' && h.edge.upstreamField === 'address'));
  const source = ctx.getUpstream('Wallet', 'address');
  assert.ok(source.some(h => h.edge.upstreamId === 'source:chain-indexer'));
});

test('crypto domain actions: dry-run, preconditions, typed params, policy denial and hash-chained audit', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);

  // Dry-run plans the change but commits nothing and writes no audit entry.
  const dry = ctx.executeAction('label_wallet', ALICE, { newLabel: '  Treasury  ' }, admin, true);
  assert.equal(dry.plannedState?.label, 'Treasury');
  assert.equal(ctx.getObject('Wallet', ALICE)?.label, 'Whale 1');
  assert.equal(ctx.auditLog.length, 0);

  // Preconditions: empty label and no-op relabel are rejected.
  assert.throws(() => ctx.executeAction('label_wallet', ALICE, { newLabel: '   ' }, admin), /Precondition failed/);
  assert.throws(() => ctx.executeAction('label_wallet', ALICE, { newLabel: 'Whale 1' }, admin), /Precondition failed/);
  // Typed parameter validation and missing parameters.
  assert.throws(() => ctx.executeAction('label_wallet', ALICE, { newLabel: 42 }, admin), /Parameter newLabel expected type string/);
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', {}, admin), /Missing parameter tracked/);
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: 'yes' }, admin), /Parameter tracked expected type boolean/);
  // Action-level policy check.
  assert.throws(() => ctx.executeAction('label_wallet', ALICE, { newLabel: 'Hacker' }, viewer), /Policy check failed/);

  // Commit.
  const res = ctx.executeAction('label_wallet', ALICE, { newLabel: 'Treasury' }, admin);
  assert.equal(res.result?.label, 'Treasury');
  assert.equal(ctx.getObject('Wallet', ALICE)?.label, 'Treasury');
  assert.equal(ctx.auditLog.length, 1);
  assert.equal(res.auditEntry?.previousHash, GENESIS_HASH);
  assert.deepEqual(verifyAuditChain(ctx.auditLog), { valid: true });

  // Row/column policy denies track_asset to non-admins, dry-run included, without writing audit entries.
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: true }, analyst), PolicyDeniedError);
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: true }, analyst, true), PolicyDeniedError);
  assert.equal(ctx.getObject('Asset', 'INF5')?.tracked, false);
  assert.equal(ctx.auditLog.length, 1);

  // Admin can track an asset; the audit chain links entry 2 to entry 1.
  const dryTrack = ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin, true);
  assert.equal(dryTrack.plannedState?.tracked, true);
  assert.equal(ctx.getObject('Asset', 'INF5')?.tracked, false);
  const tracked = ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin);
  assert.equal(tracked.result?.tracked, true);
  assert.equal(ctx.auditLog.length, 2);
  assert.equal(ctx.auditLog[1].previousHash, ctx.auditLog[0].currentHash);
  assert.deepEqual(verifyAuditChain(ctx.auditLog), { valid: true });
  // Re-tracking an already tracked asset is a rejected no-op.
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin), /Precondition failed/);
});

test('crypto domain policies: public chain data is readable, portfolios are ABAC-scoped to the owning wallet', () => {
  const { context: ctx, policies, api } = createCryptoOntology();
  seedRows(ctx);
  const owner = { roles: ['portfolio-owner'], attributes: { wallet: ALICE } };
  const stranger = { roles: ['agent'] }; // no wallet attribute: no portfolio is granted

  // Public data is readable by any caller.
  const wallets = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Wallet' }, user: viewer });
  assert.equal(wallets.success, true);
  assert.equal(wallets.data.total, 2);

  // Portfolios: owner sees only their own; a wallet-less agent sees none; admin sees all.
  assert.ok(policies!.view(owner, 'Portfolio', ctx.getObject('Portfolio', 'port-alice')!));
  assert.equal(policies!.view(owner, 'Portfolio', ctx.getObject('Portfolio', 'port-bob')!), null);
  const own = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Portfolio' }, user: owner });
  assert.deepEqual(own.data.items.map((p: any) => p.portfolioId), ['port-alice']);
  const none = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Portfolio' }, user: { roles: ['agent'] } });
  assert.equal(none.data.total, 0);
  const all = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Portfolio' }, user: admin });
  assert.equal(all.data.total, 2);

  // Metric tools are scoped too: aggregation counts only visible rows, and hidden rows cannot be computed.
  const adminAgg = api.handleToolCall({ tool: 'ontology_aggregate_metric', arguments: { metricName: 'portfolio_value', groupBy: 'ownerAddress' }, user: admin });
  assert.equal(adminAgg.success, true);
  assert.equal(adminAgg.data.length, 2);
  const ownerAgg = api.handleToolCall({ tool: 'ontology_aggregate_metric', arguments: { metricName: 'portfolio_value', groupBy: 'ownerAddress' }, user: owner });
  assert.deepEqual(ownerAgg.data.map((g: any) => [g.key, g.value]), [[ALICE, 1250000]]);
  const strangerAgg = api.handleToolCall({ tool: 'ontology_aggregate_metric', arguments: { metricName: 'portfolio_value' }, user: stranger });
  assert.deepEqual(strangerAgg.data, []);
  const denied = api.handleToolCall({ tool: 'ontology_compute_metric', arguments: { metricName: 'portfolio_value', objectId: 'port-bob' }, user: owner });
  assert.equal(denied.success, false);
  assert.match(String(denied.error), /not found/);

  // Public metric on a public type still works for any caller.
  const txCount = api.handleToolCall({ tool: 'ontology_compute_metric', arguments: { metricName: 'transaction_count', objectId: ALICE }, user: viewer });
  assert.equal(txCount.success, true);
  assert.equal(txCount.data.value, 2);
});

test('crypto domain persistence: snapshot round-trip keeps data, audit chain, metrics, lineage and policies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'infinitum-ontology-domain-'));
  const filePath = join(dir, 'crypto-ontology.json');
  try {
    const first = createCryptoOntology({ filePath });
    seedRows(first.context);
    first.context.executeAction('label_wallet', ALICE, { newLabel: 'Treasury' }, admin);
    first.save();
    assert.equal(existsSync(filePath), true);

    const second = createCryptoOntology({ filePath });
    assert.equal(second.context.getObject('Wallet', ALICE)?.label, 'Treasury');
    assert.equal(second.context.auditLog.length, 1);
    assert.deepEqual(verifyAuditChain(second.context.auditLog), { valid: true });
    assert.equal(second.context.computeMetric('transaction_count', ALICE), 2);
    assert.equal(second.context.computeMetric('portfolio_value', 'port-bob'), 250000);
    // Seeded lineage is not duplicated by the reload.
    const sigs = second.context.lineageEdges.map(e => `${e.upstreamId}|${e.upstreamField ?? '*'}|${e.downstreamId}|${e.downstreamField ?? '*'}|${e.transformation}`);
    assert.equal(new Set(sigs).size, sigs.length);
    assert.equal(second.context.lineageEdges.length, first.context.lineageEdges.length);
    assert.ok(second.context.lineageEdges.some(e => e.downstreamId === 'agent:portfolio-assistant'));
    // Policies are configuration: re-installed on the fresh process and still enforced.
    const owner = { roles: ['portfolio-owner'], attributes: { wallet: ALICE } };
    assert.deepEqual(second.policies!.list().length, cryptoDefaultPolicies().length);
    assert.equal(second.policies!.view(owner, 'Portfolio', second.context.getObject('Portfolio', 'port-bob')!), null);
    assert.ok(second.policies!.view(owner, 'Portfolio', second.context.getObject('Portfolio', 'port-alice')!));
    assert.throws(() => second.context.executeAction('track_asset', 'INF5', { tracked: true }, analyst), PolicyDeniedError);

    // Continue working on the loaded state: the audit chain keeps growing from the stored head.
    second.context.executeAction('track_asset', 'INF5', { tracked: true }, admin);
    second.save();
    const third = createCryptoOntology({ filePath });
    assert.equal(third.context.auditLog.length, 2);
    assert.equal(third.context.auditLog[1].previousHash, third.context.auditLog[0].currentHash);
    assert.deepEqual(verifyAuditChain(third.context.auditLog), { valid: true });
    assert.equal(third.context.getObject('Asset', 'INF5')?.tracked, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('crypto domain agent surface: actions, lineage tools and policy listing through the API', () => {
  const { api, context: ctx } = createCryptoOntology();
  seedRows(ctx);

  // Dry-run through the agent surface plans without committing.
  const dry = api.handleToolCall({ tool: 'ontology_execute_action', arguments: { actionName: 'label_wallet', targetId: ALICE, params: { newLabel: 'Treasury' }, dryRun: true }, user: admin });
  assert.equal(dry.success, true);
  assert.equal(dry.data.label, 'Treasury');
  assert.equal(dry.auditEntry, undefined);
  assert.equal(ctx.getObject('Wallet', ALICE)?.label, 'Whale 1');

  const committed = api.handleToolCall({ tool: 'ontology_execute_action', arguments: { actionName: 'label_wallet', targetId: ALICE, params: { newLabel: 'Treasury' } }, user: admin });
  assert.equal(committed.success, true);
  assert.equal(committed.auditEntry.actionName, 'label_wallet');
  assert.equal(ctx.getObject('Wallet', ALICE)?.label, 'Treasury');

  // Denied action comes back as a structured error and writes nothing.
  const denied = api.handleToolCall({ tool: 'ontology_execute_action', arguments: { actionName: 'track_asset', targetId: 'INF5', params: { tracked: true } }, user: analyst });
  assert.equal(denied.success, false);
  assert.match(String(denied.error), /Policy denied/);
  assert.equal(ctx.auditLog.length, 1);

  const tracked = api.handleToolCall({ tool: 'ontology_execute_action', arguments: { actionName: 'track_asset', targetId: 'INF5', params: { tracked: true } }, user: admin });
  assert.equal(tracked.success, true);
  assert.equal(tracked.data.tracked, true);
  const trackedAssets = api.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'Asset', filters: [{ property: 'tracked', op: 'eq', value: true }] }, user: viewer });
  assert.deepEqual(trackedAssets.data.items.map((a: any) => a.symbol), ['INF5']);

  const impact = api.handleToolCall({ tool: 'ontology_field_impact', arguments: { id: 'Portfolio', field: 'totalValueUSD' } });
  assert.equal(impact.success, true);
  assert.deepEqual(impact.data.summary.consumers, ['agent:portfolio-assistant']);
  const upstream = api.handleToolCall({ tool: 'ontology_upstream', arguments: { id: 'Portfolio', field: 'ownerAddress' } });
  assert.ok(upstream.data.some((h: any) => h.edge.upstreamId === 'Wallet'));

  const policies = api.handleToolCall({ tool: 'ontology_list_policies', arguments: { objectType: 'Portfolio' } });
  assert.deepEqual(policies.data.map((p: any) => p.name).sort(), ['portfolio-admin', 'portfolio-owner']);

  const unknown = api.handleToolCall({ tool: 'ontology_nope', arguments: {} });
  assert.equal(unknown.success, false);
  assert.match(String(unknown.error), /Unknown tool/);
});

test('Wallet rejects private-key material as an address or as an extra property', () => {
  const ctx = new OntologyContext();
  registerCryptoOntology(ctx);
  const pk = 'a'.repeat(64);
  assert.throws(() => ctx.putObject('Wallet', { address: pk, label: 'x' }));
  assert.throws(() => ctx.putObject('Wallet', { address: ALICE, privateKey: pk }), /not declared on strict/);
  assert.equal(ctx.getObject('Wallet', ALICE), undefined);
});

test('track_asset precondition rejects a no-op toggle and commits nothing', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);
  ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin);
  const before = ctx.auditLog.length;
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin), /Precondition failed/);
  assert.equal(ctx.auditLog.length, before);
  assert.equal(ctx.getObject('Asset', 'INF5')!.tracked, true);
});

test('label_wallet denied for a viewer leaves the wallet and audit log untouched', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);
  const before = ctx.auditLog.length;
  const label = ctx.getObject('Wallet', ALICE)!.label;
  assert.throws(() => ctx.executeAction('label_wallet', ALICE, { label: 'hacked' }, viewer), /Policy check failed/);
  assert.equal(ctx.getObject('Wallet', ALICE)!.label, label);
  assert.equal(verifyAuditChain(ctx.auditLog).valid, true);
  assert.ok(ctx.auditLog.length >= before);
});

test('label_wallet dry-run returns the planned state without committing or auditing', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);
  const before = ctx.auditLog.length;
  const original = ctx.getObject('Wallet', ALICE)!.label;
  const out = ctx.executeAction('label_wallet', ALICE, { newLabel: 'planned-label' }, admin, true);
  assert.equal(out.plannedState!.label, 'planned-label');
  assert.equal(out.auditEntry, undefined);
  assert.equal(ctx.getObject('Wallet', ALICE)!.label, original);
  assert.equal(ctx.auditLog.length, before);
});

test('verifyAuditChain detects tampering, reordering and front truncation', () => {
  const ctx = new OntologyContext();
  registerCryptoOntology(ctx);
  ctx.putObject('Wallet', { address: ALICE, label: 'Whale 1', riskScore: 12, tracked: true, firstSeen: '2026-01-01T00:00:00Z' });
  installCryptoPolicies(ctx);
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'One' }, admin);
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'Two' }, admin);
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'Three' }, admin);
  const log = JSON.parse(JSON.stringify(ctx.auditLog));
  assert.equal(verifyAuditChain(log).valid, true);

  const edited = JSON.parse(JSON.stringify(log));
  edited[1].user = 'mallory';
  assert.equal(verifyAuditChain(edited).brokenAt, 1);

  const swapped = [log[1], log[0], log[2]];
  assert.equal(verifyAuditChain(swapped).valid, false);

  assert.equal(verifyAuditChain(log.slice(1)).brokenAt, 0);
});

test('track_asset can untrack a tracked asset and the audit chain stays valid', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);
  ctx.executeAction('track_asset', 'INF5', { tracked: true }, admin);
  ctx.executeAction('track_asset', 'INF5', { tracked: false }, admin);
  assert.equal(ctx.getObject('Asset', 'INF5')!.tracked, false);
  assert.equal(ctx.auditLog.length, 2);
  assert.deepEqual(verifyAuditChain(ctx.auditLog), { valid: true });
});

test('dry-run of label_wallet does not append to the audit log', () => {
  const { context: ctx } = createCryptoOntology();
  seedRows(ctx);
  const before = ctx.auditLog.length;
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'Dry' }, admin, { dryRun: true } as any);
  assert.equal(ctx.auditLog.length, before);
});

test('crypto domain: track_asset no-op is rejected by its precondition without audit entry', () => {
  const ctx = new OntologyContext();
  registerCryptoOntology(ctx);
  installCryptoPolicies(ctx);
  seedRows(ctx);
  // INF5 starts untracked, so tracked=false is a no-op and must fail the precondition.
  assert.throws(() => ctx.executeAction('track_asset', 'INF5', { tracked: false }, admin), /Precondition failed/);
  assert.equal(ctx.auditLog.length, 0);
  assert.equal(ctx.getObject('Asset', 'INF5')?.tracked, false);
});

test('crypto agent API rejects an unknown tool name without throwing', () => {
  const { api } = createCryptoOntology();
  const res = api.handleToolCall({ tool: 'ontology_does_not_exist', arguments: {} });
  assert.equal(res.success, false);
  assert.ok(res.error);
});

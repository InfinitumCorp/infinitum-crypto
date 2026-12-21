import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

test('Ontology Domain & Seed: seeds the Infinitum-Crypto product domain and runs actions/metrics', () => {
  const ctx = new OntologyContext();

  // 1. Register Object Types
  ctx.registerObjectType({
    name: 'Wallet',
    primaryKey: 'address',
    properties: {
      address: { name: 'address', type: 'address', required: true },
      label: { name: 'label', type: 'string', required: false },
      riskScore: { name: 'riskScore', type: 'number', required: true }
    },
    version: 1
  });

  ctx.registerObjectType({
    name: 'Asset',
    primaryKey: 'symbol',
    properties: {
      symbol: { name: 'symbol', type: 'string', required: true },
      name: { name: 'name', type: 'string', required: true },
      decimals: { name: 'decimals', type: 'number', required: true }
    },
    version: 1
  });

  ctx.registerObjectType({
    name: 'Transaction',
    primaryKey: 'txHash',
    properties: {
      txHash: { name: 'txHash', type: 'string', required: true },
      fromAddress: { name: 'fromAddress', type: 'address', required: true },
      toAddress: { name: 'toAddress', type: 'address', required: true },
      value: { name: 'value', type: 'number', required: true }
    },
    version: 1
  });

  ctx.registerObjectType({
    name: 'Chain',
    primaryKey: 'chainId',
    properties: {
      chainId: { name: 'chainId', type: 'number', required: true },
      name: { name: 'name', type: 'string', required: true }
    },
    version: 1
  });

  ctx.registerObjectType({
    name: 'Contract',
    primaryKey: 'contractAddress',
    properties: {
      contractAddress: { name: 'contractAddress', type: 'address', required: true },
      name: { name: 'name', type: 'string', required: true }
    },
    version: 1
  });

  ctx.registerObjectType({
    name: 'Portfolio',
    primaryKey: 'portfolioId',
    properties: {
      portfolioId: { name: 'portfolioId', type: 'string', required: true },
      ownerAddress: { name: 'ownerAddress', type: 'address', required: true },
      totalValueUSD: { name: 'totalValueUSD', type: 'number', required: true }
    },
    version: 1
  });

  // 2. Register Link Types
  ctx.registerLinkType({
    name: 'Wallet-holds-Asset',
    sourceType: 'Wallet',
    targetType: 'Asset',
    cardinality: 'many-to-many'
  });

  ctx.registerLinkType({
    name: 'Transaction-to-Wallet',
    sourceType: 'Transaction',
    targetType: 'Wallet',
    cardinality: 'many-to-one'
  });

  // 3. Register Metrics
  ctx.registerMetric({
    name: 'portfolio_value',
    targetObjectType: 'Portfolio',
    computation: (obj) => obj.totalValueUSD
  });

  ctx.registerMetric({
    name: 'transaction_count',
    targetObjectType: 'Wallet',
    computation: (obj, c) => {
      return c.searchObjects('Transaction', t => t.fromAddress === obj.address || t.toAddress === obj.address).length;
    }
  });

  // 4. Register Actions
  ctx.registerAction({
    name: 'label_wallet',
    targetObjectType: 'Wallet',
    parameters: { newLabel: 'string' },
    policyCheck: (user) => user.roles.includes('admin'),
    execute: (obj, params) => ({ ...obj, label: params.newLabel })
  });

  ctx.registerAction({
    name: 'track_asset',
    targetObjectType: 'Asset',
    parameters: { newDecimals: 'number' },
    execute: (obj, params) => ({ ...obj, decimals: params.newDecimals })
  });

  // Seed Data
  ctx.putObject('Wallet', { address: '0x1234...5678', label: 'Whale 1', riskScore: 0.1 });
  ctx.putObject('Asset', { symbol: 'INF5', name: 'Infinitum Token', decimals: 18 });
  ctx.putObject('Transaction', { txHash: '0xabc...111', fromAddress: '0x1234...5678', toAddress: '0x9999...8888', value: 5000 });
  ctx.putObject('Portfolio', { portfolioId: 'port-1', ownerAddress: '0x1234...5678', totalValueUSD: 1250000 });

  ctx.addLink('Wallet-holds-Asset', '0x1234...5678', 'INF5');
  ctx.addLink('Transaction-to-Wallet', '0xabc...111', '0x1234...5678');

  // Test metric
  const portVal = ctx.computeMetric('portfolio_value', 'port-1');
  assert.strictEqual(portVal, 1250000);

  const txCount = ctx.computeMetric('transaction_count', '0x1234...5678');
  assert.strictEqual(txCount, 1);

  // Test dry run action
  const dryResult = ctx.executeAction('label_wallet', '0x1234...5678', { newLabel: 'Whale Prime' }, { roles: ['admin'] }, true);
  assert.strictEqual(dryResult.plannedState?.label, 'Whale Prime');
  // Original unchanged
  assert.strictEqual(ctx.getObject('Wallet', '0x1234...5678')?.label, 'Whale 1');

  // Test actual action execution with admin role
  const execResult = ctx.executeAction('label_wallet', '0x1234...5678', { newLabel: 'Whale Prime' }, { roles: ['admin'] });
  assert.strictEqual(execResult.result?.label, 'Whale Prime');
  assert.ok(execResult.auditEntry);
  assert.strictEqual(execResult.auditEntry.actionName, 'label_wallet');

  // Test policy denial for non-admin
  assert.throws(() => {
    ctx.executeAction('label_wallet', '0x1234...5678', { newLabel: 'Hacker' }, { roles: ['viewer'] });
  }, /Policy check failed/);

  // Test traversal
  const heldAssets = ctx.traverse('0x1234...5678', 'Wallet-holds-Asset');
  assert.strictEqual(heldAssets.length, 1);
  assert.strictEqual(heldAssets[0].symbol, 'INF5');
});

test('executeAction rejects a malformed principal before committing any state', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({ name: 'Asset', primaryKey: 'symbol', version: 1, properties: { symbol: { name: 'symbol', type: 'string', required: true }, decimals: { name: 'decimals', type: 'number' } } });
  ctx.registerAction({ name: 'set_dec', targetObjectType: 'Asset', parameters: { d: 'number' }, execute: (obj, p) => ({ ...obj, decimals: p.d }) });
  ctx.putObject('Asset', { symbol: 'INF5', decimals: 18 });
  for (const bad of [undefined, null, {}, { roles: 'admin' }, { roles: [1] }] as any[]) {
    assert.throws(() => ctx.executeAction('set_dec', 'INF5', { d: 6 }, bad), /Principal must have a roles array/);
  }
  assert.strictEqual(ctx.getObject('Asset', 'INF5')?.decimals, 18);
  assert.strictEqual(ctx.auditLog.length, 0);
});

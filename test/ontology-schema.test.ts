import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext, checkPropertyValue, type ObjectTypeDefinition } from '../src/ontology.js';

const walletV1: ObjectTypeDefinition = {
  name: 'Wallet', primaryKey: 'address', version: 1,
  properties: {
    address: { name: 'address', type: 'address', required: true },
    label: { name: 'label', type: 'string' },
    riskScore: { name: 'riskScore', type: 'number' },
    watched: { name: 'watched', type: 'boolean' },
    firstSeen: { name: 'firstSeen', type: 'timestamp' }
  }
};

function ctxWithDomain(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType(walletV1);
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  ctx.registerObjectType({
    name: 'Chain', primaryKey: 'chainId', version: 1,
    properties: { chainId: { name: 'chainId', type: 'number', required: true } }
  });
  ctx.registerObjectType({
    name: 'Transaction', primaryKey: 'txHash', version: 1,
    properties: { txHash: { name: 'txHash', type: 'string', required: true } }
  });
  ctx.registerLinkType({ name: 'Wallet-holds-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many' });
  ctx.registerLinkType({ name: 'Asset-on-Chain', sourceType: 'Asset', targetType: 'Chain', cardinality: 'many-to-one' });
  ctx.registerLinkType({ name: 'Transaction-from-Wallet', sourceType: 'Transaction', targetType: 'Wallet', cardinality: 'many-to-one' });
  ctx.registerLinkType({ name: 'Wallet-primary-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'one-to-one' });
  ctx.registerLinkType({ name: 'Chain-native-Asset', sourceType: 'Chain', targetType: 'Asset', cardinality: 'one-to-many' });
  ctx.putObject('Wallet', { address: '0xaaa' });
  ctx.putObject('Wallet', { address: '0xbbb' });
  ctx.putObject('Asset', { symbol: 'ETH' });
  ctx.putObject('Asset', { symbol: 'USDC' });
  ctx.putObject('Chain', { chainId: 1 });
  ctx.putObject('Chain', { chainId: 10 });
  ctx.putObject('Transaction', { txHash: '0xt1' });
  return ctx;
}

test('checkPropertyValue: typed values, public addresses only', () => {
  assert.equal(checkPropertyValue('string', 'x'), undefined);
  assert.match(checkPropertyValue('string', 1)!, /expected string/);
  assert.equal(checkPropertyValue('number', 1.5), undefined);
  assert.match(checkPropertyValue('number', NaN)!, /finite/);
  assert.match(checkPropertyValue('number', '1')!, /finite number/);
  assert.equal(checkPropertyValue('boolean', false), undefined);
  assert.match(checkPropertyValue('boolean', 0)!, /boolean/);
  assert.equal(checkPropertyValue('timestamp', 0), undefined);
  assert.equal(checkPropertyValue('timestamp', '2026-12-20T12:00:00Z'), undefined);
  assert.match(checkPropertyValue('timestamp', 'yesterday')!, /ISO-8601/);
  assert.match(checkPropertyValue('timestamp', -1)!, /non-negative/);
  assert.equal(checkPropertyValue('address', '0x' + 'ab'.repeat(20)), undefined);
  assert.equal(checkPropertyValue('address', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'), undefined);
  assert.match(checkPropertyValue('address', '0x' + 'ab'.repeat(32))!, /private key/);
  assert.match(checkPropertyValue('address', 'ab'.repeat(32))!, /private key/);
  assert.match(checkPropertyValue('address', 'abandon ability able about above absent')!, /seed phrases/);
  assert.match(checkPropertyValue('address', '')!, /non-empty/);
});

test('registry: rejects malformed object type definitions', () => {
  const ctx = new OntologyContext();
  assert.throws(() => ctx.registerObjectType({ ...walletV1, version: 0 }), /positive integer/);
  assert.throws(() => ctx.registerObjectType({ ...walletV1, primaryKey: 'id' }), /primary key id must be a declared property/);
  assert.throws(() => ctx.registerObjectType({
    ...walletV1, properties: { ...walletV1.properties, bad: { name: 'bad', type: 'float' as any } }
  }), /unknown type float/);
  assert.throws(() => ctx.registerObjectType({
    ...walletV1, properties: { ...walletV1.properties, x: { name: 'y', type: 'string' } }
  }), /must match its definition name/);
  assert.equal(ctx.objectTypes.size, 0);
});

test('writes: property types are enforced, optional props may be absent or null', () => {
  const ctx = ctxWithDomain();
  ctx.putObject('Wallet', { address: '0xccc', label: null, riskScore: 0.2, watched: true, firstSeen: 1700000000000 });
  assert.throws(() => ctx.putObject('Wallet', { address: '0xddd', riskScore: 'high' }), /riskScore of Wallet: expected finite number/);
  assert.throws(() => ctx.putObject('Wallet', { address: '0xddd', watched: 'yes' }), /expected boolean/);
  assert.throws(() => ctx.putObject('Wallet', { address: '0x' + '11'.repeat(32) }), /private key/);
  assert.throws(() => ctx.putObject('Wallet', { address: 'word '.repeat(12).trim() }), /seed phrases/);
  assert.equal(ctx.getObject('Wallet', '0xddd'), undefined);
});

test('writes: strict object types reject undeclared properties; open types keep them', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({ ...walletV1, name: 'StrictWallet', strict: true });
  ctx.registerObjectType(walletV1);
  assert.throws(() => ctx.putObject('StrictWallet', { address: '0xa', mnemonic: 'x' }), /not declared on strict/);
  ctx.putObject('Wallet', { address: '0xa', note: 'extra' });
  assert.equal(ctx.getObject('Wallet', '0xa')?.note, 'extra');
});

test('schema versioning: same-version changes rejected, bumps recorded, downgrades refused', () => {
  const ctx = ctxWithDomain();
  ctx.registerObjectType(walletV1); // identical re-registration is idempotent
  assert.equal(ctx.schemaHistory.length, 0);

  const withTags = { ...walletV1, properties: { ...walletV1.properties, tag: { name: 'tag', type: 'string' as const } } };
  assert.throws(() => ctx.registerObjectType(withTags), /without a version bump/);

  ctx.registerObjectType({ ...withTags, version: 2 });
  assert.equal(ctx.objectTypes.get('Wallet')!.version, 2);
  assert.equal(ctx.schemaHistory.length, 1);
  assert.deepEqual({ ...ctx.schemaHistory[0], timestamp: 0 }, { objectType: 'Wallet', fromVersion: 1, toVersion: 2, timestamp: 0 });
  assert.ok(Object.isFrozen(ctx.schemaHistory[0]));

  assert.throws(() => ctx.registerObjectType(walletV1), /older than registered v2/);

  // A bump that existing data would violate is refused and leaves the registry at v2.
  const requireLabel = { ...withTags, version: 3, properties: { ...withTags.properties, label: { name: 'label', type: 'string' as const, required: true } } };
  assert.throws(() => ctx.registerObjectType(requireLabel), /v3 rejects existing data: Required property label/);
  assert.equal(ctx.objectTypes.get('Wallet')!.version, 2);
  assert.equal(ctx.schemaHistory.length, 1);
});

test('links: endpoints must exist with the declared source/target types', () => {
  const ctx = ctxWithDomain();
  assert.throws(() => ctx.addLink('Wallet-holds-Asset', '0xnope', 'ETH'), /source Wallet 0xnope not found/);
  assert.throws(() => ctx.addLink('Wallet-holds-Asset', '0xaaa', 'BTC'), /target Asset BTC not found/);
  // Swapped direction: ETH is not a Wallet.
  assert.throws(() => ctx.addLink('Wallet-holds-Asset', 'ETH', '0xaaa'), /source Wallet ETH not found/);
  assert.equal(ctx.links.length, 0);
});

test('links: cardinality is enforced and duplicates are idempotent', () => {
  const ctx = ctxWithDomain();
  // many-to-many
  assert.equal(ctx.addLink('Wallet-holds-Asset', '0xaaa', 'ETH'), true);
  assert.equal(ctx.addLink('Wallet-holds-Asset', '0xaaa', 'USDC'), true);
  assert.equal(ctx.addLink('Wallet-holds-Asset', '0xbbb', 'ETH'), true);
  assert.equal(ctx.addLink('Wallet-holds-Asset', '0xaaa', 'ETH'), false);
  // many-to-one: an asset sits on one chain, a chain hosts many assets
  ctx.addLink('Asset-on-Chain', 'ETH', '1');
  ctx.addLink('Asset-on-Chain', 'USDC', '1');
  assert.throws(() => ctx.addLink('Asset-on-Chain', 'ETH', '10'), /many-to-one\): source ETH already has a target/);
  // one-to-many: a chain has many native assets, an asset one native chain
  ctx.addLink('Chain-native-Asset', '1', 'ETH');
  assert.throws(() => ctx.addLink('Chain-native-Asset', '10', 'ETH'), /one-to-many\): target ETH already has a source/);
  // one-to-one
  ctx.addLink('Wallet-primary-Asset', '0xaaa', 'ETH');
  assert.throws(() => ctx.addLink('Wallet-primary-Asset', '0xaaa', 'USDC'), /source 0xaaa already has a target/);
  assert.throws(() => ctx.addLink('Wallet-primary-Asset', '0xbbb', 'ETH'), /target ETH already has a source/);
  assert.equal(ctx.links.length, 7);
});

test('traverse: resolves targets by the link target type only', () => {
  const ctx = ctxWithDomain();
  // A Wallet and an Asset sharing an id must not be confused.
  ctx.putObject('Wallet', { address: 'SHARED' });
  ctx.putObject('Asset', { symbol: 'SHARED' });
  ctx.addLink('Wallet-holds-Asset', '0xaaa', 'SHARED');
  const out = ctx.traverse('0xaaa', 'Wallet-holds-Asset');
  assert.deepEqual(out, [{ symbol: 'SHARED' }]);
  assert.deepEqual(ctx.traverse('0xaaa', 'no-such-link'), []);
});

test('actions: typed params, planned state validated even in dry-run, PK immutable', () => {
  const ctx = ctxWithDomain();
  ctx.registerAction({
    name: 'set_risk', targetObjectType: 'Wallet', parameters: { score: 'number', seenAt: 'timestamp' },
    execute: (obj, p) => ({ ...obj, riskScore: p.score, firstSeen: p.seenAt })
  });
  ctx.registerAction({
    name: 'corrupt', targetObjectType: 'Wallet', parameters: {},
    execute: obj => ({ ...obj, riskScore: 'very' })
  });
  ctx.registerAction({
    name: 'rekey', targetObjectType: 'Wallet', parameters: {},
    execute: obj => ({ ...obj, address: '0xstolen' })
  });
  const admin = { roles: ['admin'] };
  const dry = ctx.executeAction('set_risk', '0xaaa', { score: 0.9, seenAt: '2026-12-20T00:00:00Z' }, admin, true);
  assert.equal(dry.plannedState?.riskScore, 0.9);
  assert.equal(ctx.getObject('Wallet', '0xaaa')?.riskScore, undefined);
  assert.throws(() => ctx.executeAction('set_risk', '0xaaa', { score: NaN, seenAt: 0 }, admin), /Parameter score expected type number/);
  assert.throws(() => ctx.executeAction('set_risk', '0xaaa', { score: 1, seenAt: 'soon' }, admin), /Parameter seenAt expected type timestamp/);
  assert.throws(() => ctx.executeAction('corrupt', '0xaaa', {}, admin, true), /riskScore of Wallet: expected finite number/);
  assert.throws(() => ctx.executeAction('rekey', '0xaaa', {}, admin), /may not change primary key address/);
  assert.equal(ctx.getObject('Wallet', '0xstolen'), undefined);
  assert.equal(ctx.auditLog.length, 0);
});

test('inherited Object.prototype names are not treated as declared properties', () => {
  const ctx = new OntologyContext();
  assert.throws(() => ctx.registerObjectType({
    name: 'Bad', primaryKey: 'constructor', version: 1,
    properties: { id: { name: 'id', type: 'string', required: true } }
  }), /primary key constructor must be a declared property/);
  ctx.registerObjectType({
    name: 'Strict', primaryKey: 'id', version: 1, strict: true,
    properties: { id: { name: 'id', type: 'string', required: true } }
  });
  assert.throws(() => ctx.putObject('Strict', JSON.parse('{"id":"a","constructor":"x"}')), /not declared/);
  assert.throws(() => ctx.registerMetric({
    name: 'm', targetObjectType: 'Strict', inputs: ['toString'], compute: () => 1
  } as any), /not a property of Strict/);
});

test('inherited Object.prototype names do not satisfy required properties', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Loose', primaryKey: 'id', version: 1,
    properties: {
      id: { name: 'id', type: 'string', required: true },
      toString: { name: 'toString', type: 'string' as const, required: true }
    }
  });
  assert.throws(() => ctx.putObject('Loose', { id: 'a' }), /Required property toString missing/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext, verifyAuditChain } from '../src/ontology.js';
import { OntologyApiServer } from '../src/ontology-api.js';
import { PolicyEngine, PolicyDeniedError } from '../src/ontology-policy.js';
import { queryObjects, neighbours, findPaths, aggregateMetric } from '../src/ontology-query.js';

const A1 = '0x1111111111111111111111111111111111111111';
const A2 = '0x2222222222222222222222222222222222222222';
const A3 = '0x3333333333333333333333333333333333333333';

/** Deterministic fixture: wallets owned by tenants, with a sensitive internal note and balance. */
function fixture() {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Wallet', primaryKey: 'address', version: 1,
    properties: {
      address: { name: 'address', type: 'address', required: true },
      tenant: { name: 'tenant', type: 'string', required: true },
      label: { name: 'label', type: 'string' },
      balanceUsd: { name: 'balanceUsd', type: 'number' },
      internalNote: { name: 'internalNote', type: 'string' },
      flagged: { name: 'flagged', type: 'boolean' }
    }
  });
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  ctx.registerLinkType({ name: 'Wallet-holds-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many' });
  ctx.putObject('Wallet', { address: A1, tenant: 't1', label: 'ops', balanceUsd: 100, internalNote: 'kyc ok', flagged: false });
  ctx.putObject('Wallet', { address: A2, tenant: 't1', label: 'cold', balanceUsd: 900, internalNote: 'large', flagged: true });
  ctx.putObject('Wallet', { address: A3, tenant: 't2', label: 'other', balanceUsd: 50, internalNote: 'n/a', flagged: false });
  ctx.putObject('Asset', { symbol: 'ETH' });
  ctx.addLink('Wallet-holds-Asset', A1, 'ETH');
  ctx.addLink('Wallet-holds-Asset', A3, 'ETH');
  ctx.registerMetric({ name: 'wallet_value', targetObjectType: 'Wallet', inputs: ['balanceUsd'], computation: o => o.balanceUsd ?? 0 });
  ctx.registerMetric({ name: 'wallet_one', targetObjectType: 'Wallet', inputs: ['tenant'], computation: () => 1 });
  ctx.registerMetric({ name: 'wallet_opaque', targetObjectType: 'Wallet', computation: () => 1 });
  ctx.registerAction({
    name: 'label_wallet', targetObjectType: 'Wallet', parameters: { label: 'string' },
    execute: (o, p) => ({ ...o, label: p.label })
  });
  ctx.registerAction({
    name: 'move_wallet', targetObjectType: 'Wallet', parameters: { tenant: 'string' },
    execute: (o, p) => ({ ...o, tenant: p.tenant })
  });
  ctx.registerAction({
    name: 'annotate_wallet', targetObjectType: 'Wallet', parameters: { note: 'string' },
    execute: (o, p) => ({ ...o, internalNote: p.note })
  });
  const engine = new PolicyEngine(ctx).install();
  engine.register({ name: 'tenant-member', objectType: 'Wallet', roles: ['member'], rowMatchAttributes: { tenant: 'tenant' }, hiddenColumns: ['internalNote'], actions: ['label_wallet', 'move_wallet', 'annotate_wallet'] });
  engine.register({ name: 'analyst', objectType: 'Wallet', roles: ['analyst'], hiddenColumns: ['internalNote', 'balanceUsd'] });
  engine.register({ name: 'compliance-flagged', objectType: 'Wallet', roles: ['compliance'], rowFilters: [{ property: 'flagged', op: 'eq', value: true }], actions: ['*'] });
  return { ctx, engine };
}

const member = (tenant: string) => ({ roles: ['member'], attributes: { tenant } });

test('policy registration is validated', () => {
  const { engine } = fixture();
  assert.throws(() => engine.register({ name: 'tenant-member', objectType: 'Wallet', roles: ['x'] }), /already registered/);
  assert.throws(() => engine.register({ name: 'p1', objectType: 'Nope', roles: ['x'] }), /not registered/);
  assert.throws(() => engine.register({ name: 'p2', objectType: 'Wallet', roles: [] }), /roles/);
  assert.throws(() => engine.register({ name: 'p3', objectType: 'Wallet', roles: ['x'], hiddenColumns: ['address'] }), /primary key/);
  assert.throws(() => engine.register({ name: 'p4', objectType: 'Wallet', roles: ['x'], hiddenColumns: ['ghost'] }), /not declared/);
  assert.throws(() => engine.register({ name: 'p5', objectType: 'Wallet', roles: ['x'], rowFilters: [{ property: 'tenant', op: 'bogus' as any }] }), /Unknown filter op/);
  assert.throws(() => engine.register({ name: 'p6', objectType: 'Wallet', roles: ['x'], actions: ['missing_action'] }), /not registered/);
  assert.throws(() => engine.register({ name: 'p7', objectType: 'Asset', roles: ['x'], actions: ['label_wallet'] }), /targets Wallet/);
  assert.equal(engine.list('Wallet').length, 3);
  assert.ok(Object.isFrozen(engine.list('Wallet')[0]));
});

test('row- and column-level views: default-deny, ABAC tenant match, redaction, ungoverned types open', () => {
  const { ctx, engine } = fixture();
  const w1 = ctx.getObject('Wallet', A1)!;
  assert.equal(engine.view({ roles: ['agent'] }, 'Wallet', w1), null, 'no applicable policy -> invisible');
  assert.equal(engine.view({ roles: ['member'] }, 'Wallet', w1), null, 'missing attribute never matches');
  assert.equal(engine.view(member('t2'), 'Wallet', w1), null, 'other tenant row hidden');
  assert.deepEqual(engine.view(member('t1'), 'Wallet', w1), { address: A1, tenant: 't1', label: 'ops', balanceUsd: 100, flagged: false });
  assert.deepEqual(Object.keys(engine.view({ roles: ['analyst'] }, 'Wallet', w1)!).sort(), ['address', 'flagged', 'label', 'tenant']);
  // compliance sees flagged rows only, all columns; combined with analyst the union of grants applies per row.
  assert.equal(engine.view({ roles: ['compliance'] }, 'Wallet', w1), null);
  const both = { roles: ['analyst', 'compliance'] };
  assert.equal(engine.view(both, 'Wallet', ctx.getObject('Wallet', A2)!)!.internalNote, 'large');
  assert.equal(engine.view(both, 'Wallet', w1)!.internalNote, undefined);
  assert.deepEqual(engine.view({ roles: ['nobody'] }, 'Asset', { symbol: 'ETH' }), { symbol: 'ETH' });
  // stored data is never mutated by redaction
  assert.equal(ctx.getObject('Wallet', A1)!.internalNote, 'kyc ok');
});

test('query engine honours views: hidden columns cannot filter, sort or group; traversal skips invisible nodes', () => {
  const { ctx, engine } = fixture();
  const t1 = engine.viewFor(member('t1'));
  const r = queryObjects(ctx, 'Wallet', { view: t1 });
  assert.equal(r.total, 2);
  assert.ok(r.items.every(o => o.tenant === 't1' && !('internalNote' in o)));
  // filter oracle on a hidden column finds nothing
  assert.equal(queryObjects(ctx, 'Wallet', { view: t1, filters: [{ property: 'internalNote', op: 'contains', value: 'kyc' }] }).total, 0);
  const analyst = engine.viewFor({ roles: ['analyst'] });
  assert.equal(queryObjects(ctx, 'Wallet', { view: analyst, filters: [{ property: 'balanceUsd', op: 'gt', value: 0 }] }).total, 0);
  // neighbours of ETH: only t1's wallet is visible to t1
  const nb = neighbours(ctx, { type: 'Asset', id: 'ETH' }, { view: t1 });
  assert.deepEqual(nb.map(n => n.node.id), [A1]);
  assert.equal(nb[0].object.internalNote, undefined);
  assert.throws(() => neighbours(ctx, { type: 'Wallet', id: A3 }, { view: t1 }), /not found/);
  assert.throws(() => findPaths(ctx, { type: 'Wallet', id: A1 }, { type: 'Wallet', id: A3 }, 3, { view: t1 }), /not found/);
  assert.equal(findPaths(ctx, { type: 'Wallet', id: A1 }, { type: 'Wallet', id: A3 }, 3).length, 1, 'unguarded path exists');
  // aggregation over visible rows only
  assert.deepEqual(aggregateMetric(ctx, 'wallet_value', { view: t1 }), [{ key: null, count: 2, value: 1000 }]);
  assert.deepEqual(aggregateMetric(ctx, 'wallet_one', { view: analyst, groupBy: 'tenant' }).map(g => [g.key, g.value]), [['t1', 2], ['t2', 1]]);
});

test('metrics are authorized against declared inputs', () => {
  const { engine } = fixture();
  assert.doesNotThrow(() => engine.authorizeMetric(member('t1'), 'wallet_value'));
  assert.throws(() => engine.authorizeMetric({ roles: ['analyst'] }, 'wallet_value'), /hidden column\(s\) balanceUsd/);
  assert.throws(() => engine.authorizeMetric({ roles: ['analyst'] }, 'wallet_opaque'), /declares no inputs/);
  assert.doesNotThrow(() => engine.authorizeMetric({ roles: ['analyst'] }, 'wallet_one'));
  assert.throws(() => engine.authorizeMetric({ roles: ['agent'] }, 'wallet_one'), PolicyDeniedError);
});

test('actions: row grant, action grant, column write and scope escape enforced, dry-run included, nothing audited on denial', () => {
  const { ctx } = fixture();
  assert.throws(() => ctx.executeAction('label_wallet', A3, { label: 'x' }, member('t1')), /not visible/);
  assert.throws(() => ctx.executeAction('label_wallet', A1, { label: 'x' }, { roles: ['analyst'] }), /not granted/);
  assert.throws(() => ctx.executeAction('label_wallet', A1, { label: 'x' }, { roles: ['analyst'] }, true), /not granted/, 'dry-run is policy-checked too');
  assert.throws(() => ctx.executeAction('annotate_wallet', A1, { note: 'pwned' }, member('t1'), true), /column Wallet.internalNote is not writable/);
  assert.throws(() => ctx.executeAction('move_wallet', A1, { tenant: 't2' }, member('t1')), /outside the caller's policy scope/);
  assert.equal(ctx.auditLog.length, 0);
  assert.equal(ctx.getObject('Wallet', A1)!.internalNote, 'kyc ok');
  assert.equal(ctx.getObject('Wallet', A1)!.tenant, 't1');

  const dry = ctx.executeAction('label_wallet', A1, { label: 'treasury' }, member('t1'), true);
  assert.equal(dry.plannedState!.label, 'treasury');
  assert.equal(ctx.getObject('Wallet', A1)!.label, 'ops');
  const ok = ctx.executeAction('label_wallet', A1, { label: 'treasury' }, member('t1'));
  assert.equal(ok.result!.label, 'treasury');
  // compliance '*' on flagged rows may write internalNote
  ctx.executeAction('annotate_wallet', A2, { note: 'reviewed' }, { roles: ['compliance'] });
  assert.equal(ctx.getObject('Wallet', A2)!.internalNote, 'reviewed');
  assert.equal(ctx.auditLog.length, 2);
  assert.equal(verifyAuditChain(ctx.auditLog).valid, true);
});

test('agent API applies policies to every read tool and to actions', () => {
  const { ctx } = fixture();
  const api = new OntologyApiServer(ctx);
  const call = (tool: string, args: Record<string, any>, user?: any) => api.handleToolCall({ tool, arguments: args, user });
  const t1 = member('t1');

  assert.equal(call('ontology_get_object', { typeName: 'Wallet', id: A3 }, t1).data, null);
  assert.equal(call('ontology_get_object', { typeName: 'Wallet', id: A1 }, t1).data.internalNote, undefined);
  assert.equal(call('ontology_get_object', { typeName: 'Wallet', id: A1 }).data, null, 'default agent role has no grant');
  assert.deepEqual(call('ontology_search_objects', { typeName: 'Wallet', propertyName: 'internalNote', value: 'kyc ok' }, t1).data, []);
  assert.equal(call('ontology_search_objects', { typeName: 'Wallet', propertyName: 'label', value: 'ops' }, t1).data.length, 1);
  assert.deepEqual(call('ontology_traverse', { startId: A3, linkTypeName: 'Wallet-holds-Asset' }, t1).data, []);
  assert.equal(call('ontology_traverse', { startId: A1, linkTypeName: 'Wallet-holds-Asset' }, t1).data.length, 1);
  assert.equal(call('ontology_query_objects', { typeName: 'Wallet' }, { roles: ['analyst'] }).data.total, 3);
  assert.equal(call('ontology_neighbours', { type: 'Asset', id: 'ETH' }, t1).data.length, 1);

  const m = call('ontology_compute_metric', { metricName: 'wallet_value', objectId: A1 }, t1);
  assert.equal(m.data.value, 100);
  assert.equal(call('ontology_compute_metric', { metricName: 'wallet_value', objectId: A3 }, t1).success, false);
  const denied = call('ontology_aggregate_metric', { metricName: 'wallet_value' }, { roles: ['analyst'] });
  assert.equal(denied.success, false);
  assert.match(denied.error!, /Policy denied/);
  assert.equal(call('ontology_aggregate_metric', { metricName: 'wallet_value' }, t1).data[0].value, 1000);

  const act = call('ontology_execute_action', { actionName: 'annotate_wallet', targetId: A1, params: { note: 'x' }, dryRun: true }, t1);
  assert.equal(act.success, false);
  assert.match(act.error!, /not writable/);
  assert.equal(call('ontology_list_policies', { objectType: 'Wallet' }).data.length, 3);
});

test('policy registration rejects inherited Object.prototype names as columns', () => {
  const { ctx } = fixture() as any;
  const engine = new PolicyEngine(ctx);
  for (const bad of ['constructor', 'toString', '__proto__']) {
    assert.throws(() => engine.register({ name: 'p-' + bad, objectType: 'Wallet', roles: ['*'], hiddenColumns: [bad] }), /not declared/);
    assert.throws(() => engine.register({ name: 'm-' + bad, objectType: 'Wallet', roles: ['*'], rowMatchAttributes: { [bad]: 'x' } }), /not declared/);
    assert.throws(() => engine.register({ name: 'f-' + bad, objectType: 'Wallet', roles: ['*'], rowFilters: [{ property: bad, op: 'eq', value: 1 } as any] }), /not declared|Invalid|filter/i);
  }
});

test('policy view preserves an own "__proto__" key instead of invoking the prototype setter', () => {
  const { engine } = fixture();
  const row = JSON.parse('{"address":"' + A1 + '","tenant":"t1","__proto__":{"polluted":true}}');
  const out = engine.view(member('t1'), 'Wallet', row)!;
  assert.ok(Object.prototype.hasOwnProperty.call(out, '__proto__'));
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal((out as any).polluted, undefined);
});

test('policy registration rejects bad names, duplicates, unknown types and undeclared properties', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  const engine = new PolicyEngine(ctx);
  const ok = { name: 'p1', objectType: 'Asset', roles: ['*'] };
  assert.throws(() => engine.register({ ...ok, name: '1bad' }), /name/);
  assert.throws(() => engine.register({ ...ok, objectType: 'Nope' }), /not registered/);
  assert.throws(() => engine.register({ ...ok, roles: [] }), /roles/);
  assert.throws(() => engine.register({ ...ok, rowMatchAttributes: { ghost: 'a' } }), /not declared/);
  engine.register(ok);
  assert.throws(() => engine.register(ok), /already registered/);
  assert.equal(engine.list('Asset').length, 1);
});

test('ABAC match ignores inherited Object.prototype names in caller attributes and roles', () => {
  const { ctx, engine } = fixture();
  const w1 = ctx.getObject('Wallet', A1)!;
  // A policy keyed on attribute "constructor"/"__proto__" must not resolve through the prototype chain.
  const ctx2 = new OntologyContext();
  ctx2.registerObjectType({
    name: 'Wallet', primaryKey: 'address', version: 1,
    properties: {
      address: { name: 'address', type: 'address', required: true },
      tenant: { name: 'tenant', type: 'string', required: true }
    }
  });
  ctx2.putObject('Wallet', { address: A1, tenant: 'constructor' });
  const e2 = new PolicyEngine(ctx2).install();
  e2.register({ name: 'proto-attr', objectType: 'Wallet', roles: ['member'], rowMatchAttributes: { tenant: 'constructor' } });
  const row = ctx2.getObject('Wallet', A1)!;
  assert.equal(e2.view({ roles: ['member'], attributes: {} }, 'Wallet', row), null, 'inherited attribute value never matches');
  assert.equal(e2.view({ roles: ['member'] }, 'Wallet', row), null);
  // role names that collide with prototype members grant nothing.
  assert.equal(engine.view({ roles: ['constructor', '__proto__', 'toString'] }, 'Wallet', w1), null);
});

test('overlapping policies union visible columns; "*" role policy applies to every caller', () => {
  const { ctx, engine } = fixture();
  engine.register({ name: 'everyone-flagged-ids', objectType: 'Wallet', roles: ['*'], rowFilters: [{ property: 'flagged', op: 'eq', value: true }], hiddenColumns: ['internalNote', 'balanceUsd'] });
  const w2 = ctx.getObject('Wallet', A2)!;
  const anon = engine.view({ roles: [] }, 'Wallet', w2)!;
  assert.ok(anon && !('internalNote' in anon) && !('balanceUsd' in anon));
  // analyst (hides both) + member t1 (hides only internalNote) => balanceUsd visible via the member grant
  const both = engine.view({ roles: ['analyst', 'member'], attributes: { tenant: 't1' } }, 'Wallet', w2)!;
  assert.ok('balanceUsd' in both && !('internalNote' in both));
  assert.equal(engine.view({ roles: [] }, 'Wallet', ctx.getObject('Wallet', A1)!), null);
});
